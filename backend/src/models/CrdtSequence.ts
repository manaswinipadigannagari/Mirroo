import { model, Schema, Types } from "mongoose";

interface CrdtSequenceFields {
  boardId: Types.ObjectId;
  sequence: number;
}

const crdtSequenceSchema = new Schema<CrdtSequenceFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true, unique: true },
    sequence: { type: Number, required: true, default: 0 },
  },
  { versionKey: false },
);

export const CrdtSequenceModel = model<CrdtSequenceFields>("CrdtSequence", crdtSequenceSchema);
