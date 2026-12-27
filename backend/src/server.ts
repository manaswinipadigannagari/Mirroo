import { createServer } from "node:http";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { app } from "./app.js";
import { connectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { registerSocketHandlers } from "./services/socket/socketService.js";
import { configureRedisAdapter } from "./services/socket/redisAdapter.js";
import { disposeCrdtDocumentCache } from "./services/crdt/crdtDocumentService.js";
import { startAiJobWorker } from "./services/ai/aiJobWorker.js";
import { safeErrorSummary } from "./utils/safeError.js";
import type {
  AuthenticatedSocketData,
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
} from "./types/socket.js";

async function startServer(): Promise<void> {
  await connectDatabase();

  const httpServer = createServer(app);
  const io = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    InterServerEvents,
    AuthenticatedSocketData
  >(httpServer, {
    cors: { origin: env.frontendUrl, credentials: true },
    maxHttpBufferSize: 6 * 1024 * 1024,
  });
  app.set("io", io);
  registerSocketHandlers(io);
  const closeRedis = await configureRedisAdapter(io);
  const stopAiJobWorker = env.aiWorkerEnabled ? startAiJobWorker() : undefined;

  httpServer.listen(env.port, () => {
    console.info(`Mirro API and Socket.IO server listening on port ${env.port}.`);
  });

  const shutdown = () => {
    io.close(() => {
      void (async () => {
        await stopAiJobWorker?.();
        await disposeCrdtDocumentCache();
        await closeRedis?.();
        await mongoose.disconnect();
      })();
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

startServer().catch((error: unknown) => {
  console.error("Unable to start Mirro server:", safeErrorSummary(error));
  process.exitCode = 1;
});
