import { SignJWT } from "jose";
import { env } from "../../config/env.js";
import { ApiError } from "../../errors/ApiError.js";
import type { Role } from "../../generated/prisma/client.js";

export function signingKey() {
  const secret = env.jwtSecret;
  if (!secret || Buffer.byteLength(secret.trim()) < 32) {
    throw new ApiError(503, "AUTH_UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
  return new TextEncoder().encode(secret);
}

export function signToken(user: { id: string; role: Role }, key: Uint8Array) {
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}
