import type { RequestHandler } from "express";
import mongoose from "mongoose";
import { getRedisReadiness } from "../services/socket/redisAdapter.js";

export const getHealth: RequestHandler = (_request, response) => {
  const databaseConnected = mongoose.connection.readyState === 1;
  const redisReady = getRedisReadiness();
  const ready = databaseConnected && redisReady !== false;
  response.status(ready ? 200 : 503).json({
    data: {
      status: ready ? "ok" : "unavailable",
      service: "mirro-api",
      database: databaseConnected ? "connected" : "disconnected",
      redis: redisReady === undefined ? "not_configured" : redisReady ? "connected" : "disconnected",
    },
  });
};
