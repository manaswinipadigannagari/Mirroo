import type { RequestHandler } from "express";
import { HttpError } from "../errors/HttpError.js";
import { asyncHandler } from "./asyncHandler.js";
import { authenticateEvaluationToken } from "../services/auth/evaluationTokenService.js";
import { authenticateBoardAccess } from "../services/auth/boardAccessService.js";
import { getCookieToken } from "../services/auth/accountAuthService.js";
import type { Role } from "../types/evaluation.js";

export const requireEvaluationToken = asyncHandler(async (request, _response) => {
  const authorization = request.header("authorization");
  const match = authorization?.match(/^Bearer\s+([A-Za-z0-9_-]+)$/);
  if (!match) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Bearer collaboration token is required.");
  }

  request.boardAuth = await authenticateEvaluationToken(match[1]);
});

export function requireBoardAccess(parameterName = "boardId"): RequestHandler {
  return (request, _response, next) => {
    void (async () => {
      const boardId = request.params[parameterName];
      if (typeof boardId !== "string") {
        throw new HttpError(400, "INVALID_WHITEBOARD_ID", "Whiteboard ID is invalid.");
      }
      const authorization = request.header("authorization");
      const bearer = authorization?.match(/^Bearer\s+([A-Za-z0-9._-]+)$/)?.[1];
      const token = bearer ?? getCookieToken(request.headers.cookie);
      if (!token) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in or provide a collaboration token.");
      request.boardAuth = await authenticateBoardAccess(token, boardId);
    })().then(() => next(), next);
  };
}

export function requireBoardMatch(parameterName = "boardId"): RequestHandler {
  return (request, _response, next) => {
    const boardId = request.params[parameterName];
    if (typeof boardId !== "string" || request.boardAuth?.boardId !== boardId) {
      next(new HttpError(403, "BOARD_ACCESS_DENIED", "This token does not grant access to this whiteboard."));
      return;
    }
    next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (request, _response, next) => {
    if (!request.boardAuth || !roles.includes(request.boardAuth.role)) {
      next(new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your collaboration role cannot perform this action."));
      return;
    }
    next();
  };
}
