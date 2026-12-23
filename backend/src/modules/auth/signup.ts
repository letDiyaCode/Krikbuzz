import bcrypt from "bcrypt";
import { SignJWT } from "jose";
import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";

function duplicateEmail() {
  return new ApiError(409, "EMAIL_IN_USE", "Email is already registered.");
}

export async function signup(input: { name: string; email: string; password: string }) {
  const secret = env.jwtSecret;
  if (!secret || Buffer.byteLength(secret.trim()) < 32) {
    throw new ApiError(503, "AUTH_UNAVAILABLE", "Registration is temporarily unavailable.");
  }

  const db = getPrisma();
  const { name, email, password } = input;
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw duplicateEmail();

  const passwordHash = await bcrypt.hash(password, 12);
  try {
    return await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name, email, passwordHash, role: "FAN" },
        select: { id: true, name: true, email: true, role: true },
      });

      // A signing failure must not leave a registered user without a response.
      const token = await new SignJWT({ role: user.role })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(user.id)
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(new TextEncoder().encode(secret));

      return { token, user };
    });
  } catch (error) {
    // Concurrent requests can pass the initial lookup before either inserts.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw duplicateEmail();
    }
    throw error;
  }
}
