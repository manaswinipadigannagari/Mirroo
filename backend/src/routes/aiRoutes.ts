import { Router } from "express";
import {
  getAiJobStatus,
  postAiJob,
  postCancelAiJob,
} from "../controllers/aiJobController.js";
import {
  boardObjectAuth,
} from "../controllers/boardObjectController.js";
import { createRateLimiter } from "../middleware/rateLimit.js";

export const aiRoutes = Router();
const aiJobRateLimit = createRateLimiter({
  id: "ai-job",
  limit: 10,
  windowMs: 60 * 1000,
  subject: (request) => request.boardAuth?.userId ?? request.ip ?? "unknown",
});

aiRoutes.post("/boards/:boardId/jobs", ...boardObjectAuth, aiJobRateLimit, postAiJob);
aiRoutes.get("/boards/:boardId/jobs/:jobId", ...boardObjectAuth, getAiJobStatus);
aiRoutes.post(
  "/boards/:boardId/jobs/:jobId/cancel",
  ...boardObjectAuth,
  postCancelAiJob,
);
