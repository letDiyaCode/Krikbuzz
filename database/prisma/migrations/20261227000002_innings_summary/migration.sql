CREATE TABLE "InningsSummary" (
    "inningsId" TEXT NOT NULL,
    "availableAt" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "highlights" JSONB,
    "source" TEXT,
    CONSTRAINT "InningsSummary_pkey" PRIMARY KEY ("inningsId"),
    CONSTRAINT "InningsSummary_inningsId_fkey" FOREIGN KEY ("inningsId")
      REFERENCES "Innings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "InningsSummary_availableAt_idx" ON "InningsSummary"("availableAt");
