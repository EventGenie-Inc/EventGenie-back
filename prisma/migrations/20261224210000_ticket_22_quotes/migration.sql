-- ─────────────────────────────────────────
--  TICKET 22, ROUND 1: custom plan quotes (additive only)
--
--  1. A custom plan request records the plan settings ticked and the limits
--     wanted (CustomTierRequest.wantedFeatures, wantedLimits). Every existing
--     request gets none ticked ([]) and none asked (null), and loads as before.
--  2. CustomPlanPrice: the super admin's price list, one row per plan
--     setting (none yet: everything starts unpriced).
--  3. DocumentNumberCounter: gap-free numbering (quotes now, Round 3's
--     invoices later), one row per scope and year.
--  4. CustomPlanQuote, its history (CustomPlanQuoteEvent) and its payments
--     (CustomPlanQuotePayment). At most one open quote (SENT or ACCEPTED) per
--     request, and per organisation among quotes priced from scratch.
--  5. New enum values: a fulfilment request kind (CUSTOM_PLAN) and three
--     ledger types; FulfilmentRequest.customPlanPaymentId.
--  Amounts are plain ZAR cents: MashWare (Pty) Ltd is not VAT-registered.
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "CustomPlanPriceKind" AS ENUM ('FEATURE', 'LIMIT');

-- CreateEnum
CREATE TYPE "CustomPlanQuoteStatus" AS ENUM ('SENT', 'ACCEPTED', 'PAID', 'EXPIRED', 'WITHDRAWN', 'DECLINED');

-- AlterEnum
ALTER TYPE "FulfilmentRequestKind" ADD VALUE 'CUSTOM_PLAN';

-- AlterEnum

ALTER TYPE "LedgerEntryType" ADD VALUE 'CUSTOM_PLAN_PAYMENT_INITIATED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'CUSTOM_PLAN_PAYMENT_SUCCEEDED';
ALTER TYPE "LedgerEntryType" ADD VALUE 'CUSTOM_PLAN_PAYMENT_FAILED';

-- AlterTable
ALTER TABLE "CustomTierRequest" ADD COLUMN     "wantedFeatures" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "wantedLimits" JSONB;

-- AlterTable
ALTER TABLE "FulfilmentRequest" ADD COLUMN     "customPlanPaymentId" TEXT;

-- CreateTable
CREATE TABLE "CustomPlanPrice" (
    "key" TEXT NOT NULL,
    "kind" "CustomPlanPriceKind" NOT NULL,
    "unitCents" INTEGER NOT NULL,
    "unitSize" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "CustomPlanPrice_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "DocumentNumberCounter" (
    "scope" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentNumberCounter_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "CustomPlanQuote" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT,
    "status" "CustomPlanQuoteStatus" NOT NULL DEFAULT 'SENT',
    "lineItems" JSONB NOT NULL,
    "subtotalCents" INTEGER NOT NULL,
    "finalCents" INTEGER NOT NULL,
    "adjustmentReason" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "planSettings" JSONB NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentById" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedById" TEXT,
    "paidAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "declinedById" TEXT,
    "declineReason" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnById" TEXT,
    "withdrawReason" TEXT,
    "expiredAt" TIMESTAMP(3),
    "replacedById" TEXT,
    "customTierId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomPlanQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomPlanQuoteEvent" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fromStatus" "CustomPlanQuoteStatus",
    "toStatus" "CustomPlanQuoteStatus",
    "action" TEXT NOT NULL,
    "actorUserId" TEXT,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomPlanQuoteEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomPlanQuotePayment" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdById" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "paymentRef" TEXT,
    "paystackTransactionId" TEXT,
    "authorizationUrl" TEXT,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "purchasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "paidAfterExpiry" BOOLEAN NOT NULL DEFAULT false,
    "customTierId" TEXT,

    CONSTRAINT "CustomPlanQuotePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanQuote_number_key" ON "CustomPlanQuote"("number");

-- CreateIndex
CREATE INDEX "CustomPlanQuote_tenantId_createdAt_idx" ON "CustomPlanQuote"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "CustomPlanQuote_status_validUntil_idx" ON "CustomPlanQuote"("status", "validUntil");

-- CreateIndex
CREATE INDEX "CustomPlanQuote_requestId_idx" ON "CustomPlanQuote"("requestId");

-- CreateIndex
CREATE INDEX "CustomPlanQuoteEvent_quoteId_createdAt_idx" ON "CustomPlanQuoteEvent"("quoteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanQuotePayment_paymentRef_key" ON "CustomPlanQuotePayment"("paymentRef");

-- CreateIndex
CREATE INDEX "CustomPlanQuotePayment_quoteId_status_idx" ON "CustomPlanQuotePayment"("quoteId", "status");

-- CreateIndex
CREATE INDEX "CustomPlanQuotePayment_tenantId_status_purchasedAt_idx" ON "CustomPlanQuotePayment"("tenantId", "status", "purchasedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FulfilmentRequest_customPlanPaymentId_key" ON "FulfilmentRequest"("customPlanPaymentId");

-- AddForeignKey
ALTER TABLE "CustomPlanQuote" ADD CONSTRAINT "CustomPlanQuote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanQuote" ADD CONSTRAINT "CustomPlanQuote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "CustomTierRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanQuoteEvent" ADD CONSTRAINT "CustomPlanQuoteEvent_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "CustomPlanQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanQuotePayment" ADD CONSTRAINT "CustomPlanQuotePayment_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "CustomPlanQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One open quote per request; per organisation among those from scratch.
CREATE UNIQUE INDEX "CustomPlanQuote_open_per_request_key" ON "CustomPlanQuote"("requestId")
  WHERE "requestId" IS NOT NULL AND "status" IN ('SENT', 'ACCEPTED');
CREATE UNIQUE INDEX "CustomPlanQuote_open_from_scratch_key" ON "CustomPlanQuote"("tenantId")
  WHERE "requestId" IS NULL AND "status" IN ('SENT', 'ACCEPTED');

-- Money and units are never negative; a unit is at least 1.
ALTER TABLE "CustomPlanPrice" ADD CONSTRAINT "CustomPlanPrice_amounts_check" CHECK ("unitCents" >= 0 AND "unitSize" >= 1);
ALTER TABLE "CustomPlanQuote" ADD CONSTRAINT "CustomPlanQuote_amounts_check" CHECK ("subtotalCents" >= 0 AND "finalCents" >= 0);
ALTER TABLE "DocumentNumberCounter" ADD CONSTRAINT "DocumentNumberCounter_lastValue_check" CHECK ("lastValue" >= 1);
