-- ─────────────────────────────────────────
--  WHO PAYS THE FEES (EG-63, Round 1;
--  docs/changelog/2026-12-29-1406-eg-63-who-pays-fees.md).
--  Additive only: one enum, one column on Event, three on TicketOrder, and
--  CHECK constraints on the new columns.
--
--  1. Event.ticketFeePayer: GUESTS on every event (what happens today).
--  2. TicketOrder.feePayer: GUESTS on every existing order. The default
--     stays, so a server still on the release before this one can keep
--     writing orders (always GUESTS) between the migration and the deploy.
--  3. TicketOrder.bookingFeeCents and organiserNetCents: backfilled as those
--     orders were priced (the guest paid total − subtotal in fees, the
--     organiser was due the whole subtotal). Nullable for the same gap: an
--     order written by the old release has none, and reads work them out the
--     same way (ticket-order-money.util.ts).
-- ─────────────────────────────────────────

CREATE TYPE "TicketFeePayer" AS ENUM ('GUESTS', 'ORGANISER');

-- 1
ALTER TABLE "Event" ADD COLUMN "ticketFeePayer" "TicketFeePayer" NOT NULL DEFAULT 'GUESTS';

-- 2
ALTER TABLE "TicketOrder" ADD COLUMN "feePayer" "TicketFeePayer" NOT NULL DEFAULT 'GUESTS';

-- 3
ALTER TABLE "TicketOrder" ADD COLUMN "bookingFeeCents" INTEGER;
ALTER TABLE "TicketOrder" ADD COLUMN "organiserNetCents" INTEGER;

UPDATE "TicketOrder"
SET "bookingFeeCents" = "totalCents" - "subtotalCents", "organiserNetCents" = "subtotalCents"
WHERE "bookingFeeCents" IS NULL;

-- The guest's booking fee is what they paid above the tickets' price; with
-- the organiser paying, there is none.
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_bookingFeeCents_check"
  CHECK ("bookingFeeCents" IS NULL OR "bookingFeeCents" = "totalCents" - "subtotalCents");
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_feePayer_total_check"
  CHECK ("feePayer" <> 'ORGANISER' OR "totalCents" = "subtotalCents");
