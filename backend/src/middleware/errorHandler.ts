import type { ErrorRequestHandler } from "express";
import mongoose from "mongoose";
import { HttpError } from "../errors/HttpError.js";
import { safeErrorSummary } from "../utils/safeError.js";

export const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    response.status(400).json({
      error: { code: "INVALID_JSON", message: "Request body must contain valid JSON." },
    });
    return;
  }

  if (error instanceof HttpError) {
    response.status(error.statusCode).json({
      error: { code: error.code, message: error.message },
    });
    return;
  }

  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
    response.status(400).json({
      error: { code: "VALIDATION_ERROR", message: error.message },
    });
    return;
  }

  if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
    response.status(409).json({
      error: { code: "DUPLICATE_RESOURCE", message: "A resource with that value already exists." },
    });
    return;
  }

  console.error("Unhandled request error:", safeErrorSummary(error));
  response.status(500).json({
    error: { code: "INTERNAL_SERVER_ERROR", message: "Internal server error." },
  });
};
