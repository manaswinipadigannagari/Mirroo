import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { HttpError } from "../../errors/HttpError.js";
import { env } from "../../config/env.js";
import { EvaluationSessionModel } from "../../models/EvaluationSession.js";
import { WhiteboardModel } from "../../models/Whiteboard.js";
import type { BoardAuth } from "../../types/crdt.js";
import type { EvaluationSessionResponse, Role } from "../../types/evaluation.js";
import { initializeCrdtBoard } from "../crdt/crdtDocumentService.js";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createEvaluationSession(): Promise<EvaluationSessionResponse> {
  if (!env.evaluationApiEnabled) {
    throw new HttpError(404, "EVALUATION_API_DISABLED", "Evaluation endpoints are disabled.");
  }
  if (mongoose.connection.readyState !== 1) {
    throw new HttpError(503, "DATABASE_UNAVAILABLE", "MongoDB is required to create a collaboration session.");
  }

  const board = await WhiteboardModel.create({ name: "Team brainstorm" });
  const generated = {
    owner: randomBytes(32).toString("base64url"),
    editor: randomBytes(32).toString("base64url"),
    commenter: randomBytes(32).toString("base64url"),
    viewer: randomBytes(32).toString("base64url"),
  };
  await EvaluationSessionModel.create({
    boardId: board._id,
    tokens: Object.entries(generated).map(([role, token]) => ({
      role: role as Role,
      hash: hashToken(token),
    })),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  await initializeCrdtBoard(board._id.toString());

  return {
    board_id: board._id.toString(),
    owner_token: generated.owner,
    editor_token: generated.editor,
    commenter_token: generated.commenter,
    viewer_token: generated.viewer,
  };
}

export async function authenticateEvaluationToken(
  token: string,
  expectedBoardId?: string,
): Promise<BoardAuth> {
  if (!env.evaluationApiEnabled) {
    throw new HttpError(401, "EVALUATION_API_DISABLED", "Evaluation collaboration tokens are disabled.");
  }
  if (!token || token.length > 200) {
    throw new HttpError(401, "INVALID_TOKEN", "A valid collaboration token is required.");
  }

  const tokenHash = hashToken(token);
  const session = await EvaluationSessionModel.findOne({
    tokens: { $elemMatch: { hash: tokenHash } },
    expiresAt: { $gt: new Date() },
  });
  const tokenEntry = session?.tokens.find((entry) => entry.hash === tokenHash);
  if (!session || !tokenEntry) {
    throw new HttpError(401, "INVALID_TOKEN", "Collaboration token is invalid or expired.");
  }

  const boardId = session.boardId.toString();
  if (expectedBoardId && boardId !== expectedBoardId) {
    throw new HttpError(403, "BOARD_ACCESS_DENIED", "This token does not grant access to this whiteboard.");
  }

  return {
    boardId,
    role: tokenEntry.role,
    tokenHash,
    displayName: tokenEntry.role[0].toUpperCase() + tokenEntry.role.slice(1),
  };
}

export function hashEvaluationToken(token: string): string {
  return hashToken(token);
}
