import "dotenv/config";

function readPort(value: string | undefined): number {
  if (!value) return 4000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function readOptionalPort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function readAiTimeout(value: string | undefined): number {
  if (!value) return 45000;
  const timeout = Number(value);
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 180000) {
    throw new Error("AI_TIMEOUT_MS must be an integer between 1000 and 180000.");
  }
  return timeout;
}

function readTrustProxyHops(value: string | undefined): number {
  if (!value) return 0;
  const hops = Number(value);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 10.");
  }
  return hops;
}

function readBoolean(value: string | undefined, name: string, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be "true" or "false".`);
}

export const env = {
  port: readPort(process.env.PORT),
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
  mongoUri: process.env.MONGODB_URI?.trim() || undefined,
  redisUrl: process.env.REDIS_URL?.trim() || undefined,
  authJwtSecret: process.env.AUTH_JWT_SECRET,
  evaluationApiEnabled: readBoolean(process.env.EVAL_API_ENABLED, "EVAL_API_ENABLED", false),
  authCookieName: process.env.AUTH_COOKIE_NAME || "mirro_session",
  trustProxyHops: readTrustProxyHops(process.env.TRUST_PROXY_HOPS),
  aiWorkerEnabled: readBoolean(process.env.AI_WORKER_ENABLED, "AI_WORKER_ENABLED", true),
  appUrl: process.env.APP_URL || "http://localhost:5173",
  smtpHost: process.env.SMTP_HOST,
  smtpPort: readOptionalPort(process.env.SMTP_PORT, 587),
  smtpUser: process.env.SMTP_USER,
  smtpPass: process.env.SMTP_PASS,
  smtpFrom: process.env.SMTP_FROM || "Mirro <noreply@localhost>",
  aiApiKey: process.env.AI_API_KEY,
  aiProvider: process.env.AI_PROVIDER || "openai-compatible",
  aiApiUrl: process.env.AI_API_URL || "https://api.openai.com/v1/chat/completions",
  aiModel: process.env.AI_MODEL || "gpt-4o-mini",
  aiTimeoutMs: readAiTimeout(process.env.AI_TIMEOUT_MS),
};

export function validateStartupEnvironment(): void {
  if (!env.mongoUri) {
    throw new Error("MONGODB_URI is required; Mirro does not start without database persistence.");
  }
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(env.authCookieName)) {
    throw new Error("AUTH_COOKIE_NAME contains unsupported characters.");
  }
  if (process.env.NODE_ENV !== "production") return;

  if (!env.authJwtSecret || env.authJwtSecret.trim().length < 32) {
    throw new Error("Production requires AUTH_JWT_SECRET with at least 32 characters.");
  }
  if (!process.env.FRONTEND_URL || !process.env.APP_URL) {
    throw new Error("Production requires explicit FRONTEND_URL and APP_URL values.");
  }
  for (const [name, value] of [["FRONTEND_URL", env.frontendUrl], ["APP_URL", env.appUrl]] as const) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${name} must be a valid absolute URL.`);
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error(`${name} must be an HTTPS URL without embedded credentials in production.`);
    }
    if (name === "FRONTEND_URL" && (url.pathname !== "/" || url.search || url.hash)) {
      throw new Error("FRONTEND_URL must be an origin without a path, query, or fragment.");
    }
    if (name === "APP_URL" && (url.pathname !== "/" || url.search || url.hash)) {
      throw new Error("APP_URL must be an origin without a path, query, or fragment.");
    }
  }
  if (!/^mongodb(?:\+srv)?:\/\//.test(env.mongoUri)) {
    throw new Error("MONGODB_URI must use the mongodb:// or mongodb+srv:// scheme.");
  }
  if (!env.redisUrl) {
    throw new Error("Production requires REDIS_URL for shared Socket.IO, collaboration, and rate-limit state.");
  }
  let redisUrl: URL;
  try {
    redisUrl = new URL(env.redisUrl);
  } catch {
    throw new Error("REDIS_URL must be a valid redis:// or rediss:// URL.");
  }
  if (!["redis:", "rediss:"].includes(redisUrl.protocol) || !redisUrl.hostname) {
    throw new Error("REDIS_URL must be a valid redis:// or rediss:// URL.");
  }
  const mailSettings = [env.smtpHost, env.smtpUser, env.smtpPass];
  if (!mailSettings.every((value) => Boolean(value?.trim())) || !process.env.SMTP_FROM?.trim()) {
    throw new Error("Production requires SMTP_HOST, SMTP_USER, SMTP_PASS, and SMTP_FROM for password reset.");
  }
  if (env.aiApiKey) {
    if (env.aiProvider !== "openai-compatible") {
      throw new Error("AI_PROVIDER must be openai-compatible; no other provider adapter is currently configured.");
    }
    if (!env.aiModel.trim()) {
      throw new Error("AI_MODEL is required when AI_API_KEY is configured.");
    }
    let aiUrl: URL;
    try {
      aiUrl = new URL(env.aiApiUrl);
    } catch {
      throw new Error("AI_API_URL must be a valid HTTPS URL when AI_API_KEY is configured.");
    }
    if (aiUrl.protocol !== "https:" || aiUrl.username || aiUrl.password) {
      throw new Error("AI_API_URL must be an HTTPS URL without embedded credentials in production.");
    }
  }
}
