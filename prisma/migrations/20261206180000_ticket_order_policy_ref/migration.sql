-- Ticket 9, Round B (follow-up): the order's public reference for its refund
-- policy page, in place of a ticket number in that link (a ticket number can
-- be looked up at the door; this reference opens the policy page only).
-- Additive: a nullable column, a unique index, and a reference for every
-- order already there (random; same "RP-XXXX-XXXX-XXXX" shape, hex letters).

ALTER TABLE "TicketOrder" ADD COLUMN "policyRef" TEXT;

UPDATE "TicketOrder"
SET "policyRef" = 'RP-' || upper(substr(h, 1, 4)) || '-' || upper(substr(h, 5, 4)) || '-' || upper(substr(h, 9, 4))
FROM (SELECT "id" AS oid, md5("id" || random()::text || clock_timestamp()::text) AS h FROM "TicketOrder") AS g
WHERE "TicketOrder"."id" = g.oid AND "TicketOrder"."policyRef" IS NULL;

CREATE UNIQUE INDEX "TicketOrder_policyRef_key" ON "TicketOrder"("policyRef");
