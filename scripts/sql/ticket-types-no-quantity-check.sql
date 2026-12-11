-- ─────────────────────────────────────────
--  TICKET TYPES WITH NO QUANTITY — READ-ONLY CHECK
--  (Ticket 9, Round A, 2026-12-06, decision D7;
--   docs/changelog/2026-12-06-1100-ticket-9-round-a.md)
--
--  A ticket type saved before quantities were required can have
--  "totalQuantity" NULL. Such a type is no longer sold: checkout refuses it,
--  the public page leaves it out, and ticket sales can't be switched on or
--  resumed while one is on sale (422 TICKET_SALES_TYPE_QUANTITY_REQUIRED).
--  The organiser fixes it by giving it a quantity. This lists them, so each
--  can be followed up on staging and production.
--
--  Writes nothing: one READ ONLY transaction, ending in ROLLBACK. No guest
--  contact detail is printed.
--
--    psql "$DATABASE_URL" -f scripts/sql/ticket-types-no-quantity-check.sql
--
--  1. How many, by type status and the event's ticketing.
--  2. Each live one (not archived), with its event and organisation.
-- ─────────────────────────────────────────

BEGIN READ ONLY;

-- 1. How many.
SELECT k."status", e."ticketing", COUNT(*) AS "types"
FROM "Ticket" k
JOIN "Event" e ON e."id" = k."eventId"
WHERE k."totalQuantity" IS NULL AND k."isArchived" = false
GROUP BY k."status", e."ticketing"
ORDER BY k."status", e."ticketing";

-- 2. Each one.
SELECT
  k."id"          AS "ticketTypeId",
  k."name"        AS "ticketType",
  k."status",
  k."soldCount",
  k."heldCount",
  k."createdAt",
  k."updatedAt",
  e."id"          AS "eventId",
  e."name"        AS "eventName",
  e."status"      AS "eventStatus",
  e."visibility",
  e."ticketing",
  e."salesPaused",
  t."id"          AS "tenantId",
  t."name"        AS "organisation"
FROM "Ticket" k
JOIN "Event" e ON e."id" = k."eventId"
JOIN "Tenant" t ON t."id" = e."tenantId"
WHERE k."totalQuantity" IS NULL AND k."isArchived" = false
ORDER BY e."ticketing" DESC, k."status", k."createdAt";

ROLLBACK;
