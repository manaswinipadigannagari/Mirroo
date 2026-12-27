import type { EvaluationSession } from "../types/crdt";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";
const storageKey = "mirro.collaboration-session";

export async function getEvaluationSession(): Promise<EvaluationSession> {
  const search = new URLSearchParams(window.location.search);
  const accountBoardId = search.get("accountBoard");
  if (accountBoardId) {
    const response = await fetch(
      `${apiUrl}/api/whiteboards/${encodeURIComponent(accountBoardId)}/access`,
      { credentials: "include" },
    );
    const payload = (await response.json()) as { role?: EvaluationSession["role"]; error?: { message?: string } };
    if (!response.ok || !payload.role) {
      throw new Error(payload.error?.message || "You do not have access to this board.");
    }
    search.delete("accountBoard");
    window.history.replaceState({}, "", `${window.location.pathname}${search.size ? `?${search}` : ""}`);
    return { board_id: accountBoardId, owner_token: "", role: payload.role };
  }

  const sharedBoardId = search.get("board");
  const sharedToken = search.get("token");

  if (sharedBoardId && sharedToken) {
    const sharedSession: EvaluationSession = {
      board_id: sharedBoardId,
      owner_token: sharedToken,
      role: "editor",
    };
    sessionStorage.setItem(storageKey, JSON.stringify(sharedSession));
    search.delete("token");
    search.delete("board");
    const cleanUrl = `${window.location.pathname}${search.size ? `?${search}` : ""}`;
    window.history.replaceState({}, "", cleanUrl);
    return sharedSession;
  }

  const existing = sessionStorage.getItem(storageKey);
  if (existing) {
    try {
      const session = JSON.parse(existing) as EvaluationSession;
      if (session.board_id && session.owner_token) return session;
    } catch (error) {
      console.warn("Ignoring malformed local collaboration session.", error);
    }
  }

  const response = await fetch(`${apiUrl}/api/eval/session`, { method: "POST" });
  const payload = (await response.json()) as Partial<EvaluationSession> & {
    error?: { message?: string };
  };
  if (!response.ok || !payload.board_id || !payload.owner_token) {
    throw new Error(payload.error?.message || `Unable to create a board session (${response.status}).`);
  }

  const session: EvaluationSession = { ...payload, role: "owner" } as EvaluationSession;
  sessionStorage.setItem(storageKey, JSON.stringify(session));
  return session;
}

export function createEditorShareUrl(session: EvaluationSession): string {
  const token = session.editor_token || session.owner_token;
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("board", session.board_id);
  url.searchParams.set("token", token);
  return url.toString();
}

export function getRoleToken(session: EvaluationSession): string {
  return session.owner_token;
}
