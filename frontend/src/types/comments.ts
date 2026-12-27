import type { EvaluationSession } from "./crdt";

export interface BoardComment {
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

export interface BoardMember {
  id: string;
  name: string;
  role: EvaluationSession["role"];
}

export interface BoardNotification {
  id: string;
  boardId: string;
  commentId: string;
  actorName: string;
  type: "mention" | "reply";
  preview: string;
  readAt: string | null;
  createdAt: string;
}
