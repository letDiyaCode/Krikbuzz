CREATE TABLE IF NOT EXISTS "InningsPick" (
  "fixtureId" TEXT NOT NULL,
  "team" TEXT NOT NULL,
  "innings" INTEGER NOT NULL CHECK ("innings" > 0),
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "baseline" INTEGER NOT NULL CHECK ("baseline" >= 0),
  "choice" INTEGER NOT NULL CHECK ("choice" BETWEEN 0 AND 2),
  "finalRuns" INTEGER CHECK ("finalRuns" >= "baseline"),
  "points" INTEGER CHECK ("points" IN (0,3,10)),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("fixtureId","team","innings","userId")
);
ALTER TABLE "InningsPick" ENABLE ROW LEVEL SECURITY;
