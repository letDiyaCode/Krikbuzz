import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";

export const app = express();
app.disable("x-powered-by");

app.use(cors({ origin: [env.frontendOrigin] }));
app.use(express.json({ limit: "100kb" }));

export const apiRouter = express.Router();
apiRouter.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api", apiRouter);

app.use(notFound);
app.use(errorHandler);
