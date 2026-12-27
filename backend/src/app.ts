import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { aiRoutes } from "./routes/aiRoutes.js";
import { healthRoutes } from "./routes/healthRoutes.js";
import { whiteboardRoutes } from "./routes/whiteboardRoutes.js";
import { evaluationRoutes } from "./routes/evaluationRoutes.js";
import { boardRoutes } from "./routes/boardRoutes.js";
import { authRoutes } from "./routes/authRoutes.js";
import { templateRoutes } from "./routes/templateRoutes.js";

export const app = express();

app.disable("x-powered-by");
app.set("trust proxy", env.trustProxyHops);
app.use((_request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  next();
});
app.use(cors({ origin: env.frontendUrl, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/whiteboards", whiteboardRoutes);
app.use("/api/templates", templateRoutes);
app.use("/api/eval", evaluationRoutes);
app.use("/api/boards", boardRoutes);
app.use(notFound);
app.use(errorHandler);
