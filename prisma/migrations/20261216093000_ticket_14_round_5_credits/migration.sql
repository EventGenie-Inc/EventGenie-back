-- Ticket 14, Round 5: invitation credits (Part C).
--
-- Additive only: one enum, two new tables, their indexes and foreign keys.
-- No existing table or column is changed, and no data is written. Every
-- plan's credit settings stay as they are (emailCredits empty = unlimited;
-- maxSmsPerMonth, the SMS share, as set), so nothing changes on release.
--
-- MessageCreditUse: the append-only ledger of credits used (and given back,
-- as negative REFUND rows). MessageCreditShortfall: messages skipped for
-- want of credits where the action itself goes ahead (a public
-- registration's email). See prisma/schema.prisma for both.

-- CreateEnum
CREATE TYPE "MessageCreditPool" AS ENUM ('PLAN', 'BOUGHT');

-- CreateTable
CREATE TABLE "MessageCreditUse" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channel" "DeliveryMethod" NOT NULL,
    "pool" "MessageCreditPool" NOT NULL,
    "reason" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "eventId" TEXT,
    "guestId" TEXT,
    "inviteId" TEXT,
    "emailSendItemId" TEXT,
    "refundOfId" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageCreditUse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageCreditShortfall" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channel" "DeliveryMethod" NOT NULL,
    "reason" TEXT NOT NULL,
    "needed" INTEGER NOT NULL,
    "available" INTEGER NOT NULL,
    "eventId" TEXT,
    "guestId" TEXT,
    "inviteId" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageCreditShortfall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MessageCreditUse_refundOfId_key" ON "MessageCreditUse"("refundOfId");

-- CreateIndex
CREATE INDEX "MessageCreditUse_tenantId_channel_pool_periodStart_idx" ON "MessageCreditUse"("tenantId", "channel", "pool", "periodStart");

-- CreateIndex
CREATE INDEX "MessageCreditUse_emailSendItemId_idx" ON "MessageCreditUse"("emailSendItemId");

-- CreateIndex
CREATE INDEX "MessageCreditShortfall_tenantId_periodStart_idx" ON "MessageCreditShortfall"("tenantId", "periodStart");

-- CreateIndex
CREATE INDEX "MessageCreditShortfall_eventId_idx" ON "MessageCreditShortfall"("eventId");

-- AddForeignKey
ALTER TABLE "MessageCreditUse" ADD CONSTRAINT "MessageCreditUse_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditUse" ADD CONSTRAINT "MessageCreditUse_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditUse" ADD CONSTRAINT "MessageCreditUse_refundOfId_fkey" FOREIGN KEY ("refundOfId") REFERENCES "MessageCreditUse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditShortfall" ADD CONSTRAINT "MessageCreditShortfall_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditShortfall" ADD CONSTRAINT "MessageCreditShortfall_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

