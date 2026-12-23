import type { RequestHandler } from "express";
import { ApiError } from "../errors/ApiError.js";
import type { Role } from "../generated/prisma/client.js";

// Run after authenticate so role changes take effect on the next request.
export function requireRole(...allowed: [Role, ...Role[]]): RequestHandler {
  return (req, res, next) => {
    if (!req.auth) {
      res.set("WWW-Authenticate", "Bearer");
      throw new ApiError(401, "UNAUTHORIZED", "A valid bearer token is required.");
    }

    const { role } = req.auth;
    const inheritsFanAccess = role === "ADMIN" && allowed.includes("FAN");
    if (!allowed.includes(role) && !inheritsFanAccess) {
      throw new ApiError(403, "FORBIDDEN", "Insufficient permissions.");
    }

    next();
  };
}
