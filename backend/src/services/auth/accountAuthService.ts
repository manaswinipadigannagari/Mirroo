import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import { HttpError } from "../../errors/HttpError.js";
import { UserModel } from "../../models/User.js";
import { env } from "../../config/env.js";
import type { JwtIdentity, UserIdentity } from "../../types/auth.js";

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const PASSWORD_ROUNDS = 12;

function jwtSecret(): string {
  if (!env.authJwtSecret || env.authJwtSecret.length < 32) {
    throw new HttpError(503, "AUTH_NOT_CONFIGURED", "AUTH_JWT_SECRET must contain at least 32 characters.");
  }
  return env.authJwtSecret;
}

function toIdentity(user: { _id: unknown; name: string; email: string }): UserIdentity {
  return { id: String(user._id), name: user.name, email: user.email };
}

function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueSessionCookie(identity: UserIdentity): string {
  const token = jwt.sign(
    { name: identity.name, email: identity.email },
    jwtSecret(),
    { subject: identity.id, expiresIn: SESSION_TTL_SECONDS },
  );
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${env.authCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${env.authCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export async function registerAccount(input: unknown): Promise<UserIdentity> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "INVALID_REGISTRATION", "Registration details are invalid.");
  }
  const values = input as Record<string, unknown>;
  const name = typeof values.name === "string" ? values.name.trim() : "";
  const email = typeof values.email === "string" ? values.email.trim().toLowerCase() : "";
  const password = typeof values.password === "string" ? values.password : "";
  if (!name || name.length > 80) {
    throw new HttpError(400, "INVALID_NAME", "Name must contain 1 to 80 characters.");
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  if (password.length < 12 || password.length > 128) {
    throw new HttpError(400, "INVALID_PASSWORD", "Password must contain 12 to 128 characters.");
  }
  try {
    const user = await UserModel.create({
      name,
      email,
      passwordHash: await bcrypt.hash(password, PASSWORD_ROUNDS),
    });
    return toIdentity(user);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      throw new HttpError(409, "EMAIL_IN_USE", "An account with this email already exists.");
    }
    throw error;
  }
}

export async function loginAccount(input: unknown): Promise<UserIdentity> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "INVALID_CREDENTIALS", "Email or password is incorrect.");
  }
  const values = input as Record<string, unknown>;
  const email = typeof values.email === "string" ? values.email.trim().toLowerCase() : "";
  const password = typeof values.password === "string" ? values.password : "";
  const user = await UserModel.findOne({ email }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
  }
  user.lastLoginAt = new Date();
  await user.save();
  return toIdentity(user);
}

export function verifySession(token: string): JwtIdentity {
  const secret = jwtSecret();
  try {
    const claims = jwt.verify(token, secret);
    if (!claims || typeof claims !== "object" || typeof claims.sub !== "string") {
      throw new Error("Missing subject.");
    }
    return {
      id: claims.sub,
      name: typeof claims.name === "string" ? claims.name : "",
      email: typeof claims.email === "string" ? claims.email : "",
      iat: claims.iat,
      exp: claims.exp,
    };
  } catch {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Your session is invalid or expired.");
  }
}

export async function getAccount(identity: JwtIdentity): Promise<UserIdentity> {
  const user = await UserModel.findById(identity.id).select("_id name email");
  if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Your account no longer exists.");
  return toIdentity(user);
}

export async function requestPasswordReset(emailValue: unknown): Promise<string | undefined> {
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return undefined;
  const user = await UserModel.findOne({ email });
  if (!user) return undefined;

  const token = randomBytes(32).toString("base64url");
  user.passwordResetHash = hashResetToken(token);
  user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
  await user.save();

  const resetUrl = new URL("/reset-password", env.appUrl);
  resetUrl.searchParams.set("token", token);
  if (env.smtpHost && env.smtpUser && env.smtpPass) {
    const transport = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpPort === 465,
      auth: { user: env.smtpUser, pass: env.smtpPass },
    });
    try {
      await transport.sendMail({
        from: env.smtpFrom,
        to: user.email,
        subject: "Reset your Mirro password",
        text: `Use this link within 30 minutes to reset your password: ${resetUrl.toString()}`,
      });
    } finally {
      transport.close();
    }
    return undefined;
  }

  if (process.env.NODE_ENV !== "production") return token;
  console.error("Password reset was requested but SMTP is not configured.");
  return undefined;
}

export async function resetAccountPassword(tokenValue: unknown, passwordValue: unknown): Promise<void> {
  const token = typeof tokenValue === "string" ? tokenValue : "";
  const password = typeof passwordValue === "string" ? passwordValue : "";
  if (password.length < 12 || password.length > 128) {
    throw new HttpError(400, "INVALID_PASSWORD", "Password must contain 12 to 128 characters.");
  }
  const user = await UserModel.findOne({
    passwordResetHash: hashResetToken(token),
    passwordResetExpiresAt: { $gt: new Date() },
  }).select("+passwordResetHash +passwordResetExpiresAt");
  if (!user) throw new HttpError(400, "INVALID_RESET_TOKEN", "Password reset link is invalid or expired.");
  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: { passwordHash: await bcrypt.hash(password, PASSWORD_ROUNDS) },
      $unset: { passwordResetHash: 1, passwordResetExpiresAt: 1 },
    },
  );
}

export function getCookieToken(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const prefix = `${env.authCookieName}=`;
  for (const pair of cookieHeader.split(";")) {
    const trimmed = pair.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
