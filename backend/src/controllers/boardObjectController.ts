import type { Request } from "express";
import { HttpError } from "../errors/HttpError.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireBoardAccess, requireBoardMatch, requireRole } from "../middleware/evaluationAuth.js";
import { parseBoardObject } from "../services/crdt/boardObjectSchema.js";
import {
  applyObjectPatch,
  createCrdtSnapshot,
  getBoardObjects as readCrdtBoardObjects,
  getCrdtObjects,
  listCrdtSnapshots,
  mutateCrdtBoard,
  restoreCrdtSnapshot,
} from "../services/crdt/crdtDocumentService.js";
import { removeDocumentObject, upsertDocumentObject } from "../services/crdt/boardObjectSchema.js";
import type { BoardAuth, BoardObject } from "../types/crdt.js";
import type { Role } from "../types/evaluation.js";

const editableRoles: Role[] = ["owner", "editor"];

function routeId(request: Request, key: string): string {
  const value = request.params[key];
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_ROUTE_ID", `${key} is invalid.`);
  }
  return value;
}

function requestAuth(request: Request): BoardAuth {
  if (!request.boardAuth) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Collaboration token is required.");
  }
  return request.boardAuth;
}

function authorizeObjectCreate(auth: BoardAuth, object: BoardObject): void {
  if (editableRoles.includes(auth.role)) return;
  if (auth.role === "commenter" && object.type === "comment") return;
  throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot create this object.");
}

function authorizeObjectPatch(auth: BoardAuth, current: BoardObject, patch: unknown): void {
  if (editableRoles.includes(auth.role)) return;
  if (auth.role !== "commenter" || current.type !== "comment") {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot edit this object.");
  }
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((key) => key !== "text")
  ) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Commenters may only change comment text.");
  }
}

export const boardObjectAuth = [requireBoardAccess(), requireBoardMatch()];

export const getBoardObjects = asyncHandler(async (request, response) => {
  response.json({ objects: await getCrdtObjects(routeId(request, "boardId")) });
});

export const postBoardObject = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const object = parseBoardObject(request.body, true);
  authorizeObjectCreate(auth, object);
  const boardId = routeId(request, "boardId");
  await mutateCrdtBoard(boardId, auth, (doc) => {
    if (readCrdtBoardObjects(doc).length >= 2000) {
      throw new HttpError(413, "BOARD_OBJECT_LIMIT", "A board may contain at most 2000 objects.");
    }
    upsertDocumentObject(doc, object);
  });
  response.status(201).json({ id: object.id });
});

export const patchBoardObject = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const boardId = routeId(request, "boardId");
  const objectId = routeId(request, "objectId");
  let updated: BoardObject | undefined;
  await mutateCrdtBoard(boardId, auth, (doc) => {
    const current = readCrdtBoardObjects(doc).find((object) => object.id === objectId);
    if (!current) throw new HttpError(404, "OBJECT_NOT_FOUND", "Board object was not found.");
    authorizeObjectPatch(auth, current, request.body);
    updated = applyObjectPatch(doc, objectId, request.body);
  });
  response.json({ id: updated?.id });
});

export const deleteBoardObject = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!editableRoles.includes(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot delete board objects.");
  }
  const boardId = routeId(request, "boardId");
  const objectId = routeId(request, "objectId");
  await mutateCrdtBoard(boardId, auth, (doc) => {
    if (!removeDocumentObject(doc, objectId)) {
      throw new HttpError(404, "OBJECT_NOT_FOUND", "Board object was not found.");
    }
  });
  response.json({ id: objectId });
});

export const getBoardVersions = asyncHandler(async (request, response) => {
  const boardId = routeId(request, "boardId");
  response.json({ versions: await listCrdtSnapshots(boardId) });
});

export const postBoardVersion = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!editableRoles.includes(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot create board versions.");
  }
  const label =
    typeof request.body?.label === "string" && request.body.label.trim()
      ? request.body.label.trim().slice(0, 120)
      : "Manual version";
  const snapshot = await createCrdtSnapshot(
    routeId(request, "boardId"),
    label,
    auth.displayName,
  );
  response.status(201).json({
    version: {
      id: snapshot._id.toString(),
      label: snapshot.label,
      kind: snapshot.kind,
      createdAt: snapshot.createdAt.toISOString(),
      createdBy: snapshot.createdBy,
    },
  });
});

export const restoreBoardVersion = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!editableRoles.includes(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot restore board versions.");
  }
  const objects = await restoreCrdtSnapshot(
    routeId(request, "boardId"),
    routeId(request, "versionId"),
    auth,
  );
  response.json({ objects });
});

export const requireBoardEditor = requireRole("owner", "editor");
