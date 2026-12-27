import mongoose from "mongoose";
import type { HydratedDocument } from "mongoose";
import { HttpError } from "../errors/HttpError.js";
import { WhiteboardModel, type WhiteboardFields } from "../models/Whiteboard.js";
import { UserModel } from "../models/User.js";
import { deleteCrdtBoardData, getCrdtObjects, initializeCrdtBoard, mutateCrdtBoard } from "./crdt/crdtDocumentService.js";
import { readDocumentObjects, removeDocumentObject, upsertDocumentObject } from "./crdt/boardObjectSchema.js";
import type { BoardAuth, BoardObject } from "../types/crdt.js";
import type {
  BoardPoint,
  CommentData,
  ShapeData,
  ShapeKind,
  StickyNoteData,
  WhiteboardContent,
  WhiteboardDto,
} from "../types/whiteboard.js";

const MAX_ELEMENTS_PER_TYPE = 2000;
const allowedShapeKinds: ShapeKind[] = ["rectangle", "ellipse", "line", "freehand", "text"];
const allowedNoteColors = ["#FFF1A8", "#D8F3DC", "#DCE7FF", "#FFE0E6"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string, maxLength: number): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", `${key} must be a string of at most ${maxLength} characters.`);
  }
  return value;
}

function readText(record: Record<string, unknown>, key: string, maxLength: number): string {
  const value = record[key];
  if (typeof value !== "string" || value.length > maxLength) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", `${key} must be a string of at most ${maxLength} characters.`);
  }
  return value;
}

function readShapeColor(record: Record<string, unknown>, key: string, allowNone: boolean): string {
  const value = readString(record, key, 32);
  if (!/^#[0-9a-f]{6}$/i.test(value) && !(allowNone && (value === "none" || value === "transparent"))) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", `${key} must be a supported color value.`);
  }
  return value;
}

function readNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 100000) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", `${key} must be a finite number within the supported canvas range.`);
  }
  return value;
}

function readPoint(value: unknown): BoardPoint {
  if (!isRecord(value)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Each drawing point must be an object.");
  }
  return { x: readNumber(value, "x"), y: readNumber(value, "y") };
}

function readStickyNote(value: unknown): StickyNoteData {
  if (!isRecord(value)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Each sticky note must be an object.");
  }
  const color = readString(value, "color", 32);
  if (!allowedNoteColors.includes(color)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Sticky note color is not supported.");
  }
  return {
    id: readString(value, "id", 100),
    text: readText(value, "text", 2000),
    x: readNumber(value, "x"),
    y: readNumber(value, "y"),
    color,
  };
}

function readShape(value: unknown): ShapeData {
  if (!isRecord(value)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Each shape must be an object.");
  }
  const shapeType = readString(value, "shapeType", 20);
  const shapeKind = allowedShapeKinds.find((kind) => kind === shapeType);
  if (!shapeKind) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Shape type is not supported.");
  }
  if (!Array.isArray(value.points) || value.points.length > 10000) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Shape points must be an array of at most 10000 points.");
  }
  const width = readNumber(value, "width");
  const height = readNumber(value, "height");
  if (width < 0 || height < 0) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Shape width and height cannot be negative.");
  }
  return {
    id: readString(value, "id", 100),
    shapeType: shapeKind,
    x: readNumber(value, "x"),
    y: readNumber(value, "y"),
    width,
    height,
    points: value.points.map(readPoint),
    stroke: readShapeColor(value, "stroke", false),
    fill: readShapeColor(value, "fill", true),
    text: readText(value, "text", 2000),
  };
}

function readComment(value: unknown): CommentData {
  if (!isRecord(value)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Each comment must be an object.");
  }
  return {
    id: readString(value, "id", 100),
    text: readText(value, "text", 2000),
    x: readNumber(value, "x"),
    y: readNumber(value, "y"),
  };
}

export function parseWhiteboardContent(value: unknown): WhiteboardContent {
  if (!isRecord(value)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_CONTENT", "Whiteboard content must be an object.");
  }
  const { stickyNotes, shapes, comments } = value;
  if (!Array.isArray(stickyNotes) || !Array.isArray(shapes) || !Array.isArray(comments)) {
    throw new HttpError(
      400,
      "INVALID_WHITEBOARD_CONTENT",
      "stickyNotes, shapes, and comments must all be arrays.",
    );
  }
  if (
    stickyNotes.length > MAX_ELEMENTS_PER_TYPE ||
    shapes.length > MAX_ELEMENTS_PER_TYPE ||
    comments.length > MAX_ELEMENTS_PER_TYPE
  ) {
    throw new HttpError(400, "TOO_MANY_ELEMENTS", `Each element list is limited to ${MAX_ELEMENTS_PER_TYPE} items.`);
  }
  return {
    stickyNotes: stickyNotes.map(readStickyNote),
    shapes: shapes.map(readShape),
    comments: comments.map(readComment),
  };
}

