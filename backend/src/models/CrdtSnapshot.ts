import { model, Schema, Types } from "mongoose";

export type SnapshotKind = "initial" | "periodic" | "milestone" | "restore";

interface CrdtSnapshotFields {
  boardId: Types.ObjectId;
  state: Buffer;
  stateVector: Buffer;
  throughSequence: number;
  label: string;
  kind: SnapshotKind;
  createdBy: string;
  createdAt: Date;
}

const crdtSnapshotSchema = new Schema<CrdtSnapshotFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true, index: true },
    state: { type: Buffer, required: true },
    stateVector: { type: Buffer, required: true },
    throughSequence: { type: Number, required: true, default: 0 },
    label: { type: String, required: true, maxlength: 120 },
    kind: { type: String, required: true, enum: ["initial", "periodic", "milestone", "restore"] },
    createdBy: { type: String, required: true, maxlength: 80 },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

crdtSnapshotSchema.index({ boardId: 1, createdAt: -1 });

export const CrdtSnapshotModel = model<CrdtSnapshotFields>("CrdtSnapshot", crdtSnapshotSchema);
