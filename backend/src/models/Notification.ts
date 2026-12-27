import { model, Schema, Types } from "mongoose";

export type NotificationKind = "mention" | "reply";

export interface NotificationFields {
  boardId: Types.ObjectId;
  recipientUserId: Types.ObjectId;
  actorUserId?: Types.ObjectId;
  actorName: string;
  commentId: Types.ObjectId;
  type: NotificationKind;
  preview: string;
  readAt?: Date;
  createdAt: Date;
}

const notificationSchema = new Schema<NotificationFields>(
  {
    boardId: { type: Schema.Types.ObjectId, ref: "Whiteboard", required: true },
    recipientUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User" },
    actorName: { type: String, required: true, maxlength: 80 },
    commentId: { type: Schema.Types.ObjectId, ref: "ThreadedComment", required: true },
    type: { type: String, enum: ["mention", "reply"], required: true },
    preview: { type: String, required: true, maxlength: 180 },
    readAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

notificationSchema.index({ recipientUserId: 1, boardId: 1, createdAt: -1 });
notificationSchema.index({ recipientUserId: 1, readAt: 1 });
notificationSchema.index({ commentId: 1, recipientUserId: 1, type: 1 }, { unique: true });

export const NotificationModel = model<NotificationFields>("Notification", notificationSchema);
