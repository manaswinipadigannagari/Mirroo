import { asyncHandler } from "../middleware/asyncHandler.js";
import {
  clearSessionCookie,
  getAccount,
  getCookieToken,
  issueSessionCookie,
  loginAccount,
  registerAccount,
  requestPasswordReset,
  resetAccountPassword,
  verifySession,
} from "../services/auth/accountAuthService.js";

export const register = asyncHandler(async (request, response) => {
  const identity = await registerAccount(request.body);
  response.setHeader("Set-Cookie", issueSessionCookie(identity));
  response.status(201).json({ user: identity });
});

export const login = asyncHandler(async (request, response) => {
  const identity = await loginAccount(request.body);
  response.setHeader("Set-Cookie", issueSessionCookie(identity));
  response.json({ user: identity });
});

export const logout = asyncHandler(async (_request, response) => {
  response.setHeader("Set-Cookie", clearSessionCookie());
  response.json({ message: "Signed out." });
});

export const currentAccount = asyncHandler(async (request, response) => {
  const identity = request.accountUser ??
    await getAccount(verifySession(getCookieToken(request.headers.cookie) ?? ""));
  response.json({ user: identity });
});

export const forgotPassword = asyncHandler(async (request, response) => {
  const resetToken = await requestPasswordReset(request.body?.email);
  response.json({
    message: "If an account exists for that email, password reset instructions have been sent.",
    ...(process.env.NODE_ENV !== "production" && resetToken ? { resetToken } : {}),
  });
});

export const resetPassword = asyncHandler(async (request, response) => {
  await resetAccountPassword(request.body?.token, request.body?.password);
  response.setHeader("Set-Cookie", clearSessionCookie());
  response.json({ message: "Password updated. Sign in with your new password." });
});
