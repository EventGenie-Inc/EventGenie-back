-- ─────────────────────────────────────────
--  AN ORDER PAID TWICE (EG-80, Round 3, fix 8;
--  docs/changelog/2026-12-30-1500-eg-80-speed.md).
--  Additive only: five columns on TicketOrderPayment, one on
--  TicketRefundRecord, three values of TicketOrderJobKind.
--
--  1. TicketOrderPayment: a second payment for one order, as a payment of
--     its own: when it was paid, Paystack's id and fee for it, the day the
--     organiser says they refunded it, or how Paystack took it back.
--     Backfilled from the ledger for the ones already recorded.
--  2. TicketRefundRecord.paymentId: the second payment a refund is for.
--  3. Paid orders of the last 72 hours with another attempt still open: that
--     attempt is asked about too, as it is for every order from now on.
-- ─────────────────────────────────────────

ALTER TYPE "TicketOrderJobKind" ADD VALUE 'PAID_TWICE_REFUND_ALERT';
ALTER TYPE "TicketOrderJobKind" ADD VALUE 'PAID_TWICE_BUYER';
ALTER TYPE "TicketOrderJobKind" ADD VALUE 'PAID_TWICE_ORGANISER';

-- 1
ALTER TABLE "TicketOrderPayment" ADD COLUMN "duplicatePaidAt" TIMESTAMP(3);
ALTER TABLE "TicketOrderPayment" ADD COLUMN "paystackTransactionId" TEXT;
ALTER TABLE "TicketOrderPayment" ADD COLUMN "actualFeeCents" INTEGER;
ALTER TABLE "TicketOrderPayment" ADD COLUMN "organiserRefundedOn" DATE;
ALTER TABLE "TicketOrderPayment" ADD COLUMN "takenBackAs" "TicketOrderStatus";

UPDATE "TicketOrderPayment" p SET "duplicatePaidAt" = l."occurredAt", "paystackTransactionId" = l."paystackTransactionId"
FROM "PaymentLedgerEntry" l
WHERE p."status" = 'DUPLICATE' AND p."duplicatePaidAt" IS NULL
  AND l."type" = 'PAYMENT_DUPLICATE' AND l."relatedType" = 'TicketOrder' AND l."paystackReference" = p."reference";

-- 2
ALTER TABLE "TicketRefundRecord" ADD COLUMN "paymentId" TEXT;
CREATE UNIQUE INDEX "TicketRefundRecord_paymentId_key" ON "TicketRefundRecord"("paymentId");

-- 3
UPDATE "TicketOrder" o SET "paymentCheckDueAt" = now()
WHERE o."paidReference" IS NOT NULL AND o."paymentCheckDueAt" IS NULL AND o."createdAt" > now() - interval '72 hours'
  AND EXISTS (SELECT 1 FROM "TicketOrderPayment" p WHERE p."orderId" = o."id" AND p."status" IN ('INITIATED', 'FAILED'));
