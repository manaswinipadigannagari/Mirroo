import mongoose from "mongoose";
import { HttpError } from "../../errors/HttpError.js";
import { AiJobModel } from "../../models/AiJob.js";
import { getCrdtObjects } from "../crdt/crdtDocumentService.js";
import type { BoardAuth, BoardObject } from "../../types/crdt.js";
import type { AiJobDto, AiJobOperation, AiJobStatus } from "../../types/ai.js";

const activeStatuses: AiJobStatus[] = ["pending", "processing"];
const maximumAttempts = 3;
const maximumActiveJobsPerBoard = 4;
const jobLifetimeMs = 7 * 24 * 60 * 60 * 1000;

function editable(auth: BoardAuth): boolean {
  return auth.role === "owner" || auth.role === "editor";
}

function snapshotForSummary(objects: BoardObject[]): Array<Record<string, unknown>> {
  return objects.slice(0, 2000).map((object) => {
    const text = object.text.slice(0, 300);
    const label = typeof object.label === "string" ? object.label.slice(0, 100) : "";
    return {
      type: object.type,
      text,
      label,
      x: object.x,
      y: object.y,
      w: object.w,
      h: object.h,
      ...(object.type === "sticky" ? { color: object.color } : {}),
      ...(object.type === "drawing" && Array.isArray(object.points)
        ? { points: object.points.slice(0, 20) }
        : {}),
      ...(object.type === "connector" ? { fromId: object.fromId, toId: object.toId } : {}),
    };
  });
}

async function buildInput(
  boardId: string,
  operation: AiJobOperation,
  rawInput: unknown,
): Promise<Record<string, unknown>> {
  const input =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
      ? rawInput as Record<string, unknown>
      : {};

  if (operation === "diagram" || operation === "facilitator") {
    const field = operation === "diagram" ? "prompt" : "topic";
    const prompt = typeof input[field] === "string" ? input[field].trim() : "";
    if (!prompt || prompt.length > 2000) {
      throw new HttpError(400, "INVALID_AI_INPUT", `${field} must contain 1 to 2000 characters.`);
    }
    return { [field]: prompt };
  }

  const objects = await getCrdtObjects(boardId);
  if (operation === "critique") {
    if (!objects.length) {
      throw new HttpError(400, "INVALID_AI_INPUT", "Add system-design objects before requesting a critique.");
    }
    return {
      objects: objects.slice(0, 2000).map((object) => ({
        id: object.id,
        type: object.type,
        text: object.text.slice(0, 300),
        label: typeof object.label === "string" ? object.label.slice(0, 100) : "",
        x: object.x,
        y: object.y,
        w: object.w,
        h: object.h,
        ...(object.type === "connector" ? { fromId: object.fromId, toId: object.toId } : {}),
      })),
    };
  }
  if (operation === "cluster") {
    if (!Array.isArray(input.noteIds) || input.noteIds.length < 2 || input.noteIds.length > 100) {
      throw new HttpError(400, "INVALID_AI_INPUT", "Select between 2 and 100 sticky notes to organize.");
    }
    const noteIds = input.noteIds;
    if (
      noteIds.some((id) => typeof id !== "string" || id.length > 100) ||
      new Set(noteIds).size !== noteIds.length
    ) {
      throw new HttpError(400, "INVALID_AI_INPUT", "Selected sticky-note IDs are invalid.");
    }
    const byId = new Map(objects.map((object) => [object.id, object]));
    const notes = noteIds.map((id) => byId.get(id as string));
    if (notes.some((note) => !note || note.type !== "sticky")) {
      throw new HttpError(400, "INVALID_AI_INPUT", "Every selected object must be an existing sticky note.");
    }
    return {
      notes: notes.map((note) => ({
        id: note!.id,
        text: note!.text.slice(0, 1000),
        x: note!.x,
        y: note!.y,
        w: note!.w,
        h: note!.h,
        ...(typeof note!.color === "string" ? { color: note!.color } : {}),
        ...(typeof note!.groupId === "string" ? { groupId: note!.groupId } : {}),
        ...(typeof note!.groupLabel === "string" ? { groupLabel: note!.groupLabel } : {}),
      })),
    };
  }

  return { objects: snapshotForSummary(objects) };
}

