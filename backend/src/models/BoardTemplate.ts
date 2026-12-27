import { model, Schema, Types } from "mongoose";
import type { BoardObject } from "../types/crdt.js";

interface BoardTemplateFields {
  ownerUserId: Types.ObjectId;
  name: string;
  category: string;
  objects: BoardObject[];
  createdAt: Date;
  updatedAt: Date;
}

const boardTemplateSchema = new Schema<BoardTemplateFields>(
  {
    ownerUserId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    category: { type: String, required: true, trim: true, maxlength: 40 },
    objects: { type: Schema.Types.Mixed, required: true, validate: (items: unknown[]) => items.length <= 300 },
  },
  { timestamps: true, versionKey: false },
);

boardTemplateSchema.index({ ownerUserId: 1, updatedAt: -1 });

export const BoardTemplateModel = model<BoardTemplateFields>("BoardTemplate", boardTemplateSchema);
