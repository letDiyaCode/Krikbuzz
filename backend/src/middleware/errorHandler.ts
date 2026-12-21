import type { ErrorRequestHandler, RequestHandler } from "express";
import { ApiError } from "../errors/ApiError.js";

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new ApiError(404, "NOT_FOUND", "Route not found."));
};

function publicError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  // Express parser errors can include the raw request body.
  if (error instanceof Error && "type" in error) {
    switch (error.type) {
      case "entity.parse.failed":
        return new ApiError(400, "INVALID_JSON", "Invalid JSON body.");
      case "entity.too.large":
        return new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
      case "charset.unsupported":
      case "encoding.unsupported":
        return new ApiError(415, "UNSUPPORTED_ENCODING", "Unsupported request encoding.");
      case "request.aborted":
      case "request.size.invalid":
        return new ApiError(400, "BAD_REQUEST", "Invalid request body.");
    }
  }

  if (error instanceof URIError && "status" in error && error.status === 400) {
    return new ApiError(400, "BAD_REQUEST", "Invalid URL encoding.");
  }

  console.error("Unexpected request failure", error instanceof Error ? error.name : typeof error);
  return new ApiError(500, "INTERNAL_SERVER_ERROR", "Internal server error.");
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const { status, code, message } = publicError(error);
  res.status(status).json({ error: { code, message } });
};
