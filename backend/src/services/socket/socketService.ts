import mongoose from "mongoose";
import type { Server } from "socket.io";
import { HttpError } from "../../errors/HttpError.js";
import { safeErrorSummary } from "../../utils/safeError.js";
import { authenticateEvaluationToken } from "../auth/evaluationTokenService.js";
import { getAccount, getCookieToken, verifySession } from "../auth/accountAuthService.js";
import { authorizeAccountBoardAccess } from "../auth/boardAccessService.js";
import {
  applyClientCrdtUpdate,
  applyPresenceUpdate,
  configureCrdtBroadcast,
  getCrdtBoard,
  getCrdtSyncState,
  markSocketJoined,
  markSocketLeft,
} from "../crdt/crdtDocumentService.js";
import type { WhiteboardDto } from "../../types/whiteboard.js";
import type { BoardAuth } from "../../types/crdt.js";
import type {
  AuthenticatedSocketData,
  ClientToServerEvents,
  InterServerEvents,
  ServerToClientEvents,
} from "../../types/socket.js";

export type MirroSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  AuthenticatedSocketData
>;

export const cursorColors = [
  "#7158c8", "#248a72", "#d05b72", "#3177bd",
  "#aa6b19", "#7652a8", "#168aad", "#b84a62",
  "#397a46", "#b35f00", "#5366a8", "#9d4777",
  "#087f8c", "#745b18", "#405b8a", "#8b4c36",
];
export function accountSocketRoom(userId: string): string {
  return `account:${userId}`;
}

const localActiveColors = new Map<string, Map<string, string>>();

type CursorColorAllocator = (
  boardId: string,
  socketId: string,
  colors: string[],
) => Promise<string>;
type CursorColorReleaser = (boardId: string, socketId: string) => Promise<void>;

async function allocateLocalColor(boardId: string, socketId: string, colors: string[]): Promise<string> {
  const active = localActiveColors.get(boardId) ?? new Map<string, string>();
  const alreadyAssigned = active.get(socketId);
  if (alreadyAssigned) return alreadyAssigned;
  const used = new Set(active.values());
  const color = colors.find((candidate) => !used.has(candidate)) ?? colors[active.size % colors.length];
  active.set(socketId, color);
  localActiveColors.set(boardId, active);
  return color;
}

async function releaseLocalColor(boardId: string, socketId: string): Promise<void> {
  const active = localActiveColors.get(boardId);
  if (!active) return;
  active.delete(socketId);
  if (!active.size) localActiveColors.delete(boardId);
}

let allocateCursorColor: CursorColorAllocator = allocateLocalColor;
let releaseCursorColor: CursorColorReleaser = releaseLocalColor;
let refreshCursorColor: CursorColorReleaser = async () => undefined;

export function configureCursorColorAllocation(
  allocator: CursorColorAllocator,
  releaser: CursorColorReleaser,
  refresher: CursorColorReleaser = async () => undefined,
): void {
  allocateCursorColor = allocator;
  releaseCursorColor = releaser;
  refreshCursorColor = refresher;
}

function messageFrom(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
    return error.message;
  }
  return "Collaboration request failed.";
}

