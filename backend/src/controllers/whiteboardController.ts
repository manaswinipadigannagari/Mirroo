import type { Request } from "express";
import { HttpError } from "../errors/HttpError.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { parseWhiteboardContent } from "../services/whiteboardService.js";
import {
  createWhiteboard,
  deleteWhiteboard,
  getWhiteboard,
  listWhiteboards,
  renameWhiteboard,
  getWhiteboardRole,
  setWhiteboardMember,
  removeWhiteboardMember,
  saveWhiteboardContent,
  addWhiteboardObjects,
} from "../services/whiteboardService.js";
import { parseBoardObject } from "../services/crdt/boardObjectSchema.js";
import {
  emitWhiteboardDeleted,
  emitWhiteboardUpdated,
  type MirroSocketServer,
} from "../services/socket/socketService.js";

function readName(body: unknown): string {
  if (typeof body !== "object" || body === null || !("name" in body)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_NAME", "A whiteboard name is required.");
  }
  const { name } = body;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
    throw new HttpError(400, "INVALID_WHITEBOARD_NAME", "Name must contain 1 to 80 characters.");
  }
  return name.trim();
}

function readId(value: string | string[] | undefined): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_WHITEBOARD_ID", "Whiteboard ID is invalid.");
  }
  return value;
}

function broadcast(request: Request, board: Awaited<ReturnType<typeof getWhiteboard>>): void {
  const io = request.app.get("io") as MirroSocketServer | undefined;
  emitWhiteboardUpdated(io, board);
}

export const getWhiteboards = asyncHandler(async (_request, response) => {
  const userId = _request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to list whiteboards.");
  response.json({ data: await listWhiteboards(userId) });
});

export const postWhiteboard = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to create a whiteboard.");
  const board = await createWhiteboard(readName(request.body), userId);
  response.status(201).json({ data: board });
});

export const getWhiteboardById = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to read this whiteboard.");
  response.json({ data: await getWhiteboard(readId(request.params.id), userId) });
});

export const patchWhiteboard = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to rename this whiteboard.");
  const board = await renameWhiteboard(readId(request.params.id), readName(request.body), userId);
  broadcast(request, board);
  response.json({ data: board });
});

export const putWhiteboardContent = asyncHandler(async (request, response) => {
  const content = parseWhiteboardContent(request.body);
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to edit this whiteboard.");
  const board = await saveWhiteboardContent(readId(request.params.id), content, userId);
  broadcast(request, board);
  response.json({ data: board });
});

export const postWhiteboardObjects = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to edit this whiteboard.");
  if (!Array.isArray(request.body?.objects) || request.body.objects.length < 1 || request.body.objects.length > 300) {
    throw new HttpError(400, "INVALID_WHITEBOARD_OBJECTS", "Add between 1 and 300 valid board objects.");
  }
  const objects = request.body.objects.map((object: unknown) => parseBoardObject(object));
  const id = readId(request.params.id);
  await addWhiteboardObjects(id, objects, userId);
  response.status(201).json({ added: objects.length });
});

export const removeWhiteboard = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to delete this whiteboard.");
  const id = readId(request.params.id);
  await deleteWhiteboard(id, userId);
  const io = request.app.get("io") as MirroSocketServer | undefined;
  emitWhiteboardDeleted(io, id);
  response.json({ data: { id } });
});

export const getWhiteboardAccess = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to access this whiteboard.");
  response.json({ role: await getWhiteboardRole(readId(request.params.id), userId) });
});

export const putWhiteboardMember = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to manage collaborators.");
  const email: unknown = request.body?.email;
  const roleValue: unknown = request.body?.role;
  const role = roleValue === "editor" || roleValue === "commenter" || roleValue === "viewer"
    ? roleValue
    : undefined;
  if (
    typeof email !== "string" ||
    !role
  ) {
    throw new HttpError(400, "INVALID_COLLABORATOR", "A collaborator email and valid role are required.");
  }
  await setWhiteboardMember(readId(request.params.id), userId, email, role);
  response.json({ message: "Collaborator updated." });
});

export const deleteWhiteboardMember = asyncHandler(async (request, response) => {
  const userId = request.accountUser?.id;
  if (!userId) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to manage collaborators.");
  const memberId = readId(request.params.memberId);
  await removeWhiteboardMember(readId(request.params.id), userId, memberId);
  response.json({ memberId });
});
