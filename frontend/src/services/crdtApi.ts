import type { BoardVersion, EvaluationSession } from "../types/crdt";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

async function authenticatedRequest<T>(
  session: EvaluationSession,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(session.owner_token ? { Authorization: `Bearer ${session.owner_token}` } : {}),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json()) as {
    versions?: T;
    version?: T;
    objects?: T;
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(payload.error?.message || `Request failed (${response.status}).`);
  }
  const data = payload.versions ?? payload.version ?? payload.objects;
  if (data === undefined) throw new Error("The collaboration API returned an invalid response.");
  return data;
}

export function listBoardVersions(session: EvaluationSession): Promise<BoardVersion[]> {
  return authenticatedRequest<BoardVersion[]>(
    session,
    `/api/boards/${encodeURIComponent(session.board_id)}/versions`,
  );
}

export function createBoardVersion(
  session: EvaluationSession,
  label: string,
): Promise<BoardVersion> {
  return authenticatedRequest<BoardVersion>(
    session,
    `/api/boards/${encodeURIComponent(session.board_id)}/versions`,
    { method: "POST", body: JSON.stringify({ label }) },
  );
}

export function restoreBoardVersion(
  session: EvaluationSession,
  versionId: string,
): Promise<unknown[]> {
  return authenticatedRequest<unknown[]>(
    session,
    `/api/boards/${encodeURIComponent(session.board_id)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: "POST" },
  );
}
