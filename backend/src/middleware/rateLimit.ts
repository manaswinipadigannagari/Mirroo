import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { HttpError } from "../errors/HttpError.js";

interface CounterResult {
  count: number;
  resetAt: number;
}

interface RateLimitOptions {
  id: string;
  limit: number;
  windowMs: number;
  subject?: (request: Request) => string;
}

type SharedCounter = (key: string, windowMs: number) => Promise<CounterResult>;

const localCounters = new Map<string, CounterResult>();
let sharedCounter: SharedCounter | undefined;
let localRequestCount = 0;

export function configureSharedRateLimitCounter(counter: SharedCounter | undefined): void {
  sharedCounter = counter;
}

function incrementLocalCounter(key: string, windowMs: number): CounterResult {
  const now = Date.now();
  let counter = localCounters.get(key);
  if (!counter || counter.resetAt <= now) {
    counter = { count: 0, resetAt: now + windowMs };
  }
  counter.count += 1;
  localCounters.set(key, counter);

  localRequestCount += 1;
  if (localRequestCount % 256 === 0) {
    for (const [counterKey, value] of localCounters) {
      if (value.resetAt <= now) localCounters.delete(counterKey);
    }
  }
  return counter;
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  return (request, response, next) => {
    const identity = options.subject?.(request) ??
      request.ip ??
      request.socket.remoteAddress ??
      "unknown";
    const identityHash = createHash("sha256").update(identity).digest("hex");
    const key = `mirro:ratelimit:${options.id}:${identityHash}`;
    const increment = env.redisUrl
      ? sharedCounter
      : undefined;

    if (env.redisUrl && !increment) {
      next(new HttpError(503, "RATE_LIMIT_UNAVAILABLE", "Shared request limiting is not ready."));
      return;
    }

    void (increment
      ? increment(key, options.windowMs)
      : Promise.resolve(incrementLocalCounter(key, options.windowMs))
    ).then(
      ({ count, resetAt }) => {
        const remaining = Math.max(0, options.limit - count);
        const secondsUntilReset = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
        response.setHeader("RateLimit-Limit", String(options.limit));
        response.setHeader("RateLimit-Remaining", String(remaining));
        response.setHeader("RateLimit-Reset", String(secondsUntilReset));
        if (count > options.limit) {
          response.setHeader("Retry-After", String(secondsUntilReset));
          response.status(429).json({
            error: { code: "RATE_LIMITED", message: "Too many requests. Try again later." },
          });
          return;
        }
        next();
      },
      (error: unknown) => {
        if (env.redisUrl) {
          next(new HttpError(503, "RATE_LIMIT_UNAVAILABLE", "Shared request limiting is unavailable."));
          return;
        }
        next(error);
      },
    );
  };
}
