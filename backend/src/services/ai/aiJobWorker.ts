import mongoose from "mongoose";
import { AiJobModel } from "../../models/AiJob.js";
import type { AiJobOperation } from "../../types/ai.js";
import { generateValidatedAiResult } from "./aiOperationService.js";
import { AiProviderConfigurationError } from "./aiProvider.js";
import { safeErrorSummary } from "../../utils/safeError.js";

const pollIntervalMs = 500;
const leaseDurationMs = 240_000;
const cancellationControllers = new Map<string, AbortController>();

export function abortAiJob(jobId: string): void {
  cancellationControllers.get(jobId)?.abort(new Error("AI job cancelled by a board member."));
}

async function setProgress(jobId: string, progress: number): Promise<boolean> {
  const updated = await AiJobModel.updateOne(
    { _id: jobId, status: "processing", cancelRequested: false },
    { $set: { progress, leaseUntil: new Date(Date.now() + leaseDurationMs) } },
  );
  return updated.modifiedCount > 0;
}

async function markCancelled(jobId: string): Promise<void> {
  await AiJobModel.updateOne(
    { _id: jobId, status: "processing" },
    { $set: { status: "cancelled", progress: 0, completedAt: new Date() }, $unset: { leaseUntil: 1 } },
  );
}

async function processClaimedJob(job: {
  _id: { toString(): string };
  operation: AiJobOperation;
  input: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  cancelRequested: boolean;
}): Promise<void> {
  const jobId = job._id.toString();
  if (job.attempts > job.maxAttempts) {
    await AiJobModel.updateOne(
      { _id: jobId, status: "processing" },
      {
        $set: {
          status: "failed",
          progress: 0,
          error: "AI generation could not finish after multiple retries.",
          completedAt: new Date(),
        },
        $unset: { leaseUntil: 1 },
      },
    );
    return;
  }

  const controller = new AbortController();
  cancellationControllers.set(jobId, controller);
  let cancellationTimer: NodeJS.Timeout | undefined;
  const monitorCancellation = async () => {
    if (controller.signal.aborted) return;
    try {
      const current = await AiJobModel.findById(jobId).select("status cancelRequested");
      if (!current || current.status !== "processing" || current.cancelRequested) {
        controller.abort(new Error("AI job was cancelled."));
        return;
      }
      await AiJobModel.updateOne(
        { _id: jobId, status: "processing", cancelRequested: false },
        { $set: { leaseUntil: new Date(Date.now() + leaseDurationMs) } },
      );
    } catch (error) {
      console.error(`Unable to check cancellation for AI job ${jobId}:`, safeErrorSummary(error));
    }
    if (!controller.signal.aborted) {
      cancellationTimer = setTimeout(() => void monitorCancellation(), 1000);
    }
  };
  cancellationTimer = setTimeout(() => void monitorCancellation(), 1000);
  try {
    if (!(await setProgress(jobId, 20))) {
      await markCancelled(jobId);
      return;
    }
    const result = await generateValidatedAiResult(
      job.operation,
      job.input,
      controller.signal,
      async (progress) => {
        const updated = await setProgress(jobId, progress);
        if (!updated) throw new Error("AI job is no longer active.");
      },
    );
    if (!(await setProgress(jobId, 80))) {
      await markCancelled(jobId);
      return;
    }
    const completed = await AiJobModel.updateOne(
      { _id: jobId, status: "processing", cancelRequested: false },
      {
        $set: { status: "completed", progress: 100, result, completedAt: new Date() },
        $unset: { leaseUntil: 1, error: 1 },
      },
    );
    if (completed.modifiedCount === 0) await markCancelled(jobId);
  } catch (error) {
    const latest = await AiJobModel.findById(jobId).select("cancelRequested status attempts maxAttempts");
    if (!latest || latest.status !== "processing") return;
    if (latest.cancelRequested || controller.signal.aborted) {
      await markCancelled(jobId);
      return;
    }

    console.error(`AI job ${jobId} failed on attempt ${latest.attempts}:`, safeErrorSummary(error));
    if (error instanceof AiProviderConfigurationError) {
      await AiJobModel.updateOne(
        { _id: jobId, status: "processing", cancelRequested: false },
        {
          $set: { status: "failed", progress: 0, error: error.message, completedAt: new Date() },
          $unset: { leaseUntil: 1 },
        },
      );
      return;
    }
    if (latest.attempts < latest.maxAttempts) {
      const delayMs = 1000 * (2 ** (latest.attempts - 1));
      await AiJobModel.updateOne(
        { _id: jobId, status: "processing", cancelRequested: false },
        {
          $set: {
            status: "pending",
            progress: 0,
            error: "AI generation failed; retrying shortly.",
            availableAt: new Date(Date.now() + delayMs),
          },
          $unset: { leaseUntil: 1 },
        },
      );
    } else {
      await AiJobModel.updateOne(
        { _id: jobId, status: "processing", cancelRequested: false },
        {
          $set: {
            status: "failed",
            progress: 0,
            error: "AI generation failed after multiple retries. Check provider configuration and server logs.",
            completedAt: new Date(),
          },
          $unset: { leaseUntil: 1 },
        },
      );
    }
  } finally {
    if (cancellationTimer) clearTimeout(cancellationTimer);
    cancellationControllers.delete(jobId);
  }
}

async function claimAndProcessOne(): Promise<void> {
  if (mongoose.connection.readyState !== 1) return;
  const now = new Date();
  const job = await AiJobModel.findOneAndUpdate(
    {
      $or: [
        { status: "pending", attempts: { $lt: 3 }, availableAt: { $lte: now } },
        { status: "processing", leaseUntil: { $lte: now } },
      ],
      cancelRequested: false,
    },
    {
      $set: { status: "processing", leaseUntil: new Date(Date.now() + leaseDurationMs) },
      $inc: { attempts: 1 },
    },
    { returnDocument: "after", sort: { availableAt: 1, createdAt: 1 } },
  );
  if (job) await processClaimedJob(job);
}

export function startAiJobWorker(): () => Promise<void> {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let activeWork = Promise.resolve();

  const schedule = (delayMs: number) => {
    if (stopping) return;
    timer = setTimeout(() => {
      activeWork = claimAndProcessOne().catch((error: unknown) => {
        console.error("AI job worker polling failed:", safeErrorSummary(error));
      }).finally(() => schedule(pollIntervalMs));
    }, delayMs);
    timer.unref();
  };

  schedule(0);
  return async () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    await activeWork;
  };
}
