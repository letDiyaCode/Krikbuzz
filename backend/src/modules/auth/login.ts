import bcrypt from "bcrypt";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { signingKey, signToken } from "./token.js";

export async function login(input: { email: string; password: string }) {
  const key = signingKey();
  const account = await getPrisma().user.findUnique({
    where: { email: input.email },
    select: { id: true, name: true, email: true, role: true, passwordHash: true },
  });

  // Keep the bcrypt workload comparable even when the email is unknown.
  if (!account) await bcrypt.hash(input.password, 12);
  if (!account || !(await bcrypt.compare(input.password, account.passwordHash))) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const { id, name, email, role } = account;
  const user = { id, name, email, role };
  return { token: await signToken(user, key), user };
}
