import { HttpError } from "../../errors/HttpError.js";
import { WhiteboardModel } from "../../models/Whiteboard.js";
import type { BoardAuth } from "../../types/crdt.js";
import type { UserIdentity } from "../../types/auth.js";
import { authenticateEvaluationToken } from "./evaluationTokenService.js";
import { getAccount, verifySession } from "./accountAuthService.js";

export async function authenticateBoardAccess(
  token: string,
  boardId: string,
): Promise<BoardAuth> {
  if (!token || token.length > 4096) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "A valid account or collaboration session is required.");
  }
  if (token.split(".").length !== 3) {
    return authenticateEvaluationToken(token, boardId);
  }

  const identity = await getAccount(verifySession(token));
  return authorizeAccountBoardAccess(identity, boardId);
}

export async function authorizeAccountBoardAccess(
  identity: UserIdentity,
  boardId: string,
): Promise<BoardAuth> {
  const board = await WhiteboardModel.findById(boardId).select("ownerId collaborators");
  if (!board) throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");
  const userId = identity.id;
  const role =
    board.ownerId?.toString() === userId
      ? "owner"
      : board.collaborators.find((member) => member.userId.toString() === userId)?.role;
  if (!role) throw new HttpError(403, "BOARD_ACCESS_DENIED", "You do not have access to this whiteboard.");
  return {
    boardId,
    role,
    displayName: identity.name,
    userId,
  };
}