export function toAiJobDto(job: {
  _id: unknown;
  boardId: unknown;
  operation: AiJobOperation;
  status: AiJobStatus;
  progress: number;
  attempts: number;
  cancelRequested: boolean;
  input?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}): AiJobDto {
  return {
    id: String(job._id),
    boardId: String(job.boardId),
    operation: job.operation,
    status: job.status,
    progress: job.progress,
    attempts: job.attempts,
    cancellationRequested: job.cancelRequested,
    ...(job.operation === "cluster" && Array.isArray(job.input?.notes)
      ? { basis: job.input.notes as AiJobDto["basis"] }
      : {}),
    ...(job.result !== undefined ? { result: job.result as AiJobDto["result"] } : {}),
    ...(job.error ? { error: job.error } : {}),
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export async function createAiJob(
  auth: BoardAuth,
  operation: AiJobOperation,
  rawInput: unknown,
): Promise<AiJobDto> {
  if (!["cluster", "diagram", "summary", "facilitator", "critique"].includes(operation)) {
    throw new HttpError(400, "INVALID_AI_OPERATION", "This AI operation is not supported.");
  }
  if ((operation === "cluster" || operation === "diagram" || operation === "critique") && !editable(auth)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Only board editors may organize, generate diagrams, or request a design critique.");
  }
  const activeCount = await AiJobModel.countDocuments({
    boardId: auth.boardId,
    status: { $in: activeStatuses },
  });
  if (activeCount >= maximumActiveJobsPerBoard) {
    throw new HttpError(429, "AI_JOB_LIMIT", "This board already has several AI jobs in progress.");
  }
  const input = await buildInput(auth.boardId, operation, rawInput);
  const job = await AiJobModel.create({
    boardId: auth.boardId,
    operation,
    status: "pending",
    progress: 0,
    attempts: 0,
    maxAttempts: maximumAttempts,
    requesterRole: auth.role,
    requesterName: auth.displayName,
    ...(auth.userId ? { requesterUserId: auth.userId } : {}),
    ...(auth.tokenHash ? { requesterTokenHash: auth.tokenHash } : {}),
    input,
    cancelRequested: false,
    availableAt: new Date(),
    expiresAt: new Date(Date.now() + jobLifetimeMs),
  });
  return toAiJobDto(job);
}

export async function getAiJob(boardId: string, jobId: string): Promise<AiJobDto> {
  if (!mongoose.isValidObjectId(jobId)) {
    throw new HttpError(404, "AI_JOB_NOT_FOUND", "AI job was not found.");
  }
  const job = await AiJobModel.findOne({ _id: jobId, boardId });
  if (!job) throw new HttpError(404, "AI_JOB_NOT_FOUND", "AI job was not found.");
  return toAiJobDto(job);
}

export async function cancelAiJob(
  boardId: string,
  jobId: string,
  auth: BoardAuth,
): Promise<AiJobDto> {
  if (!mongoose.isValidObjectId(jobId)) {
    throw new HttpError(404, "AI_JOB_NOT_FOUND", "AI job was not found.");
  }
  const job = await AiJobModel.findOne({ _id: jobId, boardId });
  if (!job) throw new HttpError(404, "AI_JOB_NOT_FOUND", "AI job was not found.");
  if (
    !editable(auth) &&
    job.requesterUserId !== auth.userId &&
    (!auth.tokenHash || job.requesterTokenHash !== auth.tokenHash)
  ) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "You can only cancel your own AI jobs.");
  }
  if (job.status === "pending") {
    job.status = "cancelled";
    job.completedAt = new Date();
    job.progress = 0;
  } else if (job.status === "processing") {
    job.cancelRequested = true;
  }
  await job.save();
  return toAiJobDto(job);
}
