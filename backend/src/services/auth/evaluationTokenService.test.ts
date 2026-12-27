import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../../config/env.js";
import { createEvaluationSession, authenticateEvaluationToken } from "./evaluationTokenService.js";

test("evaluation session creation and tokens are disabled unless the explicit flag is enabled", async () => {
  const previous = env.evaluationApiEnabled;
  env.evaluationApiEnabled = false;
  try {
    await assert.rejects(createEvaluationSession(), (error: unknown) =>
      error instanceof Error && error.message === "Evaluation endpoints are disabled.",
    );
    await assert.rejects(authenticateEvaluationToken("expired-token"), (error: unknown) =>
      error instanceof Error && error.message === "Evaluation collaboration tokens are disabled.",
    );
  } finally {
    env.evaluationApiEnabled = previous;
  }
});