function getAuth(auth: BoardAuth | undefined): BoardAuth {
  if (!auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Collaboration token is required.");
  return auth;
}

export function emitWhiteboardUpdated(io: MirroSocketServer | undefined, board: WhiteboardDto): void {
  io?.to(board.id).emit("board:updated", board);
}

export function emitWhiteboardDeleted(io: MirroSocketServer | undefined, boardId: string): void {
  io?.to(boardId).emit("board:deleted", boardId);
}

export function registerSocketHandlers(io: MirroSocketServer): void {
  configureCrdtBroadcast(
    (boardId, update, exceptSocketId) => {
      const room = io.to(boardId);
      if (exceptSocketId) room.except(exceptSocketId).emit("crdt:update", update);
      else room.emit("crdt:update", update);
    },
    (boardId, update, exceptSocketId) => {
      const room = io.to(boardId);
      if (exceptSocketId) room.except(exceptSocketId).emit("awareness:update", update);
      else room.emit("awareness:update", update);
    },
  );

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    const cookieToken = getCookieToken(socket.handshake.headers.cookie);
    const sessionToken = typeof token === "string" ? token : cookieToken;
    if (!sessionToken) {
      next(new Error("Collaboration token is required."));
      return;
    }

    void (async () => {
      if (sessionToken.split(".").length === 3) {
        socket.data.accountUser = await getAccount(verifySession(sessionToken));
      } else {
        socket.data.auth = await authenticateEvaluationToken(sessionToken);
      }
    })().then(
      () => next(),
      (error: unknown) => next(new Error(messageFrom(error))),
    );
  });

  io.on("connection", (socket) => {
    if (socket.data.accountUser) {
      void socket.join(accountSocketRoom(socket.data.accountUser.id));
    }
    const cursorColorRefreshTimer = setInterval(() => {
      const boardId = socket.data.boardId;
      if (!boardId || !socket.data.cursorColor) return;
      void refreshCursorColor(boardId, socket.id).catch((error: unknown) => {
        console.error("Unable to refresh collaborator cursor color:", safeErrorSummary(error));
      });
    }, 15 * 60 * 1000);
    cursorColorRefreshTimer.unref();

    socket.on("crdt:join", async (boardId, stateVector, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      let joinedBoard = false;
      try {
        const auth = socket.data.auth ??
          (socket.data.accountUser
            ? await authorizeAccountBoardAccess(socket.data.accountUser, boardId)
            : undefined);
        if (auth) socket.data.auth = auth;
        const authorized = getAuth(auth);
        if (boardId !== authorized.boardId) {
          acknowledge({ ok: false, error: "Token does not grant access to this board." });
          return;
        }

        await socket.join(boardId);
        joinedBoard = true;
        const sync = await getCrdtSyncState(boardId, stateVector);
        socket.data.boardId = boardId;
        const color = socket.data.cursorColor ??
          await allocateCursorColor(boardId, socket.id, cursorColors);
        socket.data.cursorColor = color;
        const user = { name: authorized.displayName, role: authorized.role, color };
        socket.data.user = user;
        markSocketJoined(sync.entry, socket.id);
        socket.to(boardId).emit("collaborator:joined", user);
        acknowledge({
          ok: true,
          update: sync.update,
          stateVector: sync.stateVector,
          objects: sync.objects,
          user,
        });
      } catch (error) {
        if (socket.data.cursorColor) {
          await releaseCursorColor(boardId, socket.id).catch((releaseError: unknown) => {
            console.error("Unable to release collaborator cursor color:", safeErrorSummary(releaseError));
          });
          socket.data.cursorColor = undefined;
        }
        if (joinedBoard) await socket.leave(boardId);
        acknowledge({ ok: false, error: messageFrom(error) });
      }
    });

    socket.on("crdt:update", async (update, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      try {
        const auth = getAuth(socket.data.auth);
        const boardId = socket.data.boardId;
        if (!boardId || boardId !== auth.boardId) {
          acknowledge({ ok: false, error: "Join the authorized board before sending updates." });
          return;
        }
        await applyClientCrdtUpdate(boardId, update, auth, socket.id);
        acknowledge({ ok: true });
      } catch (error) {
        acknowledge({ ok: false, error: messageFrom(error) });
      }
    });

    socket.on("awareness:update", async (update) => {
      const boardId = socket.data.boardId;
      const user = socket.data.user;
      if (!boardId || !user) return;
      try {
        if (socket.data.cursorColor) await refreshCursorColor(boardId, socket.id);
        await applyPresenceUpdate(boardId, socket.id, update, user);
      } catch (error) {
        console.error("Unable to apply collaborator presence update:", safeErrorSummary(error));
      }
    });

    socket.on("disconnect", () => {
      clearInterval(cursorColorRefreshTimer);
      const boardId = socket.data.boardId;
      const auth = socket.data.auth;
      if (!boardId || !auth) return;
      if (socket.data.cursorColor) {
        void releaseCursorColor(boardId, socket.id).catch((error: unknown) => {
          console.error("Unable to release collaborator cursor color:", safeErrorSummary(error));
        });
        socket.data.cursorColor = undefined;
      }
      void flushCrdtUpdatesForLeave(boardId, socket.id, io).catch((error: unknown) => {
        console.error("Unable to clean up collaboration client:", safeErrorSummary(error));
      });
    });
  });
}

async function flushCrdtUpdatesForLeave(
  boardId: string,
  socketId: string,
  io: MirroSocketServer,
): Promise<void> {
  const entry = await getCrdtBoard(boardId);
  markSocketLeft(boardId, entry, socketId);
  io.to(boardId).except(socketId).emit("collaborator:left", socketId);
}

