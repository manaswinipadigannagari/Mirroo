import { Router } from "express";
import {
  deleteWhiteboardMember,
  getWhiteboardAccess,
  getWhiteboardById,
  getWhiteboards,
  patchWhiteboard,
  postWhiteboard,
  putWhiteboardContent,
  removeWhiteboard,
  putWhiteboardMember,
  postWhiteboardObjects,
} from "../controllers/whiteboardController.js";
import { requireAccount } from "../middleware/accountAuth.js";

export const whiteboardRoutes = Router();

whiteboardRoutes.use(requireAccount);
whiteboardRoutes.route("/").get(getWhiteboards).post(postWhiteboard);
whiteboardRoutes.get("/:id/access", getWhiteboardAccess);
whiteboardRoutes.put("/:id/members", putWhiteboardMember);
whiteboardRoutes.delete("/:id/members/:memberId", deleteWhiteboardMember);
whiteboardRoutes
  .route("/:id")
  .get(getWhiteboardById)
  .patch(patchWhiteboard)
  .delete(removeWhiteboard);
whiteboardRoutes.put("/:id/content", putWhiteboardContent);
whiteboardRoutes.post("/:id/objects", postWhiteboardObjects);
