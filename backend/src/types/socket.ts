import type { BoardAuth, BoardObject } from "./crdt.js";
import type { UserIdentity } from "./auth.js";
import type { Role } from "./evaluation.js";
import type { WhiteboardContent, WhiteboardDto } from "./whiteboard.js";
import type { CommentDto, NotificationDto } from "./comments.js";

export interface SocketUser {
  name: string;
  role: Role;
  color: string;
}

export interface CrdtJoinResult {
  ok: boolean;
  error?: string;
  update?: Uint8Array;
  stateVector?: Uint8Array;
  user?: SocketUser;
  objects?: BoardObject[];
}

export interface SocketAck {
  ok: boolean;
  error?: string;
}

export interface SocketData {
  auth?: BoardAuth;
  accountUser?: UserIdentity;
  boardId?: string;
  user?: SocketUser;
  cursorColor?: string;
}

export interface InterServerEvents {}

export interface ServerToClientEvents {
  "crdt:update": (update: Uint8Array) => void;
  "awareness:update": (update: Uint8Array) => void;
  "collaborator:joined": (user: SocketUser) => void;
  "collaborator:left": (socketId: string) => void;
  "board:updated": (board: WhiteboardDto) => void;
  "board:deleted": (boardId: string) => void;
  "comment:created": (comment: CommentDto) => void;
  "comment:updated": (comment: CommentDto) => void;
  "notification:new": (notification: NotificationDto) => void;
  "notification:read": (payload: {
    id?: string;
    boardId: string;
    readAt: string;
    all?: boolean;
  }) => void;
}

export interface ClientToServerEvents {
  "crdt:join": (
    boardId: string,
    stateVector: Uint8Array,
    acknowledge: (result: CrdtJoinResult) => void,
  ) => void;
  "crdt:update": (update: Uint8Array, acknowledge: (result: SocketAck) => void) => void;
  "awareness:update": (update: Uint8Array) => void;
  "board:save": (
    payload: { boardId: string; content: WhiteboardContent },
    acknowledge: (result: SocketAck) => void,
  ) => void;
}

export type AuthenticatedSocketData = SocketData;
