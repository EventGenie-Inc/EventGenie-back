-- ─────────────────────────────────────────
--  TICKET 18, ROUND 5: public analytics (additive only)
--
--  One new table and its three enums: per event or vendor, per South
--  African day, how many appearances, views and clicks, by where they came
--  from. Counts only: there is no column for anything about a visitor.
--  subjectId has no foreign key (an Event's or a VendorSpace's id, by
--  subjectType). Nothing existing changes and nothing is backfilled.
-- ─────────────────────────────────────────

CREATE TYPE "AnalyticsSubjectType" AS ENUM ('EVENT', 'VENDOR');
CREATE TYPE "AnalyticsMetric" AS ENUM ('APPEARANCE', 'VIEW', 'CLICK_WEBSITE', 'CLICK_REGISTER', 'CLICK_TICKETS');
CREATE TYPE "AnalyticsSource" AS ENUM ('WEBSITE', 'VENDOR_PAGE', 'EVENT_PAGE', 'SHARE_LINK', 'APP_DISCOVERY');

CREATE TABLE "AnalyticsDailyCount" (
    "subjectType" "AnalyticsSubjectType" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "metric" "AnalyticsMetric" NOT NULL,
    "source" "AnalyticsSource" NOT NULL,
    "tenantId" TEXT,
    "count" INTEGER NOT NULL,

    -- One subject's range: the primary key's first three columns.
    CONSTRAINT "AnalyticsDailyCount_pkey" PRIMARY KEY ("subjectType", "subjectId", "date", "metric", "source")
);

-- An organisation's range (its summary), and every organisation's (the super admin's).
CREATE INDEX "AnalyticsDailyCount_tenantId_date_idx" ON "AnalyticsDailyCount"("tenantId", "date");
CREATE INDEX "AnalyticsDailyCount_date_idx" ON "AnalyticsDailyCount"("date");
