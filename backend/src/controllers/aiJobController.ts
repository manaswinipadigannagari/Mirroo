import type { Request } from "express";
import { HttpError } from "../errors/HttpError.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { abortAiJob } from "../services/ai/aiJobWorker.js";
import {
  cancelAiJob,
  createAiJob,
  getAiJob,
} from "../services/ai/aiJobService.js";
import type { AiJobOperation } from "../types/ai.js";

const operations: AiJobOperation[] = ["cluster", "diagram", "summary", "facilitator", "critique"];

function routeId(request: Request, key: string): string {
  const value = request.params[key];
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_ROUTE_ID", `${key} is invalid.`);
  }
  return value;
}

function requestAuth(request: Request) {
  if (!request.boardAuth) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Board access is required.");
  }
  return request.boardAuth;
}

export const postAiJob = asyncHandler(async (request, response) => {
  const operation = request.body?.operation;
  if (typeof operation !== "string" || !operations.includes(operation as AiJobOperation)) {
    throw new HttpError(400, "INVALID_AI_OPERATION", "Choose a supported AI operation.");
  }
  const job = await createAiJob(requestAuth(request), operation as AiJobOperation, request.body?.input);
  response.status(202).json({ job });
});

export const getAiJobStatus = asyncHandler(async (request, response) => {
  response.json({
    job: await getAiJob(routeId(request, "boardId"), routeId(request, "jobId")),
  });
});

export const postCancelAiJob = asyncHandler(async (request, response) => {
  const boardId = routeId(request, "boardId");
  const jobId = routeId(request, "jobId");
  const job = await cancelAiJob(boardId, jobId, requestAuth(request));
  abortAiJob(jobId);
  response.json({ job });
});
