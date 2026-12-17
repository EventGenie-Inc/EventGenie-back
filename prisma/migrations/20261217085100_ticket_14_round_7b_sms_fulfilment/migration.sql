-- Ticket 14, Round 7b: SMS fulfilment requests. Additive: two enums, a
-- table, and on MessageCreditLot a nullable link and a held flag (default
-- false, so every existing lot stays usable).

-- CreateEnum
CREATE TYPE "FulfilmentRequestStatus" AS ENUM ('AUTO_APPROVED', 'PROCESSING', 'FULFILLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FulfilmentRequestKind" AS ENUM ('CREDIT_PURCHASE', 'PLAN_SUBSCRIBE', 'PLAN_UPGRADE');

-- AlterTable
ALTER TABLE "MessageCreditLot" ADD COLUMN     "fulfilmentRequestId" TEXT,
ADD COLUMN     "held" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "FulfilmentRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "FulfilmentRequestKind" NOT NULL,
    "status" "FulfilmentRequestStatus" NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "creditPurchaseId" TEXT,
    "boughtById" TEXT,
    "items" JSONB NOT NULL,
    "planTier" "SubscriptionTier",
    "planPeriod" "SubscriptionPeriod",
    "smsInvolved" BOOLEAN NOT NULL DEFAULT false,
    "smsQuantity" INTEGER,
    "periodStart" TIMESTAMP(3),
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "paymentRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "fulfilledAt" TIMESTAMP(3),
    "fulfilledById" TEXT,
    "note" TEXT,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "FulfilmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FulfilmentRequest_sourceKey_key" ON "FulfilmentRequest"("sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "FulfilmentRequest_creditPurchaseId_key" ON "FulfilmentRequest"("creditPurchaseId");

-- CreateIndex
CREATE INDEX "FulfilmentRequest_tenantId_createdAt_idx" ON "FulfilmentRequest"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "FulfilmentRequest_status_createdAt_idx" ON "FulfilmentRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "FulfilmentRequest_tenantId_status_periodStart_idx" ON "FulfilmentRequest"("tenantId", "status", "periodStart");

-- CreateIndex
CREATE INDEX "MessageCreditLot_fulfilmentRequestId_idx" ON "MessageCreditLot"("fulfilmentRequestId");

-- AddForeignKey
ALTER TABLE "MessageCreditLot" ADD CONSTRAINT "MessageCreditLot_fulfilmentRequestId_fkey" FOREIGN KEY ("fulfilmentRequestId") REFERENCES "FulfilmentRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfilmentRequest" ADD CONSTRAINT "FulfilmentRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
