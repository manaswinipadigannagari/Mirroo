export type BoardObjectType =
  | "sticky"
  | "rect"
  | "ellipse"
  | "text"
  | "connector"
  | "frame"
  | "drawing"
  | "comment";

export type BoardTool =
  | "select"
  | "pen"
  | "eraser"
  | "sticky"
  | "rect"
  | "ellipse"
  | "text"
  | "connector"
  | "frame"
  | "comment";

export interface BoardPoint {
  x: number;
  y: number;
}

export interface BoardObject {
  id: string;
  type: BoardObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color?: string;
  stroke?: string;
  fill?: string;
  points?: BoardPoint[];
  fromId?: string;
  toId?: string;
  label?: string;
  groupId?: string;
  groupLabel?: string;
  [key: string]: unknown;
}

export interface EvaluationSession {
  board_id: string;
  owner_token: string;
  editor_token?: string;
  commenter_token?: string;
  viewer_token?: string;
  role: "owner" | "editor" | "commenter" | "viewer";
}

export interface Collaborator {
  name: string;
  role: EvaluationSession["role"];
  color: string;
  clientId?: number;
  cursor?: BoardPoint | null;
  selection?: string[];
}

export interface BoardVersion {
  id: string;
  label: string;
  kind: "initial" | "periodic" | "milestone" | "restore";
  createdAt: string;
  createdBy: string;
}

export type ConnectionState = "connecting" | "online" | "reconnecting" | "offline";
