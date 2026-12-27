import { Types } from "mongoose";
import type { Request } from "express";
import { HttpError } from "../errors/HttpError.js";
import { ThreadedCommentModel } from "../models/Comment.js";
import { NotificationModel } from "../models/Notification.js";
import { UserModel } from "../models/User.js";
import { WhiteboardModel } from "../models/Whiteboard.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { getCrdtObjects } from "../services/crdt/crdtDocumentService.js";
import { extractMentionIds, makeNotificationPreview } from "../services/comments/commentContent.js";
import { accountSocketRoom, type MirroSocketServer } from "../services/socket/socketService.js";
import type { BoardAuth } from "../types/crdt.js";
import type { BoardMemberDto, CommentDto, NotificationDto } from "../types/comments.js";

const commentableRoles = new Set(["owner", "editor", "commenter"]);
const moderatorRoles = new Set(["owner", "editor"]);

function routeId(request: Request, key: string): string {
  const value = request.params[key];
  if (typeof value !== "string" || !value.trim()) {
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

function readBody(value: unknown, allowedFields: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_COMMENT", "Request body must be an object.");
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((field) => !allowedFields.includes(field))) {
    throw new HttpError(400, "INVALID_COMMENT", "Request body contains unsupported fields.");
  }
  return body;
}

function dto(comment: {
  _id: unknown;
  boardId: unknown;
  authorUserId?: { toString(): string };
  authorName: string;
  parentId?: { toString(): string };
  objectId?: string;
  text: string;
  mentions: Array<{ toString(): string }>;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
}): CommentDto {
  return {
    id: String(comment._id),
    boardId: String(comment.boardId),
    authorId: comment.authorUserId?.toString() ?? null,
    authorName: comment.authorName,
    parentId: comment.parentId?.toString() ?? null,
    objectId: comment.objectId ?? null,
    text: comment.text,
    mentions: comment.mentions.map((id) => id.toString()),
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
    deletedAt: comment.deletedAt?.toISOString() ?? null,
  };
}

function notificationDto(notification: {
  _id: unknown;
  boardId: unknown;
  commentId: unknown;
  actorName: string;
  type: "mention" | "reply";
  preview: string;
  readAt?: Date;
  createdAt: Date;
}): NotificationDto {
  return {
    id: String(notification._id),
    boardId: String(notification.boardId),
    commentId: String(notification.commentId),
    actorName: notification.actorName,
    type: notification.type,
    preview: notification.preview,
    readAt: notification.readAt?.toISOString() ?? null,
    createdAt: notification.createdAt.toISOString(),
  };
}

function getIo(request: Request): MirroSocketServer | undefined {
  return request.app.get("io") as MirroSocketServer | undefined;
}

async function getBoardMembers(boardId: string): Promise<BoardMemberDto[]> {
  if (!Types.ObjectId.isValid(boardId)) {
    throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");
  }
  const board = await WhiteboardModel.findById(boardId).select("ownerId collaborators");
  if (!board) throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");

  const roles = new Map<string, BoardMemberDto["role"]>();
  if (board.ownerId) roles.set(board.ownerId.toString(), "owner");
  for (const collaborator of board.collaborators) {
    roles.set(collaborator.userId.toString(), collaborator.role);
  }
  if (!roles.size) return [];
  const users = await UserModel.find({ _id: { $in: Array.from(roles.keys()) } }).select("_id name");
  return users.map((user) => ({
    id: user._id.toString(),
    name: user.name,
    role: roles.get(user._id.toString()) ?? "viewer",
  }));
}

function readCommentText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) {
    throw new HttpError(400, "INVALID_COMMENT", "Comment text must contain 1 to 2000 characters.");
  }
  return value.trim();
}

async function validateMentions(
  boardId: string,
  text: string,
): Promise<Types.ObjectId[]> {
  const ids = extractMentionIds(text);
  if (!ids.length) return [];
  const members = await getBoardMembers(boardId);
  const allowed = new Set(members.map((member) => member.id.toLowerCase()));
  if (ids.some((id) => !allowed.has(id))) {
    throw new HttpError(400, "INVALID_MENTION", "Mentions must refer to members of this board.");
  }
  return ids.map((id) => new Types.ObjectId(id));
}