function ensureDatabaseConnected(): void {
  if (mongoose.connection.readyState !== 1) {
    throw new HttpError(503, "DATABASE_UNAVAILABLE", "MongoDB is not connected. Configure MONGODB_URI and restart the backend.");
  }
}

function objectFromContent(content: WhiteboardContent): BoardObject[] {
  const stickyNotes: BoardObject[] = content.stickyNotes.map((note) => ({
    id: note.id,
    type: "sticky",
    x: note.x,
    y: note.y,
    w: 180,
    h: 130,
    text: note.text,
    color: note.color,
  }));
  const shapes: BoardObject[] = content.shapes.map((shape) => ({
    id: shape.id,
    type:
      shape.shapeType === "rectangle" ? "rect" :
      shape.shapeType === "freehand" ? "drawing" :
      shape.shapeType === "line" ? "connector" :
      shape.shapeType,
    x: shape.x,
    y: shape.y,
    w: shape.width,
    h: shape.height,
    points: shape.points,
    stroke: shape.stroke,
    fill: shape.fill,
    text: shape.text,
  }));
  const comments: BoardObject[] = content.comments.map((comment) => ({
    id: comment.id,
    type: "comment",
    x: comment.x,
    y: comment.y,
    w: 200,
    h: 105,
    text: comment.text,
  }));
  return [...stickyNotes, ...shapes, ...comments];
}

function contentFromObjects(objects: BoardObject[]): WhiteboardContent {
  const stickyNotes: StickyNoteData[] = [];
  const shapes: ShapeData[] = [];
  const comments: CommentData[] = [];
  for (const object of objects) {
    if (object.type === "sticky") {
      stickyNotes.push({
        id: object.id,
        text: object.text,
        x: object.x,
        y: object.y,
        color: typeof object.color === "string" ? object.color : allowedNoteColors[0],
      });
    } else if (object.type === "comment") {
      comments.push({ id: object.id, text: object.text, x: object.x, y: object.y });
    } else {
      const shapeType: ShapeKind =
        object.type === "rect" || object.type === "frame" ? "rectangle" :
        object.type === "drawing" ? "freehand" :
        object.type === "connector" ? "line" :
        object.type === "ellipse" || object.type === "text" ? object.type :
        "rectangle";
      shapes.push({
        id: object.id,
        shapeType,
        x: object.x,
        y: object.y,
        width: object.w,
        height: object.h,
        points: Array.isArray(object.points) ? object.points as BoardPoint[] : [],
        stroke: typeof object.stroke === "string" ? object.stroke : "#7158c8",
        fill: typeof object.fill === "string" ? object.fill : "none",
        text: object.text,
      });
    }
  }
  return { stickyNotes, shapes, comments };
}

async function toDto(board: HydratedDocument<WhiteboardFields>): Promise<WhiteboardDto> {
  return {
    id: board._id.toString(),
    name: board.name,
    ...contentFromObjects(await getCrdtObjects(board._id.toString())),
  };
}

function validateId(id: string): void {
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_ID", "Whiteboard ID is invalid.");
  }
}

async function findBoard(id: string, userId: string) {
  ensureDatabaseConnected();
  validateId(id);
  const board = await WhiteboardModel.findById(id);
  if (!board) {
    throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");
  }
  const isOwner = board.ownerId?.toString() === userId;
  const member = board.collaborators.find((item) => item.userId.toString() === userId);
  if (!isOwner && !member) {
    throw new HttpError(403, "BOARD_ACCESS_DENIED", "You do not have access to this whiteboard.");
  }
  return board;
}

export async function listWhiteboards(userId: string): Promise<WhiteboardDto[]> {
  ensureDatabaseConnected();
  const boards = await WhiteboardModel.find({
    $or: [{ ownerId: userId }, { "collaborators.userId": userId }],
  }).sort({ updatedAt: -1 });
  return Promise.all(boards.map(toDto));
}

