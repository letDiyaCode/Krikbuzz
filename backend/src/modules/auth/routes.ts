import { Router } from "express";
import { z } from "zod";
import { ApiError } from "../../errors/ApiError.js";
import { login } from "./login.js";
import { signup } from "./signup.js";

const loginBody = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  // Preserve whitespace in the password and reject bcrypt truncation.
  password: z.string().min(8).refine(
    (value) => value.trim() !== "" && Buffer.byteLength(value) <= 72,
  ),
});

const signupBody = loginBody.extend({
  name: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/),
  role: z.enum(["FAN", "ADMIN"]).default("FAN"),
  invitationCode: z.string().trim().max(256).optional(),
});

export const authRouter = Router();

authRouter.post("/signup", async (req, res) => {
  const input = signupBody.safeParse(req.body);
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    const message = field === "name" ? "Provide a name of 1–100 characters."
      : field === "email" ? "Provide a valid email address."
      : field === "password" ? "Use a nonblank password of at least 8 characters and at most 72 bytes."
      : field === "role" ? "Choose Fan or Admin."
      : "Provide only name, email, password, role and invitation code.";
    throw new ApiError(400, "INVALID_SIGNUP", message);
  }

  const result = await signup(input.data);
  res.set("Cache-Control", "no-store").status(201).json(result);
});

authRouter.post("/login", async (req, res) => {
  const input = loginBody.safeParse(req.body);
  if (!input.success) {
    throw new ApiError(400, "INVALID_LOGIN", "Provide only a valid email and password.");
  }

  const result = await login(input.data);
  res.set("Cache-Control", "no-store").status(200).json(result);
});
