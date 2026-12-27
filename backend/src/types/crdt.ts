import type { Role } from "./evaluation.js";

export type BoardObjectType =
  | "sticky"
  | "rect"
  | "ellipse"
  | "text"
  | "connector"
  | "frame"
  | "drawing"
  | "comment";

export interface BoardObject {
  id: string;
  type: BoardObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  groupId?: string;
  groupLabel?: string;
  [key: string]: unknown;
}

export interface BoardAuth {
  boardId: string;
  role: Role;
  tokenHash?: string;
  displayName: string;
  userId?: string;
}

export interface CrdtSnapshotDto {
  id: string;
  label: string;
  kind: "initial" | "periodic" | "milestone" | "restore";
  createdAt: string;
  createdBy: string;
}
