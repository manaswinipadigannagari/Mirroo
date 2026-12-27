import { asyncHandler } from "../middleware/asyncHandler.js";
import { createEvaluationSession } from "../services/auth/evaluationTokenService.js";

export const postEvaluationSession = asyncHandler(async (_request, response) => {
  response.status(201).json(await createEvaluationSession());
});
