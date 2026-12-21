-- Ticket 14, Round 5b: registration emails skipped for lack of credits.
--
-- Additive only: one enum, three nullable columns on MessageCreditShortfall
-- (resolvedAt, resolution, resolvedBy) and two indexes. No data is written:
-- every existing row stays open (still owed) until it is sent or its guest
-- no longer needs it.
-- CreateEnum
CREATE TYPE "MessageCreditShortfallResolution" AS ENUM ('SENT', 'GUEST_REMOVED', 'GUEST_DECLINED');

-- AlterTable
ALTER TABLE "MessageCreditShortfall" ADD COLUMN     "resolution" "MessageCreditShortfallResolution",
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "resolvedBy" TEXT;

-- CreateIndex
CREATE INDEX "MessageCreditShortfall_tenantId_resolvedAt_idx" ON "MessageCreditShortfall"("tenantId", "resolvedAt");

-- CreateIndex
CREATE INDEX "MessageCreditShortfall_eventId_resolvedAt_idx" ON "MessageCreditShortfall"("eventId", "resolvedAt");

