import { Schema } from "mongoose";
import type { StickyNoteData } from "../types/whiteboard.js";

export const stickyNoteSchema = new Schema<StickyNoteData>(
  {
    id: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    text: { type: String, default: "", maxlength: 2000 },
    x: { type: Number, required: true, min: -100000, max: 100000 },
    y: { type: Number, required: true, min: -100000, max: 100000 },
    color: {
      type: String,
      required: true,
      enum: ["#FFF1A8", "#D8F3DC", "#DCE7FF", "#FFE0E6"],
    },
  },
  { _id: false },
);
