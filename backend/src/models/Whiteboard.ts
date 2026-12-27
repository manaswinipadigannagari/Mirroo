import { model, Schema, Types } from "mongoose";
import { commentSchema } from "./Comment.js";
import { shapeSchema } from "./Shape.js";
import { stickyNoteSchema } from "./StickyNote.js";
import type { WhiteboardContent } from "../types/whiteboard.js";

export interface WhiteboardFields extends WhiteboardContent {
  name: string;
  ownerId?: Types.ObjectId;
  collaborators: Array<{ userId: Types.ObjectId; role: "editor" | "commenter" | "viewer" }>;
}

function hasUniqueElementIds(elements: Array<{ id: string }>): boolean {
  return new Set(elements.map((element) => element.id)).size === elements.length;
}

const whiteboardSchema = new Schema<WhiteboardFields>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    ownerId: { type: Schema.Types.ObjectId, ref: "User" },
    collaborators: {
      type: [{
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        role: { type: String, enum: ["editor", "commenter", "viewer"], required: true },
      }],
      default: [],
    },
    stickyNotes: {
      type: [stickyNoteSchema],
      default: [],
      validate: { validator: hasUniqueElementIds, message: "Sticky note IDs must be unique within a whiteboard." },
    },
    shapes: {
      type: [shapeSchema],
      default: [],
      validate: { validator: hasUniqueElementIds, message: "Shape IDs must be unique within a whiteboard." },
    },
    comments: {
      type: [commentSchema],
      default: [],
      validate: { validator: hasUniqueElementIds, message: "Comment IDs must be unique within a whiteboard." },
    },
  },
  { timestamps: true },
);

whiteboardSchema.index({ updatedAt: -1 });

export const WhiteboardModel = model<WhiteboardFields>("Whiteboard", whiteboardSchema);
