import { model, Schema, Types } from "mongoose";
import type { Role } from "../types/evaluation.js";

interface SessionToken {
  hash: string;
  role: Role;
}

interface EvaluationSessionFields {
  boardId: Types.ObjectId;
  tokens: SessionToken[];
  expiresAt: Date;
}

const sessionTokenSchema = new Schema<SessionToken>(
  {
    hash: { type: String, required: true, unique: true, index: true },
    role: { type: String, required: true, enum: ["owner", "editor", "commenter", "viewer"] },
  },
  { _id: false },
);

const evaluationSessionSchema = new Schema<EvaluationSessionFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true, index: true },
    tokens: { type: [sessionTokenSchema], required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true },
);

export const EvaluationSessionModel = model<EvaluationSessionFields>(
  "EvaluationSession",
  evaluationSessionSchema,
);
