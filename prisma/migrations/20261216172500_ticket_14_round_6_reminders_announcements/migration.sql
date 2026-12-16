-- Ticket 14, Round 6: reminder rounds and announcements per billing period.
--
-- Additive only: one enum, three nullable columns on MessageCreditUse
-- (creditType, emailSendId, announcementId) and three indexes. The one data
-- write fills creditType for every existing row from its channel (a Round 5
-- row is an EMAIL or SMS credit); nothing else changes. channel stays the
-- delivery channel.
-- CreateEnum
CREATE TYPE "MessageCreditType" AS ENUM ('EMAIL', 'SMS', 'REMINDER_ROUND', 'ANNOUNCEMENT');

-- AlterTable
ALTER TABLE "MessageCreditUse" ADD COLUMN     "announcementId" TEXT,
ADD COLUMN     "creditType" "MessageCreditType",
ADD COLUMN     "emailSendId" TEXT;

-- Backfill: every existing row's allowance is its channel.
UPDATE "MessageCreditUse" SET "creditType" = "channel"::text::"MessageCreditType" WHERE "creditType" IS NULL;

-- CreateIndex
CREATE INDEX "MessageCreditUse_tenantId_creditType_pool_periodStart_idx" ON "MessageCreditUse"("tenantId", "creditType", "pool", "periodStart");

-- CreateIndex
CREATE INDEX "MessageCreditUse_emailSendId_idx" ON "MessageCreditUse"("emailSendId");

-- CreateIndex
CREATE INDEX "MessageCreditUse_announcementId_idx" ON "MessageCreditUse"("announcementId");