async function notifyRecipients(
  request: Request,
  boardId: string,
  comment: {
    _id: Types.ObjectId;
    authorUserId?: Types.ObjectId;
    authorName: string;
    text: string;
  },
  mentions: Types.ObjectId[],
  replyTo?: { authorUserId?: Types.ObjectId },
): Promise<void> {
  const auth = requestAuth(request);
  const recipients = new Map<string, "mention" | "reply">();
  for (const id of mentions) recipients.set(id.toString(), "mention");
  if (replyTo?.authorUserId && !recipients.has(replyTo.authorUserId.toString())) {
    recipients.set(replyTo.authorUserId.toString(), "reply");
  }
  if (auth.userId) recipients.delete(auth.userId);
  if (!recipients.size) return;

  const boardObjectId = new Types.ObjectId(boardId);
  const actorId = auth.userId && Types.ObjectId.isValid(auth.userId)
    ? new Types.ObjectId(auth.userId)
    : undefined;
  const createdNotifications = [];
  for (const [recipientUserId, type] of recipients) {
    try {
      createdNotifications.push(await NotificationModel.create({
        boardId: boardObjectId,
        recipientUserId: new Types.ObjectId(recipientUserId),
        ...(actorId ? { actorUserId: actorId } : {}),
        actorName: auth.displayName,
        commentId: comment._id,
        type,
        preview: makeNotificationPreview(comment.text),
      }));
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === 11000
      ) continue;
      throw error;
    }
  }
  const io = getIo(request);
  for (const notification of createdNotifications) {
    const item = notificationDto(notification);
    io?.to(accountSocketRoom(notification.recipientUserId.toString())).emit("notification:new", item);
  }
}

function canManageComment(auth: BoardAuth, comment: {
  authorUserId?: { toString(): string };
  authorTokenHash?: string;
}): boolean {
  return moderatorRoles.has(auth.role) ||
    (auth.userId !== undefined && comment.authorUserId?.toString() === auth.userId) ||
    (auth.tokenHash !== undefined && comment.authorTokenHash === auth.tokenHash);
}

export const getBoardComments = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const boardId = routeId(request, "boardId");
  const comments = await ThreadedCommentModel.find({ boardId })
    .sort({ createdAt: 1, _id: 1 })
    .limit(1000);
  response.json({
    comments: comments.map((comment) => ({
      ...dto(comment),
      canManage: canManageComment(auth, comment),
    })),
    members: await getBoardMembers(boardId),
    currentUserId: auth.userId ?? null,
  });
});

export const postBoardComment = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!commentableRoles.has(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot add comments.");
  }
  const boardId = routeId(request, "boardId");
  const body = readBody(request.body, ["text", "parentId", "objectId"]);
  const text = readCommentText(body.text);
  const parentIdValue = body.parentId;
  const objectIdValue = body.objectId;

  let parent: Awaited<ReturnType<typeof ThreadedCommentModel.findOne>> = null;
  if (parentIdValue !== undefined && parentIdValue !== null) {
    if (typeof parentIdValue !== "string" || !Types.ObjectId.isValid(parentIdValue)) {
      throw new HttpError(400, "INVALID_COMMENT_PARENT", "The parent comment ID is invalid.");
    }
    parent = await ThreadedCommentModel.findOne({
      _id: parentIdValue,
      boardId,
      deletedAt: { $exists: false },
    });
    if (!parent) throw new HttpError(404, "COMMENT_NOT_FOUND", "The parent comment was not found.");
  }

  let objectId: string | undefined;
  if (objectIdValue !== undefined && objectIdValue !== null && objectIdValue !== "") {
    if (typeof objectIdValue !== "string" || objectIdValue.length > 100) {
      throw new HttpError(400, "INVALID_COMMENT_OBJECT", "The attached object ID is invalid.");
    }
    const objects = await getCrdtObjects(boardId);
    if (!objects.some((object) => object.id === objectIdValue)) {
      throw new HttpError(404, "BOARD_OBJECT_NOT_FOUND", "The attached board object was not found.");
    }
    objectId = objectIdValue;
  }

  const mentions = await validateMentions(boardId, text);
  const comment = await ThreadedCommentModel.create({
    boardId,
    ...(auth.userId ? { authorUserId: auth.userId } : {}),
    ...(auth.tokenHash ? { authorTokenHash: auth.tokenHash } : {}),
    authorName: auth.displayName,
    ...(parent ? { parentId: parent._id } : {}),
    ...(objectId ? { objectId } : {}),
    text,
    mentions,
  });
  const result = dto(comment);
  getIo(request)?.to(boardId).emit("comment:created", result);
  await notifyRecipients(request, boardId, comment, mentions, parent ?? undefined);
  response.status(201).json({ comment: { ...result, canManage: true } });
});

