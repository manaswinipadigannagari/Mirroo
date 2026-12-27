import { Router } from "express";
import {
  boardObjectAuth,
  deleteBoardObject,
  getBoardObjects,
  getBoardVersions,
  patchBoardObject,
  postBoardObject,
  postBoardVersion,
  requireBoardEditor,
  restoreBoardVersion,
} from "../controllers/boardObjectController.js";
import {
  deleteBoardComment,
  getBoardComments,
  getBoardNotifications,
  markAllBoardNotificationsRead,
  markBoardNotificationRead,
  patchBoardComment,
  postBoardComment,
} from "../controllers/commentController.js";
import { requireRole } from "../middleware/evaluationAuth.js";

export const boardRoutes = Router();

boardRoutes.get("/:boardId/objects", ...boardObjectAuth, getBoardObjects);
boardRoutes.post("/:boardId/objects", ...boardObjectAuth, postBoardObject);
boardRoutes.patch("/:boardId/objects/:objectId", ...boardObjectAuth, patchBoardObject);
boardRoutes.delete("/:boardId/objects/:objectId", ...boardObjectAuth, deleteBoardObject);
boardRoutes.get("/:boardId/versions", ...boardObjectAuth, getBoardVersions);
boardRoutes.post("/:boardId/versions", ...boardObjectAuth, requireBoardEditor, postBoardVersion);
boardRoutes.post(
  "/:boardId/versions/:versionId/restore",
  ...boardObjectAuth,
  requireBoardEditor,
  restoreBoardVersion,
);
boardRoutes.get("/:boardId/comments", ...boardObjectAuth, getBoardComments);
boardRoutes.post(
  "/:boardId/comments",
  ...boardObjectAuth,
  requireRole("owner", "editor", "commenter"),
  postBoardComment,
);
boardRoutes.patch(
  "/:boardId/comments/:commentId",
  ...boardObjectAuth,
  requireRole("owner", "editor", "commenter"),
  patchBoardComment,
);
boardRoutes.delete(
  "/:boardId/comments/:commentId",
  ...boardObjectAuth,
  requireRole("owner", "editor", "commenter"),
  deleteBoardComment,
);
boardRoutes.get("/:boardId/notifications", ...boardObjectAuth, getBoardNotifications);
boardRoutes.post(
  "/:boardId/notifications/read-all",
  ...boardObjectAuth,
  markAllBoardNotificationsRead,
);
boardRoutes.post(
  "/:boardId/notifications/:notificationId/read",
  ...boardObjectAuth,
  markBoardNotificationRead,
);
