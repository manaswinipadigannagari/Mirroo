import { Schema } from "mongoose";
import type { ShapeData } from "../types/whiteboard.js";

const pointSchema = new Schema(
  {
    x: { type: Number, required: true, min: -100000, max: 100000 },
    y: { type: Number, required: true, min: -100000, max: 100000 },
  },
  { _id: false },
);

export const shapeSchema = new Schema<ShapeData>(
  {
    id: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    shapeType: {
      type: String,
      required: true,
      enum: ["rectangle", "ellipse", "line", "freehand", "text"],
    },
    x: { type: Number, required: true, min: -100000, max: 100000 },
    y: { type: Number, required: true, min: -100000, max: 100000 },
    width: { type: Number, required: true, min: 0, max: 100000 },
    height: { type: Number, required: true, min: 0, max: 100000 },
    points: {
      type: [pointSchema],
      default: [],
      validate: {
        validator: (points: unknown[]) => points.length <= 10000,
        message: "A drawing cannot contain more than 10000 points.",
      },
    },
    stroke: { type: String, required: true, match: /^#[0-9a-f]{6}$/i },
    fill: {
      type: String,
      required: true,
      validate: {
        validator: (color: string) => /^#[0-9a-f]{6}$/i.test(color) || color === "none" || color === "transparent",
        message: "Fill must be a supported color value.",
      },
    },
    text: { type: String, default: "", maxlength: 2000 },
  },
  { _id: false },
);
