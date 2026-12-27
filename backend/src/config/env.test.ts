import assert from "node:assert/strict";
import test from "node:test";
import { env, validateStartupEnvironment } from "./env.js";

test("production startup requires MongoDB, a strong JWT key, and HTTPS public origins", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalFrontend = process.env.FRONTEND_URL;
  const originalAppUrl = process.env.APP_URL;
  const originalSmtpFrom = process.env.SMTP_FROM;
  const original = {
    mongoUri: env.mongoUri,
    authJwtSecret: env.authJwtSecret,
    frontendUrl: env.frontendUrl,
    appUrl: env.appUrl,
    redisUrl: env.redisUrl,
    smtpHost: env.smtpHost,
    smtpUser: env.smtpUser,
    smtpPass: env.smtpPass,
    smtpFrom: env.smtpFrom,
    aiApiKey: env.aiApiKey,
    aiProvider: env.aiProvider,
    aiApiUrl: env.aiApiUrl,
  };
  try {
    process.env.NODE_ENV = "production";
    env.mongoUri = undefined;
    assert.throws(validateStartupEnvironment, /MONGODB_URI is required/);

    env.mongoUri = "mongodb+srv://cluster.example/mirro";
    env.authJwtSecret = "too-short";
    assert.throws(validateStartupEnvironment, /AUTH_JWT_SECRET/);

    env.authJwtSecret = "a".repeat(32);
    env.frontendUrl = "http://mirro.example";
    env.appUrl = "https://mirro.example";
    process.env.FRONTEND_URL = env.frontendUrl;
    process.env.APP_URL = env.appUrl;
    assert.throws(validateStartupEnvironment, /FRONTEND_URL must be an HTTPS URL/);

    env.frontendUrl = "https://mirro.example";
    process.env.FRONTEND_URL = env.frontendUrl;
    env.redisUrl = undefined;
    assert.throws(validateStartupEnvironment, /REDIS_URL/);

    env.redisUrl = "redis://redis.example:6379";
    assert.throws(validateStartupEnvironment, /SMTP_HOST, SMTP_USER, SMTP_PASS, and SMTP_FROM/);

    env.smtpHost = "smtp.example";
    env.smtpUser = "mailer";
    env.smtpPass = "mailer-password";
    env.smtpFrom = "Mirro <noreply@mirro.example>";
    process.env.SMTP_FROM = env.smtpFrom;
    assert.doesNotThrow(validateStartupEnvironment);

    env.aiApiKey = "configured-test-key";
    env.aiApiUrl = "http://insecure-provider.example/v1/chat/completions";
    assert.throws(validateStartupEnvironment, /AI_API_URL must be an HTTPS URL/);

    env.aiProvider = "unsupported";
    env.aiApiUrl = "https://provider.example/v1/chat/completions";
    assert.throws(validateStartupEnvironment, /AI_PROVIDER must be openai-compatible/);
  } finally {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = originalFrontend;
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
    if (originalSmtpFrom === undefined) delete process.env.SMTP_FROM;
    else process.env.SMTP_FROM = originalSmtpFrom;
    Object.assign(env, original);
  }
});
