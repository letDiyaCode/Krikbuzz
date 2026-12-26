CREATE TABLE "SportScorePrediction" (
  "fixtureId" TEXT NOT NULL,
  "innings" INTEGER NOT NULL CHECK ("innings" > 0),
  "over" INTEGER NOT NULL CHECK ("over" > 0),
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "team" TEXT NOT NULL,
  "bucket" TEXT NOT NULL CHECK ("bucket" IN ('0-5', '6-10', '11+')),
  "points" INTEGER CHECK ("points" IN (0, 3, 10)),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("fixtureId", "innings", "over", "userId")
);
CREATE INDEX "SportScorePrediction_fixtureId_points_idx" ON "SportScorePrediction" ("fixtureId", "points");
-- Only the backend database owner handles fan picks.
ALTER TABLE "SportScorePrediction" ENABLE ROW LEVEL SECURITY;
