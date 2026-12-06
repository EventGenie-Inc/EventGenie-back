-- ─────────────────────────────────────────
--  TICKET COMMISSION PER PLAN (Ticket 9, Round A2;
--  docs/changelog/2026-12-06-1443-ticket-9-round-a2.md).
--  Additive only: three new columns, one new table with its three rows, and
--  CHECK constraints on the new columns. Every existing plan row starts at
--  200 basis points (2%, what PLATFORM_COMMISSION_PERCENT gave), so nothing
--  changes for anyone on release.
--
--  1. SubscriptionTierConfig.ticketCommissionBps: NOT NULL, default 200.
--  2. CustomTier.ticketCommissionBps: nullable (null = the tenant's
--     billing-state standard tier's rate); every existing tier set to 200.
--  3. EventPassTierConfig: one row per pass tier, each 200.
--  4. TicketOrder.commissionBps: the rate the order was priced at. Existing
--     orders are backfilled to 200 (they were priced at the env's 2%), then
--     the default is dropped so checkout must always write it.
-- ─────────────────────────────────────────

-- 1
ALTER TABLE "SubscriptionTierConfig" ADD COLUMN "ticketCommissionBps" INTEGER NOT NULL DEFAULT 200;
ALTER TABLE "SubscriptionTierConfig" ADD CONSTRAINT "SubscriptionTierConfig_ticketCommissionBps_range"
  CHECK ("ticketCommissionBps" BETWEEN 0 AND 1000);

-- 2
ALTER TABLE "CustomTier" ADD COLUMN "ticketCommissionBps" INTEGER;
UPDATE "CustomTier" SET "ticketCommissionBps" = 200;
ALTER TABLE "CustomTier" ADD CONSTRAINT "CustomTier_ticketCommissionBps_range"
  CHECK ("ticketCommissionBps" IS NULL OR "ticketCommissionBps" BETWEEN 0 AND 1000);

-- 3
CREATE TABLE "EventPassTierConfig" (
    "passTier" "EventPassTier" NOT NULL,
    "ticketCommissionBps" INTEGER NOT NULL DEFAULT 200,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPassTierConfig_pkey" PRIMARY KEY ("passTier"),
    CONSTRAINT "EventPassTierConfig_ticketCommissionBps_range" CHECK ("ticketCommissionBps" BETWEEN 0 AND 1000)
);
INSERT INTO "EventPassTierConfig" ("passTier", "ticketCommissionBps", "updatedAt") VALUES
  ('SMALL', 200, CURRENT_TIMESTAMP),
  ('STANDARD', 200, CURRENT_TIMESTAMP),
  ('LARGE', 200, CURRENT_TIMESTAMP);

-- 4
ALTER TABLE "TicketOrder" ADD COLUMN "commissionBps" INTEGER NOT NULL DEFAULT 200;
ALTER TABLE "TicketOrder" ALTER COLUMN "commissionBps" DROP DEFAULT;
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_commissionBps_range"
  CHECK ("commissionBps" BETWEEN 0 AND 1000);
