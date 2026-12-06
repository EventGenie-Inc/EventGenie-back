-- ─────────────────────────────────────────
--  TICKET SALES: WHAT THE LAWYER REQUIRES (Ticket 9, Round B;
--  docs/changelog/2026-12-06-1529-ticket-9-round-b.md).
--  Additive only: one enum, new nullable columns, four new tables. No
--  existing row changes; null means what every row meant before.
--
--  1. TicketingTermsAcceptance: an organisation's acceptance of a version
--     of the Ticketing Terms, with its four declarations, who (id, email,
--     role), when and from which IP. Append-only (trigger below).
--  2. EventHostingConfirmation: an event's confirmation that the organiser
--     may host it. Append-only (trigger below).
--  3. Event.ticketRefundPolicy (+ when it last changed): 30 to 2,000
--     characters when set (CHECK below).
--  4. TicketOrder.sellerName, .refundPolicyText: what the buyer was shown
--     at checkout, kept as it stood.
--  5. IssuedTicket.cancelReasonCode (OTHER / REFUNDED) and refundRecordId;
--     TicketRefundRecord: the organiser's own refund, one per cancel.
--  6. TenantTicketingControl: the super admin's pause / block / restrict.
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "TicketCancelReasonCode" AS ENUM ('OTHER', 'REFUNDED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "ticketRefundPolicy" TEXT,
ADD COLUMN     "ticketRefundPolicyUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "IssuedTicket" ADD COLUMN     "cancelReasonCode" "TicketCancelReasonCode",
ADD COLUMN     "refundRecordId" TEXT;

-- AlterTable
ALTER TABLE "TicketOrder" ADD COLUMN     "refundPolicyText" TEXT,
ADD COLUMN     "sellerName" TEXT;

-- CreateTable
CREATE TABLE "TicketingTermsAcceptance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "role" "PlatformRole" NOT NULL,
    "bankingDetailsAccurate" BOOLEAN NOT NULL,
    "responsibleForRefundsAndDisputes" BOOLEAN NOT NULL,
    "meetsCpaAndPopiaDuties" BOOLEAN NOT NULL,
    "keepsRefundRecords" BOOLEAN NOT NULL,
    "ipAddress" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketingTermsAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventHostingConfirmation" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "role" "PlatformRole" NOT NULL,
    "ipAddress" TEXT,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventHostingConfirmation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketRefundRecord" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "amountCents" INTEGER,
    "refundedOn" DATE,
    "methodNote" TEXT,
    "reason" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketRefundRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TenantTicketingControl" (
    "tenantId" TEXT NOT NULL,
    "salesPausedAt" TIMESTAMP(3),
    "salesPausedReason" TEXT,
    "salesPausedByUserId" TEXT,
    "paidEventsBlockedAt" TIMESTAMP(3),
    "paidEventsBlockedReason" TEXT,
    "paidEventsBlockedByUserId" TEXT,
    "restrictedAt" TIMESTAMP(3),
    "restrictedReason" TEXT,
    "restrictedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantTicketingControl_pkey" PRIMARY KEY ("tenantId")
);

-- CreateIndex
CREATE UNIQUE INDEX "TicketingTermsAcceptance_tenantId_version_key" ON "TicketingTermsAcceptance"("tenantId", "version");

-- CreateIndex
CREATE INDEX "EventHostingConfirmation_eventId_confirmedAt_idx" ON "EventHostingConfirmation"("eventId", "confirmedAt");

-- CreateIndex
CREATE INDEX "TicketRefundRecord_eventId_createdAt_idx" ON "TicketRefundRecord"("eventId", "createdAt");

-- AddForeignKey
ALTER TABLE "IssuedTicket" ADD CONSTRAINT "IssuedTicket_refundRecordId_fkey" FOREIGN KEY ("refundRecordId") REFERENCES "TicketRefundRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketingTermsAcceptance" ADD CONSTRAINT "TicketingTermsAcceptance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventHostingConfirmation" ADD CONSTRAINT "EventHostingConfirmation_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketRefundRecord" ADD CONSTRAINT "TicketRefundRecord_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "TicketOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TenantTicketingControl" ADD CONSTRAINT "TenantTicketingControl_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Beyond what Prisma can express (by hand) ──

-- The policy's length, and a refund's amount, as the API checks them.
ALTER TABLE "Event" ADD CONSTRAINT "Event_ticketRefundPolicy_length_check"
  CHECK ("ticketRefundPolicy" IS NULL OR char_length("ticketRefundPolicy") BETWEEN 30 AND 2000);
ALTER TABLE "TicketRefundRecord" ADD CONSTRAINT "TicketRefundRecord_amountCents_check"
  CHECK ("amountCents" IS NULL OR "amountCents" >= 0);

-- Every declaration true: an acceptance is never stored with one refused.
ALTER TABLE "TicketingTermsAcceptance" ADD CONSTRAINT "TicketingTermsAcceptance_declarations_check"
  CHECK ("bankingDetailsAccurate" AND "responsibleForRefundsAndDisputes" AND "meetsCpaAndPopiaDuties" AND "keepsRefundRecords");

-- Append-only, as TermsAcceptance: a record of what someone declared is
-- never rewritten. (ON DELETE CASCADE only for hard-deleted test fixtures.)
CREATE FUNCTION "TicketingRecord_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: record a new row instead of updating one', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "TicketingTermsAcceptance_no_update"
  BEFORE UPDATE ON "TicketingTermsAcceptance"
  FOR EACH ROW EXECUTE FUNCTION "TicketingRecord_refuse_update"();

CREATE TRIGGER "EventHostingConfirmation_no_update"
  BEFORE UPDATE ON "EventHostingConfirmation"
  FOR EACH ROW EXECUTE FUNCTION "TicketingRecord_refuse_update"();