export const patchBoardComment = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!commentableRoles.has(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot edit comments.");
  }
  const boardId = routeId(request, "boardId");
  const commentId = routeId(request, "commentId");
  if (!Types.ObjectId.isValid(commentId)) {
    throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment was not found.");
  }
  const comment = await ThreadedCommentModel.findOne({
    _id: commentId,
    boardId,
    deletedAt: { $exists: false },
  });
  if (!comment) throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment was not found.");
  if (!canManageComment(auth, comment)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "You can only edit your own comments.");
  }
  const body = readBody(request.body, ["text"]);
  const text = readCommentText(body.text);
  const mentions = await validateMentions(boardId, text);
  const oldMentionIds = new Set(comment.mentions.map((id) => id.toString()));
  comment.text = text;
  comment.mentions = mentions;
  await comment.save();

  const newlyMentioned = mentions.filter((id) => !oldMentionIds.has(id.toString()));
  const result = dto(comment);
  getIo(request)?.to(boardId).emit("comment:updated", result);
  await notifyRecipients(request, boardId, comment, newlyMentioned);
  response.json({ comment: { ...result, canManage: true } });
});

export const deleteBoardComment = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  if (!commentableRoles.has(auth.role)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Your role cannot delete comments.");
  }
  const boardId = routeId(request, "boardId");
  const commentId = routeId(request, "commentId");
  if (!Types.ObjectId.isValid(commentId)) {
    throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment was not found.");
  }
  const comment = await ThreadedCommentModel.findOne({
    _id: commentId,
    boardId,
    deletedAt: { $exists: false },
  });
  if (!comment) throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment was not found.");
  if (!canManageComment(auth, comment)) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "You can only delete your own comments.");
  }
  comment.text = "This comment was deleted.";
  comment.mentions = [];
  comment.deletedAt = new Date();
  await comment.save();
  const result = dto(comment);
  getIo(request)?.to(boardId).emit("comment:updated", result);
  response.json({ comment: { ...result, canManage: true } });
});

export const getBoardNotifications = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const boardId = routeId(request, "boardId");
  if (!auth.userId) {
    response.json({ notifications: [], unreadCount: 0 });
    return;
  }
  const query = { boardId, recipientUserId: auth.userId };
  const [notifications, unreadCount] = await Promise.all([
    NotificationModel.find(query).sort({ createdAt: -1 }).limit(50),
    NotificationModel.countDocuments({ ...query, readAt: { $exists: false } }),
  ]);
  response.json({ notifications: notifications.map(notificationDto), unreadCount });
});

export const markBoardNotificationRead = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const boardId = routeId(request, "boardId");
  const notificationId = routeId(request, "notificationId");
  if (!auth.userId) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "An account is required to manage notifications.");
  }
  if (!Types.ObjectId.isValid(notificationId)) {
    throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification was not found.");
  }
  const notification = await NotificationModel.findOneAndUpdate(
    { _id: notificationId, boardId, recipientUserId: auth.userId, readAt: { $exists: false } },
    { $set: { readAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!notification) {
    const existing = await NotificationModel.exists({
      _id: notificationId,
      boardId,
      recipientUserId: auth.userId,
    });
    if (!existing) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification was not found.");
  }
  const readAt = notification?.readAt ?? new Date();
  getIo(request)?.to(accountSocketRoom(auth.userId)).emit("notification:read", {
    id: notificationId,
    boardId,
    readAt: readAt.toISOString(),
  });
  response.json({ id: notificationId, readAt: readAt.toISOString() });
});

export const markAllBoardNotificationsRead = asyncHandler(async (request, response) => {
  const auth = requestAuth(request);
  const boardId = routeId(request, "boardId");
  if (!auth.userId) {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "An account is required to manage notifications.");
  }
  const readAt = new Date();
  await NotificationModel.updateMany(
    { boardId, recipientUserId: auth.userId, readAt: { $exists: false } },
    { $set: { readAt } },
  );
  getIo(request)?.to(accountSocketRoom(auth.userId)).emit("notification:read", {
    boardId,
    readAt: readAt.toISOString(),
    all: true,
  });
  response.json({ readAt: readAt.toISOString() });
});
