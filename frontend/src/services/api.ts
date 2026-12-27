import type { Board, WhiteboardContent } from "../types/board";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

interface ApiErrorBody {
  error?: string | { message?: string };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const body = (await response.json()) as { data?: T } & ApiErrorBody;

  if (!response.ok) {
    const message = typeof body.error === "string" ? body.error : body.error?.message;
    throw new Error(message || `Request failed (${response.status})`);
  }
  if (!("data" in body)) {
    throw new Error("The server returned an invalid response.");
  }
  return body.data as T;
}

export function listWhiteboards(): Promise<Board[]> {
  return request<Board[]>("/api/whiteboards");
}

export function createWhiteboard(name: string): Promise<Board> {
  return request<Board>("/api/whiteboards", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function getWhiteboard(id: string): Promise<Board> {
  return request<Board>(`/api/whiteboards/${encodeURIComponent(id)}`);
}

export function renameWhiteboard(id: string, name: string): Promise<Board> {
  return request<Board>(`/api/whiteboards/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function saveWhiteboardContent(id: string, content: WhiteboardContent): Promise<Board> {
  return request<Board>(`/api/whiteboards/${encodeURIComponent(id)}/content`, {
    method: "PUT",
    body: JSON.stringify(content),
  });
}

export function deleteWhiteboard(id: string): Promise<void> {
  return request<void>(`/api/whiteboards/${encodeURIComponent(id)}`, { method: "DELETE" });
}

