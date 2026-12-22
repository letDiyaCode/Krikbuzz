import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "prisma/config";

if (existsSync(".env")) loadEnvFile(".env");

export default defineConfig({
  schema: "../database/prisma/schema.prisma",
  datasource: { url: process.env.DATABASE_URL },
});
