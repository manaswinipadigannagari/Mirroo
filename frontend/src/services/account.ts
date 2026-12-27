import type { Board } from "../types/board";
import type { BoardObject } from "../types/crdt";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export interface AccountUser {
  id: string;
  name: string;
  email: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json()) as {
    user?: T;
    data?: T;
    message?: string;
    resetToken?: string;
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(payload.error?.message || payload.message || `Request failed (${response.status}).`);
  }
  return (payload.user ?? payload.data ?? payload) as T;
}

export function getCurrentAccount(): Promise<AccountUser | null> {
  return request<AccountUser>("/api/auth/me").catch((error: unknown) => {
    if (error instanceof Error && error.message === "Sign in to continue.") return null;
    throw error;
  });
}

export function registerAccount(input: { name: string; email: string; password: string }): Promise<AccountUser> {
  return request<AccountUser>("/api/auth/register", { method: "POST", body: JSON.stringify(input) });
}

export function loginAccount(input: { email: string; password: string }): Promise<AccountUser> {
  return request<AccountUser>("/api/auth/login", { method: "POST", body: JSON.stringify(input) });
}

export function logoutAccount(): Promise<{ message: string }> {
  return request<{ message: string }>("/api/auth/logout", { method: "POST" });
}

export function requestPasswordReset(email: string): Promise<{ message: string; resetToken?: string }> {
  return request<{ message: string; resetToken?: string }>("/api/auth/password/forgot", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function resetPassword(token: string, password: string): Promise<{ message: string }> {
  return request<{ message: string }>("/api/auth/password/reset", {
    method: "POST",
    body: JSON.stringify({ token, password }),
  });
}

export function listAccountBoards(): Promise<Board[]> {
  return request<Board[]>("/api/whiteboards");
}

export function getBoardAccess(boardId: string): Promise<{ role: string }> {
  return request<{ role: string }>(`/api/whiteboards/${encodeURIComponent(boardId)}/access`);
}

export function createAccountBoard(name: string): Promise<Board> {
  return request<Board>("/api/whiteboards", { method: "POST", body: JSON.stringify({ name }) });
}

export function addObjectsToAccountBoard(boardId: string, objects: BoardObject[]): Promise<{ added: number }> {
  return request<{ added: number }>(`/api/whiteboards/${encodeURIComponent(boardId)}/objects`, {
    method: "POST",
    body: JSON.stringify({ objects }),
  });
}

export function addBoardMember(
  boardId: string,
  email: string,
  role: "editor" | "commenter" | "viewer",
): Promise<{ message: string }> {
  return request(`/api/whiteboards/${encodeURIComponent(boardId)}/members`, {
    method: "PUT",
    body: JSON.stringify({ email, role }),
  });
}
