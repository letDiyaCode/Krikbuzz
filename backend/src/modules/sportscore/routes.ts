import { currentTarget } from "./innings.js";
import { predictionRoutes, predictionTarget } from "./predictions.js";
import { liveRoutes } from "./live.js";
import { Router } from "express";
import { createSportScore } from "./client.js";

const provider = createSportScore();
export const sportScoreRouter = Router();
sportScoreRouter.get("/", async (_req, res) => {
  res.json(await provider.discover());
});
sportScoreRouter.get("/:id", async (req, res) => {
  const data = await provider.scorecard(req.params.id);
  res.json({ ...data, prediction: predictionTarget(data), inningsTarget: currentTarget(data) });
});
sportScoreRouter.use(liveRoutes(provider));
sportScoreRouter.use(predictionRoutes(provider));
