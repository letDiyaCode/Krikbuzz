import { Router } from "express";
import { z } from "zod";
import { ApiError } from "../../errors/ApiError.js";
import { signup } from "./signup.js";

const signupBody = z.strictObject({
  name: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  // Preserve whitespace in the password and reject bcrypt truncation.
  password: z.string().min(8).refine(
    (value) => value.trim() !== "" && Buffer.byteLength(value) <= 72,
  ),
});

export const authRouter = Router();

authRouter.post("/signup", async (req, res) => {
  const input = signupBody.safeParse(req.body);
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    const message = field === "name" ? "Provide a name of 1–100 characters."
      : field === "email" ? "Provide a valid email address."
      : field === "password" ? "Use a nonblank password of at least 8 characters and at most 72 bytes."
      : "Provide only name, email and password.";
    throw new ApiError(400, "INVALID_SIGNUP", message);
  }

  const result = await signup(input.data);
  res.set("Cache-Control", "no-store").status(201).json(result);
});
