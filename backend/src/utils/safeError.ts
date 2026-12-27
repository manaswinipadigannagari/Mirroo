import { env } from "../config/env.js";

export function safeErrorSummary(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  let message = error instanceof Error
    ? error.message
    : typeof error === "string" ? error : "Unknown error.";

  for (const secret of [env.mongoUri, env.redisUrl, env.authJwtSecret, env.smtpPass, env.aiApiKey]) {
    if (secret && secret.length >= 4) message = message.split(secret).join("[redacted]");
  }
  message = message
    .replace(/((?:mongodb(?:\+srv)?|rediss?):\/\/)[^\s"'<>]+/gi, "$1[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 1000);
  return `${name}: ${message}`;
}
