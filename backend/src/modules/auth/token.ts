import { errors, jwtVerify, SignJWT } from "jose";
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

export async function verifyToken(token: string): Promise<string | null> {
  const key = signingKey();
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      requiredClaims: ["sub", "role", "iat", "exp"],
      maxTokenAge: "1h",
    });
    if (
      typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.includes("\0") ||
      (payload.role !== "FAN" && payload.role !== "ADMIN") ||
      typeof payload.iat !== "number" || typeof payload.exp !== "number" ||
      payload.exp <= payload.iat || payload.exp - payload.iat > 3600
    ) return null;

    return payload.sub;
  } catch (error) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}
