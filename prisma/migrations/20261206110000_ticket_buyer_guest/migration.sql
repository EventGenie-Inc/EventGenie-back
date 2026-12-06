-- ─────────────────────────────────────────
--  THE TICKET BUYER BECOMES A GUEST (Ticket 9, Round A;
--  docs/changelog/2026-12-06-1100-ticket-9-round-a.md).
--  Additive only: a new enum, two nullable columns, an index and a foreign
--  key. No existing row changes: null means what every row meant before.
--
--  1. Guest.source: TICKET_PURCHASE for a guest a confirmed ticket order
--     created; null for every other guest.
--  2. TicketOrder.guestId: the buyer's guest, set when the payment is
--     confirmed. Null for orders never confirmed, and for orders confirmed
--     before this migration (sales were off in production, so there are
--     none outside test data).
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "GuestSource" AS ENUM ('TICKET_PURCHASE');

-- AlterTable
ALTER TABLE "Guest" ADD COLUMN "source" "GuestSource";

-- AlterTable
ALTER TABLE "TicketOrder" ADD COLUMN "guestId" TEXT;

-- CreateIndex
CREATE INDEX "TicketOrder_guestId_idx" ON "TicketOrder"("guestId");

-- AddForeignKey
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
