import { randomUUID } from "node:crypto";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import type { Server } from "socket.io";
import { env } from "../../config/env.js";
import { safeErrorSummary } from "../../utils/safeError.js";
import {
  applyRemoteCrdtUpdate,
  configureCrdtCoordination,
} from "../crdt/crdtDocumentService.js";
import {
  configureCursorColorAllocation,
} from "./socketService.js";
import { configureSharedRateLimitCounter } from "../../middleware/rateLimit.js";

const updateChannel = "mirro:crdt:updates:v1";
const instanceId = randomUUID();
const lockLeaseMs = 5 * 60 * 1000;
const cursorColorLeaseMs = 24 * 60 * 60 * 1000;
const rateLimitScript = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
return {count, redis.call("PTTL", KEYS[1])}
`;
let activePublisher: ReturnType<typeof createClient> | undefined;

export function getRedisReadiness(): boolean | undefined {
  if (!env.redisUrl) return undefined;
  return activePublisher?.isReady ?? false;
}

const allocateCursorColorScript = `
local assigned = redis.call("GET", KEYS[1])
if assigned then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
  redis.call("PEXPIRE", KEYS[2] .. assigned, ARGV[2])
  return assigned
end
for i = 3, #ARGV do
  local color = ARGV[i]
  local colorKey = KEYS[2] .. color
  if redis.call("SET", colorKey, ARGV[1], "NX", "PX", ARGV[2]) then
    redis.call("SET", KEYS[1], color, "PX", ARGV[2])
    return color
  end
end
return ARGV[3]
`;

const refreshCursorColorScript = `
local color = redis.call("GET", KEYS[1])
if color and redis.call("GET", KEYS[2] .. color) == ARGV[1] then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
  return redis.call("PEXPIRE", KEYS[2] .. color, ARGV[2])
end
return 0
`;

const releaseCursorColorScript = `
local color = redis.call("GET", KEYS[1])
if color then
  if redis.call("GET", KEYS[2] .. color) == ARGV[1] then
    redis.call("DEL", KEYS[2] .. color)
  end
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const releaseLockScript = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const renewLockScript = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return 0
`;

export async function configureRedisAdapter(
  io: Server,
): Promise<(() => Promise<void>) | undefined> {
  if (!env.redisUrl) return undefined;
  const publisher = createClient({ url: env.redisUrl });
  const subscriber = publisher.duplicate();
  publisher.on("error", (error) => console.error("Redis publisher error:", safeErrorSummary(error)));
  subscriber.on("error", (error) => console.error("Redis subscriber error:", safeErrorSummary(error)));
  await Promise.all([publisher.connect(), subscriber.connect()]);
  activePublisher = publisher;
  configureSharedRateLimitCounter(async (key, windowMs) => {
    const result = await publisher.eval(rateLimitScript, {
      keys: [key],
      arguments: [String(windowMs)],
    });
    if (!Array.isArray(result) || result.length !== 2) {
      throw new Error("Redis returned an invalid shared rate-limit counter.");
    }
    const count = Number(result[0]);
    const ttl = Number(result[1]);
    if (!Number.isFinite(count) || !Number.isFinite(ttl) || ttl < 0) {
      throw new Error("Redis returned an invalid shared rate-limit counter.");
    }
    return { count, resetAt: Date.now() + ttl };
  });
  io.adapter(createAdapter(publisher, subscriber));
  configureCursorColorAllocation(
    async (boardId, socketId, colors) => {
      const socketKey = `mirro:cursor-color:${boardId}:socket:${socketId}`;
      const colorPrefix = `mirro:cursor-color:${boardId}:color:`;
      const result = await publisher.eval(allocateCursorColorScript, {
        keys: [socketKey, colorPrefix],
        arguments: [socketId, String(cursorColorLeaseMs), ...colors],
      });
      if (typeof result !== "string") {
        throw new Error(`Unable to allocate cursor color for board ${boardId}.`);
      }
      return result;
    },
    async (boardId, socketId) => {
      await publisher.eval(releaseCursorColorScript, {
        keys: [
          `mirro:cursor-color:${boardId}:socket:${socketId}`,
          `mirro:cursor-color:${boardId}:color:`,
        ],
        arguments: [socketId],
      });
    },
    async (boardId, socketId) => {
      await publisher.eval(refreshCursorColorScript, {
        keys: [
          `mirro:cursor-color:${boardId}:socket:${socketId}`,
          `mirro:cursor-color:${boardId}:color:`,
        ],
        arguments: [socketId, String(cursorColorLeaseMs)],
      });
    },
  );

  const withDistributedBoardLock = async <T>(
    boardId: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const key = `mirro:board-lock:${boardId}`;
    const lockToken = `${instanceId}:${randomUUID()}`;
    const deadline = Date.now() + 30000;
    while (await publisher.set(key, lockToken, { NX: true, PX: lockLeaseMs }) !== "OK") {
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring collaboration lock for board ${boardId}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 40 + Math.floor(Math.random() * 40)));
    }

    const renewTimer = setInterval(() => {
      void publisher.eval(renewLockScript, {
        keys: [key],
        arguments: [lockToken, String(lockLeaseMs)],
      }).catch((error: unknown) => {
        console.error(`Unable to renew collaboration lock for board ${boardId}:`, safeErrorSummary(error));
      });
    }, Math.floor(lockLeaseMs / 3));
    renewTimer.unref();
    try {
      return await operation();
    } finally {
      clearInterval(renewTimer);
      await publisher.eval(releaseLockScript, { keys: [key], arguments: [lockToken] });
    }
  };

  configureCrdtCoordination(
    withDistributedBoardLock,
    async (boardId, update) => {
      await publisher.publish(updateChannel, JSON.stringify({
        origin: instanceId,
        boardId,
        update: Buffer.from(update).toString("base64"),
      }));
    },
  );

  await subscriber.subscribe(updateChannel, (message) => {
    try {
      const event = JSON.parse(message) as {
        origin?: unknown;
        boardId?: unknown;
        update?: unknown;
      };
      if (
        event.origin === instanceId ||
        typeof event.boardId !== "string" ||
        typeof event.update !== "string"
      ) return;
      const update = Buffer.from(event.update, "base64");
      void applyRemoteCrdtUpdate(event.boardId, update).catch((error: unknown) => {
        console.error(`Unable to apply inter-instance CRDT update for board ${event.boardId}:`, safeErrorSummary(error));
      });
    } catch (error) {
      console.error("Unable to decode inter-instance CRDT update:", safeErrorSummary(error));
    }
  });

  return async () => {
    configureSharedRateLimitCounter(undefined);
    activePublisher = undefined;
    await Promise.all([subscriber.quit(), publisher.quit()]);
  };
}
