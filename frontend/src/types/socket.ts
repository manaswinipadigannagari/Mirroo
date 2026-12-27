import type { BoardObject, Collaborator, EvaluationSession } from "./crdt";
import type { BoardComment, BoardNotification } from "./comments";

export type SocketBinaryPayload = Uint8Array | ArrayBuffer;

export interface CrdtJoinResult {
  ok: boolean;
  error?: string;
  update?: SocketBinaryPayload;
  stateVector?: SocketBinaryPayload;
  user?: Pick<Collaborator, "name" | "role" | "color">;
  objects?: BoardObject[];
}

export interface SocketAck {
  ok: boolean;
  error?: string;
}

export interface ServerToClientEvents {
  "crdt:update": (update: SocketBinaryPayload) => void;
  "awareness:update": (update: SocketBinaryPayload) => void;
  "collaborator:joined": (user: Pick<Collaborator, "name" | "role" | "color">) => void;
  "collaborator:left": (socketId: string) => void;
  "comment:created": (comment: BoardComment) => void;
  "comment:updated": (comment: BoardComment) => void;
  "notification:new": (notification: BoardNotification) => void;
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
}

export type ClientRole = EvaluationSession["role"];
