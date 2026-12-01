-- ─────────────────────────────────────────
--  GRANTS CAN INCLUDE INVITATION DESIGNS (hotfix/designs-configurable).
--  Additive only: two columns with a constant default, so no existing row
--  changes meaning (false = today's behaviour) and Postgres adds them
--  without rewriting either table.
--
--  1. EventGrant.includesInvitationDesigns: the grant's copies keep the
--     template's design and may edit it, whatever their plan.
--  2. Event.grantedInvitationDesigns: copied from the grant onto each copy
--     (like grantedTier), read by resolveEventPlan.
-- ─────────────────────────────────────────

-- AlterTable
ALTER TABLE "EventGrant" ADD COLUMN "includesInvitationDesigns" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "grantedInvitationDesigns" BOOLEAN NOT NULL DEFAULT false;
