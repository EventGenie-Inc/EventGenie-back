-- Ticket 14, Round 7: buying extra credits (Part E).
--
-- Additive only: three LedgerEntryType values (no row uses them here, so
-- they can be added in this migration's transaction), one nullable column
-- on MessageCreditUse (lotId), three new tables (CreditPriceSettings,
-- CreditPurchase, MessageCreditLot), their indexes and foreign keys. No
-- data is written: with no CreditPriceSettings row the code uses the
-- defaults (the column defaults below). maxGuestsPerEvent's columns stay
-- (they are dropped after go-live).

-- AlterEnum
ALTER TYPE "LedgerEntryType" ADD VALUE 'CREDIT_PURCHASE_INITIATED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'CREDIT_PURCHASE_SUCCEEDED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'CREDIT_PURCHASE_FAILED';

-- AlterTable
ALTER TABLE "MessageCreditUse" ADD COLUMN     "lotId" TEXT;

-- CreateTable
CREATE TABLE "CreditPriceSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "smsUnitCents" INTEGER NOT NULL DEFAULT 150,
    "smsVolumeUnitCents" INTEGER NOT NULL DEFAULT 100,
    "smsVolumeMinQuantity" INTEGER NOT NULL DEFAULT 1000,
    "smsMinQuantity" INTEGER NOT NULL DEFAULT 25,
    "emailUnitCents" INTEGER NOT NULL DEFAULT 20,
    "emailMinQuantity" INTEGER NOT NULL DEFAULT 50,
    "reminderRoundGuestCents" INTEGER NOT NULL DEFAULT 10,
    "reminderRoundMinCents" INTEGER NOT NULL DEFAULT 1000,
    "announcementGuestCents" INTEGER NOT NULL DEFAULT 5,
    "announcementPackMinCents" INTEGER NOT NULL DEFAULT 1500,
    "orderMinCents" INTEGER NOT NULL DEFAULT 2000,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditPriceSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditPurchase" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdById" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "lines" JSONB NOT NULL,
    "paymentRef" TEXT,
    "paystackTransactionId" TEXT,
    "authorizationUrl" TEXT,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "confirmedAt" TIMESTAMP(3),
    "purchasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageCreditLot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "creditType" "MessageCreditType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "guestCap" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "removedQuantity" INTEGER,
    "usedAtRemoval" INTEGER,

    CONSTRAINT "MessageCreditLot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreditPurchase_paymentRef_key" ON "CreditPurchase"("paymentRef");

-- CreateIndex
CREATE INDEX "CreditPurchase_tenantId_status_purchasedAt_idx" ON "CreditPurchase"("tenantId", "status", "purchasedAt");

-- CreateIndex
CREATE INDEX "MessageCreditLot_tenantId_creditType_removedAt_idx" ON "MessageCreditLot"("tenantId", "creditType", "removedAt");

-- CreateIndex
CREATE INDEX "MessageCreditLot_purchaseId_idx" ON "MessageCreditLot"("purchaseId");

-- CreateIndex
CREATE INDEX "MessageCreditUse_lotId_idx" ON "MessageCreditUse"("lotId");

-- AddForeignKey
ALTER TABLE "MessageCreditUse" ADD CONSTRAINT "MessageCreditUse_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "MessageCreditLot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditPurchase" ADD CONSTRAINT "CreditPurchase_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditLot" ADD CONSTRAINT "MessageCreditLot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageCreditLot" ADD CONSTRAINT "MessageCreditLot_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "CreditPurchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
