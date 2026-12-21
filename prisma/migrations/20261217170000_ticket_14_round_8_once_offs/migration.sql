-- Ticket 14, Round 8: once-off plans replace Event Passes (Part D).
--
-- Additive only: three LedgerEntryType values and one FulfilmentRequestKind
-- value (no row uses them here, so they can be added in this migration's
-- transaction), a new enum and table (OnceOffPurchase), three nullable
-- columns on Tenant (the current once-off) and a nullable unique link on
-- FulfilmentRequest. No data is written: every organisation starts with no
-- once-off. The Event Pass tables and EventPassTierConfig stay as they are.

-- AlterEnum
ALTER TYPE "LedgerEntryType" ADD VALUE 'ONCE_OFF_PURCHASE_INITIATED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'ONCE_OFF_PURCHASE_SUCCEEDED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'ONCE_OFF_PURCHASE_FAILED';

-- AlterEnum
ALTER TYPE "FulfilmentRequestKind" ADD VALUE 'ONCE_OFF';

-- CreateEnum
CREATE TYPE "OnceOffPurchaseKind" AS ENUM ('NEW', 'EXTEND', 'REPLACE');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "onceOffEndsAt" TIMESTAMP(3),
ADD COLUMN     "onceOffStartsAt" TIMESTAMP(3),
ADD COLUMN     "onceOffTier" "SubscriptionTier";

-- AlterTable
ALTER TABLE "FulfilmentRequest" ADD COLUMN     "onceOffPurchaseId" TEXT;

-- CreateTable
CREATE TABLE "OnceOffPurchase" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdById" TEXT,
    "tier" "SubscriptionTier" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "paymentRef" TEXT,
    "paystackTransactionId" TEXT,
    "authorizationUrl" TEXT,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "purchasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "kind" "OnceOffPurchaseKind",
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "OnceOffPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OnceOffPurchase_paymentRef_key" ON "OnceOffPurchase"("paymentRef");

-- CreateIndex
CREATE INDEX "OnceOffPurchase_tenantId_status_purchasedAt_idx" ON "OnceOffPurchase"("tenantId", "status", "purchasedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FulfilmentRequest_onceOffPurchaseId_key" ON "FulfilmentRequest"("onceOffPurchaseId");

-- AddForeignKey
ALTER TABLE "OnceOffPurchase" ADD CONSTRAINT "OnceOffPurchase_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
