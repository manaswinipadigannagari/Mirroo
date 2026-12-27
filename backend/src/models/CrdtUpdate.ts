import { model, Schema, Types } from "mongoose";
import type { Role } from "../types/evaluation.js";

interface CrdtUpdateFields {
  boardId: Types.ObjectId;
  sequence: number;
  hash: string;
  update: Buffer;
  actorRole: Role | "system";
  actorName: string;
  createdAt: Date;
}

const crdtUpdateSchema = new Schema<CrdtUpdateFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true, index: true },
    sequence: { type: Number, required: true },
    hash: { type: String, required: true },
    update: { type: Buffer, required: true },
    actorRole: {
      type: String,
      required: true,
      enum: ["owner", "editor", "commenter", "viewer", "system"],
    },
    actorName: { type: String, required: true, maxlength: 80 },
    createdAt: { type: Date, required: true, default: Date.now, index: true },
  },
  { versionKey: false },
);

crdtUpdateSchema.index({ boardId: 1, hash: 1 }, { unique: true });
crdtUpdateSchema.index({ boardId: 1, sequence: 1 }, { unique: true });
crdtUpdateSchema.index({ boardId: 1, createdAt: 1 });

export const CrdtUpdateModel = model<CrdtUpdateFields>("CrdtUpdate", crdtUpdateSchema);
