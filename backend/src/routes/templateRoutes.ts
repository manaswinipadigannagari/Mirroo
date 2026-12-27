import { Router } from "express";
import { getTemplates, postTemplate } from "../controllers/templateController.js";
import { requireAccount } from "../middleware/accountAuth.js";

export const templateRoutes = Router();
templateRoutes.use(requireAccount);
templateRoutes.route("/").get(getTemplates).post(postTemplate);
