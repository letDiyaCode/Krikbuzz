import { Router } from "express";
import { z } from "zod";
import { persistDelivery } from "../../engine/persistence.js";
import { toBallEvent } from "../../engine/ballEvents.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";

export const matchRouter = Router();

matchRouter.post("/:id/simulate", authenticate, requireRole("ADMIN"), async (req, res) => {
  if (typeof req.params.id !== "string" || !z.strictObject({}).optional().safeParse(req.body).success) {
    throw new ApiError(400, "INVALID_SIMULATION", "Simulation takes no input fields.");
  }

  try {
    res.json(toBallEvent(await persistDelivery(req.params.id)));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
    }
    throw error;
  }
});
