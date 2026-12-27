import { Router } from "express";
import {
  currentAccount,
  forgotPassword,
  login,
  logout,
  register,
  resetPassword,
} from "../controllers/authController.js";
import { requireAccount } from "../middleware/accountAuth.js";
import { createRateLimiter } from "../middleware/rateLimit.js";

export const authRoutes = Router();

const signInRateLimit = createRateLimiter({
  id: "sign-in",
  limit: 10,
  windowMs: 15 * 60 * 1000,
});
const passwordResetRateLimit = createRateLimiter({
  id: "password-reset",
  limit: 5,
  windowMs: 60 * 60 * 1000,
});

authRoutes.post("/register", signInRateLimit, register);
authRoutes.post("/login", signInRateLimit, login);
authRoutes.post("/logout", logout);
authRoutes.get("/me", requireAccount, currentAccount);
authRoutes.post("/password/forgot", passwordResetRateLimit, forgotPassword);
authRoutes.post("/password/reset", passwordResetRateLimit, resetPassword);
