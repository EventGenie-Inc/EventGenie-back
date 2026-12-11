-- ─────────────────────────────────────────
--  EVENTS CALENDAR: the plan setting (additive only)
--
--  eventCalendarEnabled on every standard tier and custom tier, set per tier
--  as STEERING "Tier enforcement" asks of a new tier column:
--    - on for Celebrate and Elevate, off for Spark;
--    - on for every existing custom tier (the Free trial was made with
--      Celebrate's settings); a custom tier made later starts off (the
--      column default) unless the super admin switches it on.
--  An Event Pass never grants it: the calendar is organisation-wide and is
--  read from the tenant's plan only (resolveTenantPlan).
-- ─────────────────────────────────────────

ALTER TABLE "SubscriptionTierConfig" ADD COLUMN "eventCalendarEnabled" BOOLEAN NOT NULL DEFAULT false;

UPDATE "SubscriptionTierConfig" SET "eventCalendarEnabled" = false WHERE "tier" = 'SPARK';
UPDATE "SubscriptionTierConfig" SET "eventCalendarEnabled" = true WHERE "tier" = 'CELEBRATE';
UPDATE "SubscriptionTierConfig" SET "eventCalendarEnabled" = true WHERE "tier" = 'ELEVATE';

ALTER TABLE "CustomTier" ADD COLUMN "eventCalendarEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Every existing custom tier, the Free trial ('custom_free_trial') included.
UPDATE "CustomTier" SET "eventCalendarEnabled" = true;
