import { Router } from "express";
import { postEvaluationSession } from "../controllers/evaluationController.js";

export const evaluationRoutes = Router();
evaluationRoutes.post("/session", postEvaluationSession);
