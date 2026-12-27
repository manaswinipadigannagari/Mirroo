import type { EvaluationSession } from "../types/crdt";
import type { AiJob, AiJobOperation } from "../types/ai";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

interface ApiResponse {
  job?: AiJob;
  error?: { message?: string };
}

async function requestJob(
  session: EvaluationSession,
  path: string,
  init?: RequestInit,
): Promise<AiJob> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(session.owner_token ? { Authorization: `Bearer ${session.owner_token}` } : {}),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json() as ApiResponse;
  if (!response.ok) {
    throw new Error(payload.error?.message || `AI request failed (${response.status}).`);
  }
  if (!payload.job) throw new Error("The AI service returned an invalid job response.");
  return payload.job;
}

function boardJobsPath(session: EvaluationSession): string {
  return `/api/ai/boards/${encodeURIComponent(session.board_id)}/jobs`;
}

export function createAiJob(
  session: EvaluationSession,
  operation: AiJobOperation,
  input: Record<string, unknown> = {},
): Promise<AiJob> {
  return requestJob(session, boardJobsPath(session), {
    method: "POST",
    body: JSON.stringify({ operation, input }),
  });
}

export function getAiJob(session: EvaluationSession, jobId: string): Promise<AiJob> {
  return requestJob(
    session,
    `${boardJobsPath(session)}/${encodeURIComponent(jobId)}`,
  );
}

export function cancelAiJob(session: EvaluationSession, jobId: string): Promise<AiJob> {
  return requestJob(
    session,
    `${boardJobsPath(session)}/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST" },
  );
}
