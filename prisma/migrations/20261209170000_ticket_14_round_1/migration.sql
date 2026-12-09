-- ─────────────────────────────────────────
--  TICKET 14, ROUND 1: NEW PLAN SETTINGS, THE ACCOUNT'S CREATOR, THE
--  CREDIT PERIOD ANCHOR (docs/changelog/2026-12-09-1709-ticket-14-round-1.md).
--
--  Additive only: new nullable columns, CHECK constraints on them, a unique
--  index and a foreign key on the new Tenant column, and backfills of the
--  two new Tenant columns. No existing column or row is otherwise changed,
--  and nothing reads the new values for a decision yet, so nothing changes
--  for anyone on release.
--
--  1. Four plan settings on SubscriptionTierConfig and CustomTier, all null
--     (unlimited) everywhere: maxSeats, emailCredits,
--     reminderRoundsPerPeriod, announcementsPerPeriod. 0 means none.
--  2. Tenant.creatorUserId, backfilled: the tenant admin whose email is the
--     organisation's sign-up email; otherwise the earliest tenant admin (an
--     active one first); otherwise left null for the super admin to set.
--     Never the internal organisation.
--  3. Tenant.creditPeriodAnchorAt, backfilled: a current custom tier's
--     assignment date; otherwise a paid plan's billing date (the period
--     end Paystack gave, whose day of the month is the billing day);
--     otherwise the sign-up date.
-- ─────────────────────────────────────────

-- 1
ALTER TABLE "SubscriptionTierConfig"
  ADD COLUMN "maxSeats" INTEGER,
  ADD COLUMN "emailCredits" INTEGER,
  ADD COLUMN "reminderRoundsPerPeriod" INTEGER,
  ADD COLUMN "announcementsPerPeriod" INTEGER;
ALTER TABLE "SubscriptionTierConfig"
  ADD CONSTRAINT "SubscriptionTierConfig_maxSeats_nonnegative" CHECK ("maxSeats" IS NULL OR "maxSeats" >= 0),
  ADD CONSTRAINT "SubscriptionTierConfig_emailCredits_nonnegative" CHECK ("emailCredits" IS NULL OR "emailCredits" >= 0),
  ADD CONSTRAINT "SubscriptionTierConfig_reminderRoundsPerPeriod_nonnegative" CHECK ("reminderRoundsPerPeriod" IS NULL OR "reminderRoundsPerPeriod" >= 0),
  ADD CONSTRAINT "SubscriptionTierConfig_announcementsPerPeriod_nonnegative" CHECK ("announcementsPerPeriod" IS NULL OR "announcementsPerPeriod" >= 0);

ALTER TABLE "CustomTier"
  ADD COLUMN "maxSeats" INTEGER,
  ADD COLUMN "emailCredits" INTEGER,
  ADD COLUMN "reminderRoundsPerPeriod" INTEGER,
  ADD COLUMN "announcementsPerPeriod" INTEGER;
ALTER TABLE "CustomTier"
  ADD CONSTRAINT "CustomTier_maxSeats_nonnegative" CHECK ("maxSeats" IS NULL OR "maxSeats" >= 0),
  ADD CONSTRAINT "CustomTier_emailCredits_nonnegative" CHECK ("emailCredits" IS NULL OR "emailCredits" >= 0),
  ADD CONSTRAINT "CustomTier_reminderRoundsPerPeriod_nonnegative" CHECK ("reminderRoundsPerPeriod" IS NULL OR "reminderRoundsPerPeriod" >= 0),
  ADD CONSTRAINT "CustomTier_announcementsPerPeriod_nonnegative" CHECK ("announcementsPerPeriod" IS NULL OR "announcementsPerPeriod" >= 0);

-- 2
ALTER TABLE "Tenant" ADD COLUMN "creatorUserId" TEXT;
CREATE UNIQUE INDEX "Tenant_creatorUserId_key" ON "Tenant"("creatorUserId");
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_creatorUserId_fkey"
  FOREIGN KEY ("creatorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 2a. The tenant admin who signed up: registration gives the organisation
-- and its first tenant admin the same email (auth.repository.ts).
UPDATE "Tenant" t
SET "creatorUserId" = u."id"
FROM "User" u
WHERE t."creatorUserId" IS NULL
  AND t."isInternal" = false
  AND u."tenantId" = t."id"
  AND u."role" = 'TENANT_ADMIN'
  AND lower(btrim(u."email")) = lower(btrim(t."email"));

-- 2b. Otherwise the earliest tenant admin, an active one before a suspended one.
UPDATE "Tenant" t
SET "creatorUserId" = pick."id"
FROM (
  SELECT DISTINCT ON (u."tenantId") u."tenantId", u."id"
  FROM "User" u
  WHERE u."role" = 'TENANT_ADMIN' AND u."tenantId" IS NOT NULL
  ORDER BY u."tenantId", (u."isActive" AND NOT u."isArchived") DESC, u."createdAt" ASC, u."id" ASC
) pick
WHERE t."creatorUserId" IS NULL
  AND t."isInternal" = false
  AND pick."tenantId" = t."id";

-- 3
ALTER TABLE "Tenant" ADD COLUMN "creditPeriodAnchorAt" TIMESTAMP(3);

-- Timestamps are stored as UTC without a zone (Prisma), so "now" is UTC too.
UPDATE "Tenant"
SET "creditPeriodAnchorAt" = CASE
  WHEN "customTierId" IS NOT NULL
    AND ("customTierEndsAt" IS NULL OR "customTierEndsAt" > (now() AT TIME ZONE 'UTC'))
    THEN COALESCE("customTierAssignedAt", "createdAt")
  WHEN "subscriptionTier" IN ('CELEBRATE', 'ELEVATE') AND "subscriptionCurrentPeriodEnd" IS NOT NULL
    THEN "subscriptionCurrentPeriodEnd"
  ELSE "createdAt"
END;
