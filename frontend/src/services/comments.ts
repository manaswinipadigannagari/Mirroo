import type { BoardComment, BoardMember, BoardNotification } from "../types/comments";
import type { EvaluationSession } from "../types/crdt";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

interface ApiError {
  error?: string | { message?: string };
}

async function request<T>(
  session: EvaluationSession,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${apiUrl}/api/boards/${encodeURIComponent(session.board_id)}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(session.owner_token ? { Authorization: `Bearer ${session.owner_token}` } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json() as ApiError & T;
  if (!response.ok) {
    const message = typeof payload.error === "string" ? payload.error : payload.error?.message;
    throw new Error(message || `Request failed (${response.status}).`);
  }
  return payload;
}

export function getBoardComments(
  session: EvaluationSession,
): Promise<{ comments: BoardComment[]; members: BoardMember[]; currentUserId: string | null }> {
  return request(session, "/comments");
}

export function getBoardNotifications(
  session: EvaluationSession,
): Promise<{ notifications: BoardNotification[]; unreadCount: number }> {
  return request(session, "/notifications");
}

export function createBoardComment(
  session: EvaluationSession,
  input: { text: string; parentId?: string; objectId?: string },
): Promise<{ comment: BoardComment }> {
  return request(session, "/comments", { method: "POST", body: JSON.stringify(input) });
}

export function updateBoardComment(
  session: EvaluationSession,
  commentId: string,
  text: string,
): Promise<{ comment: BoardComment }> {
  return request(session, `/comments/${encodeURIComponent(commentId)}`, {
    method: "PATCH",
    body: JSON.stringify({ text }),
  });
}

export function deleteBoardComment(
  session: EvaluationSession,
  commentId: string,
): Promise<{ comment: BoardComment }> {
  return request(session, `/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" });
}

export function markBoardNotificationRead(
  session: EvaluationSession,
  notificationId: string,
): Promise<{ id: string; readAt: string }> {
  return request(session, `/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: "POST",
  });
}

export function markAllBoardNotificationsRead(
  session: EvaluationSession,
): Promise<{ readAt: string }> {
  return request(session, "/notifications/read-all", { method: "POST" });
}
