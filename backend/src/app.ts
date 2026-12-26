import { sportScoreRouter } from "./modules/sportscore/routes.js";
import { notificationRouter } from "./modules/notifications/routes.js";
import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { authRouter } from "./modules/auth/routes.js";
import { matchRouter } from "./modules/matches/routes.js";
import { chatRouter } from "./modules/chat/routes.js";

export const app = express();
app.disable("x-powered-by");

app.use(cors({ origin: [env.frontendOrigin] }));
app.use(express.json({ limit: "100kb" }));

export const apiRouter = express.Router();
apiRouter.use("/sportscore", sportScoreRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/matches", matchRouter);
apiRouter.use("/matches", chatRouter);
apiRouter.use("/matches", notificationRouter);
apiRouter.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api", apiRouter);

app.use(notFound);
app.use(errorHandler);
