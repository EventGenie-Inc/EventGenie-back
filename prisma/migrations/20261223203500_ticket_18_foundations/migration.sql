-- ─────────────────────────────────────────
--  TICKET 18, ROUND 1: the public website's foundations (additive only)
--
--  1. Two plan settings on every standard tier and custom tier, set per tier
--     as STEERING "Tier enforcement" asks of a new tier column (Levy, 23 Dec):
--     - publicEventsOnWebsite: on for Celebrate and Elevate, off for Free
--       and Spark; on for every existing custom tier that has public events
--       (publicEventsEnabled), off for the others;
--     - publicVendorListing: on for Elevate only; off for every existing
--       custom tier.
--     A custom tier made later starts with both off (the column default)
--     unless the super admin switches them on.
--  2. Event.showOnWebsite, false for every event: nothing appears on the
--     website until its organiser switches it on.
--  3. ApiKey, the public API's keys (none made here).
-- ─────────────────────────────────────────

-- 1. Plan settings
ALTER TABLE "SubscriptionTierConfig" ADD COLUMN "publicEventsOnWebsite" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SubscriptionTierConfig" ADD COLUMN "publicVendorListing" BOOLEAN NOT NULL DEFAULT false;

UPDATE "SubscriptionTierConfig" SET "publicEventsOnWebsite" = true WHERE "tier" IN ('CELEBRATE', 'ELEVATE');
UPDATE "SubscriptionTierConfig" SET "publicVendorListing" = true WHERE "tier" = 'ELEVATE';

ALTER TABLE "CustomTier" ADD COLUMN "publicEventsOnWebsite" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CustomTier" ADD COLUMN "publicVendorListing" BOOLEAN NOT NULL DEFAULT false;

UPDATE "CustomTier" SET "publicEventsOnWebsite" = true WHERE "publicEventsEnabled" = true;

-- 2. The event's own switch
ALTER TABLE "Event" ADD COLUMN "showOnWebsite" BOOLEAN NOT NULL DEFAULT false;

-- 3. API keys
CREATE TYPE "ApiKeyKind" AS ENUM ('PUBLISHABLE', 'SECRET');

CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ApiKeyKind" NOT NULL DEFAULT 'PUBLISHABLE',
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "allowedOrigins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");
CREATE INDEX "ApiKey_createdAt_idx" ON "ApiKey"("createdAt");

ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
