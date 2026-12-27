import { model, Schema } from "mongoose";

export interface UserFields {
  name: string;
  email: string;
  passwordHash: string;
  avatarUrl?: string;
  passwordResetHash?: string;
  passwordResetExpiresAt?: Date;
  lastLoginAt?: Date;
}

const userSchema = new Schema<UserFields>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: { type: String, required: true, select: false },
    avatarUrl: { type: String, trim: true, maxlength: 2048 },
    passwordResetHash: { type: String, select: false },
    passwordResetExpiresAt: { type: Date, select: false },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
);

export const UserModel = model<UserFields>("User", userSchema);
