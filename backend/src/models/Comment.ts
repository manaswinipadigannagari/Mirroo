import { model, Schema, Types } from "mongoose";
import type { CommentData } from "../types/whiteboard.js";

export const commentSchema = new Schema<CommentData>(
  {
    id: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    text: { type: String, default: "", maxlength: 2000 },
    x: { type: Number, required: true, min: -100000, max: 100000 },
    y: { type: Number, required: true, min: -100000, max: 100000 },
  },
  { _id: false },
);

export interface ThreadedCommentFields {
  boardId: Types.ObjectId;
  authorUserId?: Types.ObjectId;
  authorTokenHash?: string;
  authorName: string;
  parentId?: Types.ObjectId;
  objectId?: string;
  text: string;
  mentions: Types.ObjectId[];
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const threadedCommentSchema = new Schema<ThreadedCommentFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true },
    authorUserId: { type: Schema.Types.ObjectId, ref: "User" },
    authorTokenHash: { type: String, maxlength: 64 },
    authorName: { type: String, required: true, trim: true, maxlength: 80 },
    parentId: { type: Schema.Types.ObjectId, ref: "ThreadedComment" },
    objectId: { type: String, trim: true, maxlength: 100 },
    text: { type: String, required: true, trim: true, minlength: 1, maxlength: 2000 },
    mentions: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    deletedAt: { type: Date },
  },
  { timestamps: true, versionKey: false },
);

threadedCommentSchema.index({ boardId: 1, createdAt: 1 });
threadedCommentSchema.index({ boardId: 1, parentId: 1, createdAt: 1 });

export const ThreadedCommentModel = model<ThreadedCommentFields>(
  "ThreadedComment",
  threadedCommentSchema,
);
