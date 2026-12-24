import { Router } from "express";
import { z } from "zod";
import { persistDelivery } from "../../engine/persistence.js";
import { toBallEvent } from "../../engine/ballEvents.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { getLeaderboard } from "../leaderboard/rankings.js";
import { submitPrediction } from "../predictions/submission.js";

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

matchRouter.post("/:id/predictions", authenticate, requireRole("FAN"), async (req, res) => {
  if (typeof req.params.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(req.params.id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const prediction = await submitPrediction(req.params.id, req.auth!.userId, req.body);
  res.status(201).json({ prediction });
});

matchRouter.get("/:id/leaderboard", async (req, res) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.params.id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const leaderboard = await getLeaderboard(req.params.id);
  res.set("Cache-Control", "no-store").json({ leaderboard });
});
