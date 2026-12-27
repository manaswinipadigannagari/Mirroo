import type { Role } from "./evaluation.js";

export interface CommentDto {
  id: string;
  boardId: string;
  authorId: string | null;
  authorName: string;
  parentId: string | null;
  objectId: string | null;
  text: string;
  mentions: string[];
  canManage?: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface BoardMemberDto {
  id: string;
  name: string;
  role: Role;
}

export interface NotificationDto {
  id: string;
  boardId: string;
  commentId: string;
  actorName: string;
  type: "mention" | "reply";
  preview: string;
  readAt: string | null;
  createdAt: string;
}
