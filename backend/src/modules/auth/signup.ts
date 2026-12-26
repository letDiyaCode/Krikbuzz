import bcrypt from "bcrypt";
import { timingSafeEqual } from "node:crypto";
import { signingKey, signToken } from "./token.js";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";

function duplicateEmail() {
  return new ApiError(409, "EMAIL_IN_USE", "Email is already registered.");
}

export async function signup(input: {
  name: string;
  email: string;
  password: string;
  role: "FAN" | "ADMIN";
  invitationCode?: string;
}) {
  const key = signingKey();
  const db = getPrisma();
  const { name, email, password, role, invitationCode } = input;

  if (role === "ADMIN") {
    const configured = env.adminSignupInviteCode;
    const supplied = invitationCode?.trim();
    const valid = configured && supplied &&
      configured.length === supplied.length &&
      timingSafeEqual(Buffer.from(configured), Buffer.from(supplied));
    if (!valid) {
      throw new ApiError(403, "INVALID_INVITATION", "A valid administrator invitation code is required.");
    }
  }

  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw duplicateEmail();

  const passwordHash = await bcrypt.hash(password, 12);
  try {
    return await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { name, email, passwordHash, role },
        select: { id: true, name: true, email: true, role: true },
      });

      // A signing failure must not leave a registered user without a response.
      const token = await signToken(user, key);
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
