import { model, Schema, Types } from "mongoose";
import type { AiJobOperation, AiJobStatus } from "../types/ai.js";
import type { Role } from "../types/evaluation.js";

interface AiJobFields {
  boardId: Types.ObjectId;
  operation: AiJobOperation;
  status: AiJobStatus;
  progress: number;
  attempts: number;
  maxAttempts: number;
  requesterRole: Role;
  requesterName: string;
  requesterUserId?: string;
  requesterTokenHash?: string;
  input: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  cancelRequested: boolean;
  availableAt: Date;
  leaseUntil?: Date;
  completedAt?: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const aiJobSchema = new Schema<AiJobFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true },
    operation: { type: String, enum: ["cluster", "diagram", "summary", "facilitator", "critique"], required: true },
    status: {
      type: String,
      enum: ["pending", "processing", "completed", "failed", "cancelled"],
      default: "pending",
      required: true,
    },
    progress: { type: Number, min: 0, max: 100, default: 0 },
    attempts: { type: Number, min: 0, default: 0 },
    maxAttempts: { type: Number, min: 1, max: 5, default: 3 },
    requesterRole: { type: String, enum: ["owner", "editor", "commenter", "viewer"], required: true },
    requesterName: { type: String, required: true, maxlength: 80 },
    requesterUserId: { type: String, maxlength: 100 },
    requesterTokenHash: { type: String, maxlength: 64 },
    input: { type: Schema.Types.Mixed, required: true },
    result: { type: Schema.Types.Mixed },
    error: { type: String, maxlength: 500 },
    cancelRequested: { type: Boolean, default: false },
    availableAt: { type: Date, required: true, default: Date.now },
    leaseUntil: { type: Date },
    completedAt: { type: Date },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true, versionKey: false },
);

aiJobSchema.index({ status: 1, availableAt: 1, createdAt: 1 });
aiJobSchema.index({ boardId: 1, createdAt: -1 });

export const AiJobModel = model<AiJobFields>("AiJob", aiJobSchema);
