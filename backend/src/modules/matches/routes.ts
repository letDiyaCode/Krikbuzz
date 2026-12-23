import { Router } from "express";
import { z } from "zod";
import { persistDelivery } from "../../engine/persistence.js";
import { runRate } from "../../engine/scoring.js";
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
    const { ball, scored, next, completedInnings } = await persistDelivery(req.params.id);
    // The final ball belongs to the innings that just closed.
    const innings = completedInnings ?? next.innings;
    res.json({
      type: "ball",
      matchId: ball.matchId,
      cycleId: `c${innings.cycle}`,
      seq: ball.seq,
      innings: innings.number,
      over: ball.over,
      delivery: scored.delivery,
      scoreAfter: { ...scored.score, runRate: runRate(scored.score) },
      commentary: null,
      createdAt: ball.createdAt,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
    }
    throw error;
  }
});
