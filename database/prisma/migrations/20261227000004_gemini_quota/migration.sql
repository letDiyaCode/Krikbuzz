CREATE TABLE "GeminiQuotaRequest" (
    "id" BIGSERIAL PRIMARY KEY,
    "quotaDay" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "GeminiQuotaRequest_feature_check"
    CHECK ("feature" IN (
        'commentary',
        'chat',
        'askAi',
        'highlights'
    ))
);

CREATE INDEX "GeminiQuotaRequest_day_feature_idx"
ON "GeminiQuotaRequest" ("quotaDay", "feature");

CREATE INDEX "GeminiQuotaRequest_createdAt_idx"
ON "GeminiQuotaRequest" ("createdAt");