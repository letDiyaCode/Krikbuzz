import type { RequestHandler } from "express";
import { getPrisma } from "../database/prisma.js";
import { ApiError } from "../errors/ApiError.js";
import type { Role } from "../generated/prisma/client.js";
import { verifyToken } from "../modules/auth/token.js";

export type AuthIdentity = Readonly<{ userId: string; role: Role }>;

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthIdentity;
  }
}

type UserLookup = (id: string) => Promise<{ id: string; role: Role } | null>;

export function createAuthenticate(findUser: UserLookup): RequestHandler {
  return async (req, res, next) => {
    const match = /^Bearer +([^\s,]+)$/i.exec(req.get("authorization") ?? "");
    const id = match ? await verifyToken(match[1]) : null;
    // Only the database can confirm the account still exists and its current role.
    const user = id ? await findUser(id) : null;
    if (!user) {
      res.set("WWW-Authenticate", "Bearer");
      throw new ApiError(401, "UNAUTHORIZED", "A valid bearer token is required.");
    }

    req.auth = { userId: user.id, role: user.role };
    next();
  };
}

export const authenticate = createAuthenticate((id) =>
  getPrisma().user.findUnique({ where: { id }, select: { id: true, role: true } }),
);
