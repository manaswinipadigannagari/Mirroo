import type { RequestHandler } from "express";
import { HttpError } from "../errors/HttpError.js";
import {
  getAccount,
  getCookieToken,
  verifySession,
} from "../services/auth/accountAuthService.js";

export const requireAccount: RequestHandler = (request, _response, next) => {
  void (async () => {
    const authorization = request.header("authorization");
    const bearer = authorization?.match(/^Bearer\s+([A-Za-z0-9._-]+)$/)?.[1];
    const token = bearer ?? getCookieToken(request.headers.cookie);
    if (!token) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue.");
    request.accountUser = await getAccount(verifySession(token));
  })().then(() => next(), next);
};
