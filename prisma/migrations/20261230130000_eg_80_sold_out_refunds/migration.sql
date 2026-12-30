-- ─────────────────────────────────────────
--  REFUNDS OF PAYMENTS THAT CAME AFTER SELL-OUT (EG-80, Round 2c;
--  docs/changelog/2026-12-30-1230-eg-80-sold-out-refunds.md).
--  Additive only: two columns on TicketOrder.
--
--  1. soldOutPaidAt: when it was paid. Backfilled from the ledger, whose
--     NOT_GRANTED rows for a ticket order are exactly these payments.
--  2. organiserRefundedOn: the day the organiser says they refunded it.
-- ─────────────────────────────────────────

ALTER TABLE "TicketOrder" ADD COLUMN "soldOutPaidAt" TIMESTAMP(3);
ALTER TABLE "TicketOrder" ADD COLUMN "organiserRefundedOn" DATE;

UPDATE "TicketOrder" o SET "soldOutPaidAt" = l."occurredAt"
FROM "PaymentLedgerEntry" l
WHERE l."relatedType" = 'TicketOrder' AND l."relatedId" = o."id" AND l."type" = 'PAYMENT_AMOUNT_MISMATCH'
  AND l."payload"->>'reason' = 'NOT_GRANTED' AND o."soldOutPaidAt" IS NULL;
