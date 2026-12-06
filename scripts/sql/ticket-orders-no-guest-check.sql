-- ─────────────────────────────────────────
--  CONFIRMED TICKET ORDERS WITH NO LINKED GUEST — READ-ONLY CHECK
--  (Ticket 9, Round A, 2026-12-06, decision D11;
--   docs/changelog/2026-12-06-1100-ticket-9-round-a.md)
--
--  From Round A, confirming an order's payment links the buyer to a guest
--  ("TicketOrder"."guestId"). Orders confirmed before that have none, and
--  aren't backfilled: ticket sales were never switched on in production, so
--  there should be none there. This confirms it. Expect 0 on production.
--
--  "Confirmed" as the code means it (buyer-guest-where.util.ts): PAID, or
--  UNDER_REVIEW for a dispute. A refunded or charged-back order is counted
--  separately: its tickets are void either way.
--
--  Writes nothing: one READ ONLY transaction, ending in ROLLBACK. No buyer
--  contact detail is printed.
--
--    psql "$DATABASE_URL" -f scripts/sql/ticket-orders-no-guest-check.sql
--
--  1. Confirmed orders with no guest (expect 0), and all orders by status.
--  2. Each confirmed one with no guest: its event and organisation.
-- ─────────────────────────────────────────

BEGIN READ ONLY;

-- 1. How many.
SELECT
  COUNT(*) FILTER (
    WHERE o."guestId" IS NULL
      AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
  ) AS "confirmedWithNoGuest",
  COUNT(*) FILTER (WHERE o."guestId" IS NULL AND o."status" NOT IN ('PENDING', 'FAILED', 'EXPIRED')) AS "everConfirmedWithNoGuest",
  COUNT(*) AS "allOrders"
FROM "TicketOrder" o;

SELECT o."status", (o."guestId" IS NOT NULL) AS "linked", COUNT(*) AS "orders"
FROM "TicketOrder" o
GROUP BY o."status", (o."guestId" IS NOT NULL)
ORDER BY o."status", "linked";

-- 2. Each confirmed one with no guest.
SELECT
  o."id"          AS "orderId",
  o."status",
  o."reviewReason",
  o."paidAt",
  o."createdAt",
  e."id"          AS "eventId",
  e."name"        AS "eventName",
  t."id"          AS "tenantId",
  t."name"        AS "organisation"
FROM "TicketOrder" o
JOIN "Event" e ON e."id" = o."eventId"
JOIN "Tenant" t ON t."id" = e."tenantId"
WHERE o."guestId" IS NULL
  AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
ORDER BY o."paidAt";

ROLLBACK;