export async function createWhiteboard(name: string, userId: string): Promise<WhiteboardDto> {
  ensureDatabaseConnected();
  const board = await WhiteboardModel.create({ name, ownerId: userId });
  await initializeCrdtBoard(board._id.toString());
  return toDto(board);
}

export async function getWhiteboard(id: string, userId: string): Promise<WhiteboardDto> {
  return toDto(await findBoard(id, userId));
}

function requireEditorRole(board: HydratedDocument<WhiteboardFields>, userId: string): void {
  if (board.ownerId?.toString() === userId) return;
  const member = board.collaborators.find((item) => item.userId.toString() === userId);
  if (member?.role !== "editor") {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Editor access is required.");
  }
}

export async function getWhiteboardRole(id: string, userId: string): Promise<BoardAuth["role"]> {
  const board = await findBoard(id, userId);
  return board.ownerId?.toString() === userId
    ? "owner"
    : board.collaborators.find((member) => member.userId.toString() === userId)?.role ?? "viewer";
}

export async function renameWhiteboard(id: string, name: string, userId: string): Promise<WhiteboardDto> {
  const board = await findBoard(id, userId);
  requireEditorRole(board, userId);
  board.name = name;
  return toDto(await board.save());
}

export async function saveWhiteboardContent(
  id: string,
  content: WhiteboardContent,
  userId: string,
): Promise<WhiteboardDto> {
  const board = await findBoard(id, userId);
  requireEditorRole(board, userId);
  const replacement = objectFromContent(content);
  await mutateCrdtBoard(id, { boardId: id, role: board.ownerId?.toString() === userId ? "owner" : "editor", displayName: "Account user", userId }, (doc) => {
    for (const object of readDocumentObjects(doc)) removeDocumentObject(doc, object.id);
    for (const object of replacement) upsertDocumentObject(doc, object);
  });
  return toDto(board);
}

export async function addWhiteboardObjects(
  id: string,
  objects: BoardObject[],
  userId: string,
): Promise<void> {
  const board = await findBoard(id, userId);
  requireEditorRole(board, userId);
  await mutateCrdtBoard(
    id,
    {
      boardId: id,
      role: board.ownerId?.toString() === userId ? "owner" : "editor",
      displayName: "Account user",
      userId,
    },
    (doc) => {
      const current = readDocumentObjects(doc);
      if (current.length + objects.length > 2000) {
        throw new HttpError(413, "BOARD_OBJECT_LIMIT", "A board may contain at most 2000 objects.");
      }
      const ids = new Set(current.map((object) => object.id));
      if (objects.some((object) => ids.has(object.id)) || new Set(objects.map((object) => object.id)).size !== objects.length) {
        throw new HttpError(409, "DUPLICATE_OBJECT_ID", "One or more board object IDs already exist.");
      }
      for (const object of objects) upsertDocumentObject(doc, object);
    },
  );
}

export async function deleteWhiteboard(id: string, userId: string): Promise<void> {
  const board = await findBoard(id, userId);
  if (board.ownerId?.toString() !== userId) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Only the board owner may delete this whiteboard.");
  }
  await deleteCrdtBoardData(id);
  await board.deleteOne();
}

export async function setWhiteboardMember(
  id: string,
  ownerId: string,
  emailValue: string,
  role: "editor" | "commenter" | "viewer",
): Promise<void> {
  const board = await WhiteboardModel.findById(id);
  if (!board) throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");
  if (board.ownerId?.toString() !== ownerId) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Only the board owner may manage collaborators.");
  }
  const email = emailValue.trim().toLowerCase();
  const user = await UserModel.findOne({ email }).select("_id");
  if (!user) throw new HttpError(404, "USER_NOT_FOUND", "No account exists for that email address.");
  if (user._id.toString() === ownerId) {
    throw new HttpError(400, "INVALID_COLLABORATOR", "The board owner is already a member.");
  }
  const existing = board.collaborators.find((member) => member.userId.toString() === user._id.toString());
  if (existing) existing.role = role;
  else board.collaborators.push({ userId: user._id, role });
  await board.save();
}

export async function removeWhiteboardMember(
  id: string,
  ownerId: string,
  memberId: string,
): Promise<void> {
  const board = await WhiteboardModel.findById(id);
  if (!board) throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");
  if (board.ownerId?.toString() !== ownerId) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Only the board owner may manage collaborators.");
  }
  board.collaborators = board.collaborators.filter((member) => member.userId.toString() !== memberId);
  await board.save();
}
