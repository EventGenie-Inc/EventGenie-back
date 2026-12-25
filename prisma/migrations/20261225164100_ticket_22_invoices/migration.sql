-- Ticket 22, Round 3: custom plan invoices, the grace period, billing notices.
-- Additive only: new enums, tables and indexes; two nullable columns.

-- CreateEnum
CREATE TYPE "CustomPlanInvoiceStatus" AS ENUM ('ISSUED', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "CustomPlanInvoiceKind" AS ENUM ('FIRST_MONTH', 'MONTHLY');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "customTierGraceEndsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CustomPlanQuotePayment" ADD COLUMN     "invoiceId" TEXT;

-- CreateTable
CREATE TABLE "CustomPlanBillingSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "legalName" TEXT,
    "registrationNumber" TEXT,
    "address" TEXT,
    "contactEmail" TEXT,
    "bankingDetails" TEXT,
    "footerNote" TEXT,
    "graceDays" INTEGER NOT NULL DEFAULT 5,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomPlanBillingSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomPlanInvoice" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "CustomPlanInvoiceKind" NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "customTierId" TEXT NOT NULL,
    "status" "CustomPlanInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "issuer" JSONB NOT NULL,
    "customer" JSONB NOT NULL,
    "items" JSONB NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ZAR',
    "adjustmentReason" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "paymentId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "payToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomPlanInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomPlanBillingNotice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomPlanBillingNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanInvoice_number_key" ON "CustomPlanInvoice"("number");

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanInvoice_paymentId_key" ON "CustomPlanInvoice"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanInvoice_payToken_key" ON "CustomPlanInvoice"("payToken");

-- CreateIndex
CREATE INDEX "CustomPlanInvoice_tenantId_issuedAt_idx" ON "CustomPlanInvoice"("tenantId", "issuedAt");

-- CreateIndex
CREATE INDEX "CustomPlanInvoice_status_dueAt_idx" ON "CustomPlanInvoice"("status", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomPlanBillingNotice_tenantId_kind_endsAt_key" ON "CustomPlanBillingNotice"("tenantId", "kind", "endsAt");

-- CreateIndex
CREATE INDEX "CustomPlanQuotePayment_invoiceId_status_idx" ON "CustomPlanQuotePayment"("invoiceId", "status");

-- AddForeignKey
ALTER TABLE "CustomPlanQuotePayment" ADD CONSTRAINT "CustomPlanQuotePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "CustomPlanInvoice"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanInvoice" ADD CONSTRAINT "CustomPlanInvoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanInvoice" ADD CONSTRAINT "CustomPlanInvoice_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "CustomPlanQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomPlanBillingNotice" ADD CONSTRAINT "CustomPlanBillingNotice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One open (ISSUED) invoice per organisation.
CREATE UNIQUE INDEX "CustomPlanInvoice_open_per_tenant_key" ON "CustomPlanInvoice"("tenantId") WHERE "status" = 'ISSUED';

ALTER TABLE "CustomPlanInvoice" ADD CONSTRAINT "CustomPlanInvoice_amounts_check" CHECK ("amountCents" >= 0 AND "periodEnd" > "periodStart");
ALTER TABLE "CustomPlanBillingSettings" ADD CONSTRAINT "CustomPlanBillingSettings_graceDays_check" CHECK ("graceDays" >= 0 AND "graceDays" <= 30);
