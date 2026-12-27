import type { Request } from "express";
import { HttpError } from "../errors/HttpError.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { BoardTemplateModel } from "../models/BoardTemplate.js";
import { parseBoardObject } from "../services/crdt/boardObjectSchema.js";
import type { BoardObject } from "../types/crdt.js";

function readObjects(value: unknown): BoardObject[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 300) {
    throw new HttpError(400, "INVALID_TEMPLATE_OBJECTS", "A template must contain between 1 and 300 board objects.");
  }
  const parsed = value.map((item) => parseBoardObject(item));
  if (new Set(parsed.map((object) => object.id)).size !== parsed.length) {
    throw new HttpError(400, "INVALID_TEMPLATE_OBJECTS", "Template object IDs must be unique.");
  }
  return parsed;
}

function userId(request: Request): string {
  const id = request.accountUser?.id;
  if (!id) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to manage saved templates.");
  return id;
}

export const getTemplates = asyncHandler(async (request, response) => {
  const templates = await BoardTemplateModel.find({ ownerUserId: userId(request) })
    .sort({ updatedAt: -1 })
    .limit(100)
    .lean();
  response.json({
    templates: templates.map((template) => ({
      id: String(template._id),
      name: template.name,
      category: template.category,
      objects: template.objects,
      updatedAt: template.updatedAt.toISOString(),
    })),
  });
});

export const postTemplate = asyncHandler(async (request, response) => {
  const name = request.body?.name;
  const category = request.body?.category;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
    throw new HttpError(400, "INVALID_TEMPLATE_NAME", "Template name must contain 1 to 80 characters.");
  }
  if (typeof category !== "string" || !category.trim() || category.trim().length > 40) {
    throw new HttpError(400, "INVALID_TEMPLATE_CATEGORY", "Choose a template category.");
  }
  const template = await BoardTemplateModel.create({
    ownerUserId: userId(request),
    name: name.trim(),
    category: category.trim(),
    objects: readObjects(request.body?.objects),
  });
  response.status(201).json({
    template: {
      id: String(template._id),
      name: template.name,
      category: template.category,
      objects: template.objects,
      updatedAt: template.updatedAt.toISOString(),
    },
  });
});
