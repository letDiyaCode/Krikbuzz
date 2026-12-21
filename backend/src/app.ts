import cors from "cors";
import express from "express";
import { env } from "./config/env.js";

export const app = express();
app.disable("x-powered-by");

app.use(cors({ origin: [env.frontendOrigin] }));
app.use(express.json({ limit: "100kb" }));

export const apiRouter = express.Router();
app.use("/api", apiRouter);
