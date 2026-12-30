-- ─────────────────────────────────────────
--  TICKET SALES CORRECTNESS (EG-80, Round 2;
--  docs/changelog/2026-12-29-2128-eg-80-sales-correctness.md).
--  Additive only: three columns and an index on TicketOrder, two tables,
--  one enum, and an index each on Invite and Guest.
--
--  1. TicketOrder.paymentCheckDueAt / paymentCheckCount: when an unpaid
--     order is next checked with Paystack. Backfilled for orders of the last
--     30 days still unpaid, so one already paid without its tickets (a
--     webhook that never arrived) is found by the first sweep.
--  2. TicketOrder.ticketsPdfReadyAt: null on older orders, whose
--     confirmation email says the same (ticket-order-view.ts).
--  3. TicketOrderJob: the background queue. Paid orders whose email never
--     went get their job from the worker, not here.
--  4. EventDayTicketCount: empty; each row is made from the real count the
--     first time a checkout needs it.
--  5. Invite(guestId): every ticket payment looks up the buyer's invites, and
--     read the whole table to find them. Guest by event and email in normal
--     form (findGuestByEmail, isEmailUsedByOtherGuest), for the same reason:
--     it read every guest of the event.
-- ─────────────────────────────────────────

-- 1, 2
ALTER TABLE "TicketOrder" ADD COLUMN "paymentCheckDueAt" TIMESTAMP(3);
ALTER TABLE "TicketOrder" ADD COLUMN "paymentCheckCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TicketOrder" ADD COLUMN "ticketsPdfReadyAt" TIMESTAMP(3);

UPDATE "TicketOrder" SET "paymentCheckDueAt" = now()
WHERE "status" IN ('PENDING', 'FAILED', 'EXPIRED') AND "createdAt" > now() - interval '30 days';

CREATE INDEX "TicketOrder_paymentCheckDueAt_idx" ON "TicketOrder"("paymentCheckDueAt");

-- 3
CREATE TYPE "TicketOrderJobKind" AS ENUM ('CONFIRMATION_EMAIL', 'SOLD_OUT_REFUND_ALERT', 'SOLD_OUT_BUYER', 'SOLD_OUT_ORGANISER');

CREATE TABLE "TicketOrderJob" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" "TicketOrderJobKind" NOT NULL,
    "recipientUserId" TEXT NOT NULL DEFAULT '',
    "status" "EmailSendItemStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "TicketOrderJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TicketOrderJob_orderId_kind_recipientUserId_key" ON "TicketOrderJob"("orderId", "kind", "recipientUserId");
CREATE INDEX "TicketOrderJob_status_nextAttemptAt_idx" ON "TicketOrderJob"("status", "nextAttemptAt");
ALTER TABLE "TicketOrderJob" ADD CONSTRAINT "TicketOrderJob_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "TicketOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4
CREATE TABLE "EventDayTicketCount" (
    "eventDayId" TEXT NOT NULL,
    "soldCount" INTEGER NOT NULL DEFAULT 0,
    "heldCount" INTEGER NOT NULL DEFAULT 0,
    "countedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventDayTicketCount_pkey" PRIMARY KEY ("eventDayId")
);

ALTER TABLE "EventDayTicketCount" ADD CONSTRAINT "EventDayTicketCount_eventDayId_fkey"
  FOREIGN KEY ("eventDayId") REFERENCES "EventDay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5
CREATE INDEX "Invite_guestId_idx" ON "Invite"("guestId");
CREATE INDEX "Guest_eventId_normal_email_live_idx" ON "Guest"("eventId", lower(regexp_replace("email", '^\s+|\s+$', '', 'g'))) WHERE "isArchived" = false;
