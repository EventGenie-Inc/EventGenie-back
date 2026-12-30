-- ─────────────────────────────────────────
--  SPEED (EG-80, Round 3; docs/changelog/, eg-80-speed). Additive only: one
--  column, two indexes and two functions.
--
--  1. EventDayTicketCount.attendingCount: the guests attending the day, so
--     the public event page and checkout no longer count them
--     (attending-count.ts). Backfilled with the count the code made
--     (eventDayRepository.countAttendingByDay). A server on the release
--     before this one doesn't keep it; healDayCounts puts any row right
--     within 10 minutes of the deploy.
--  2. The door list, a page at a time, by the buyer's name in the order the
--     page shows (roster.repository.ts), and the guests invited to a day.
--     Prisma's schema can't say COLLATE and db:check-drift leaves only partial
--     indexes out, hence its WHERE: true of every row, and of every query.
--  3. Every change to the stock in one call (ticket-stock.repository.ts): the
--     same UPDATEs in the same order, without the server's round trips
--     between them, each of which kept every other buyer of the same ticket
--     type waiting.
-- ─────────────────────────────────────────

-- 1
ALTER TABLE "EventDayTicketCount" ADD COLUMN "attendingCount" INTEGER NOT NULL DEFAULT 0;

UPDATE "EventDayTicketCount" c SET "attendingCount" = (
  SELECT COUNT(*) FROM "Attendance" a
  JOIN "Invite" i ON i."id" = a."inviteId" AND i."isArchived" = false AND i."status" = 'ACCEPTED'
  JOIN "Guest" g ON g."id" = i."guestId" AND g."pendingApproval" = false AND g."source" IS NULL
  WHERE a."eventDayId" = c."eventDayId"
    AND NOT EXISTS (
      SELECT 1 FROM "TicketOrder" o
      WHERE o."guestId" = g."id"
        AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
        AND EXISTS (SELECT 1 FROM "IssuedTicket" t WHERE t."orderId" = o."id" AND t."status" = 'VALID')
    )
);

-- 2
CREATE INDEX "TicketOrder_eventId_door_order_idx" ON "TicketOrder"("eventId", "buyerName" COLLATE "und-x-icu", "createdAt", "id") WHERE "eventId" IS NOT NULL;
CREATE INDEX "InviteEventDay_eventDayId_idx" ON "InviteEventDay"("eventDayId");

-- 3
-- p_lines: [{ "type", "quantity", "allDays", "days": [ids] }], an order's items.
-- Holds them, or says what ran out ('type:<id>' or 'day:<id>'; the caller
-- rolls back). Types by id, then days by id.
CREATE FUNCTION "holdTicketStock"(p_event TEXT, p_lines JSONB) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT l->>'type' AS id, SUM((l->>'quantity')::int)::int AS n FROM jsonb_array_elements(p_lines) l GROUP BY 1 ORDER BY (l->>'type') COLLATE "C" LOOP
    UPDATE "Ticket" SET "heldCount" = "heldCount" + r.n
      WHERE "id" = r.id AND "isArchived" = false AND "status" = 'ACTIVE'
        AND "totalQuantity" IS NOT NULL AND "soldCount" + "heldCount" + r.n <= "totalQuantity";
    IF NOT FOUND THEN RETURN 'type:' || r.id; END IF;
  END LOOP;
  -- Archived days too: a ticket for every day is counted on them, so they are
  -- right if restored.
  FOR r IN
    SELECT c."eventDayId" AS id, (SELECT SUM((l->>'quantity')::int)::int FROM jsonb_array_elements(p_lines) l WHERE (l->>'allDays')::boolean OR l->'days' ? c."eventDayId") AS n
    FROM "EventDayTicketCount" c JOIN "EventDay" d ON d."id" = c."eventDayId" WHERE d."eventId" = p_event ORDER BY c."eventDayId" COLLATE "C"
  LOOP
    CONTINUE WHEN r.n IS NULL;
    UPDATE "EventDayTicketCount" c SET "heldCount" = c."heldCount" + r.n
      FROM "EventDay" d
      WHERE c."eventDayId" = r.id AND d."id" = c."eventDayId"
        AND (d."isArchived" OR d."capacity" IS NULL OR c."soldCount" + c."heldCount" + c."attendingCount" + r.n <= d."capacity");
    IF NOT FOUND THEN RETURN 'day:' || r.id; END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- Changes that always fit: p_sold and p_held are 1, 0 or -1 times the lines,
-- p_attending the guests who start or stop attending ({ dayId: change }). Each
-- day row once, whatever changes on it.
CREATE FUNCTION "moveTicketStock"(p_event TEXT, p_lines JSONB, p_sold INT, p_held INT, p_attending JSONB) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT l->>'type' AS id, SUM((l->>'quantity')::int)::int AS n FROM jsonb_array_elements(p_lines) l GROUP BY 1 ORDER BY (l->>'type') COLLATE "C" LOOP
    UPDATE "Ticket" SET "soldCount" = GREATEST("soldCount" + p_sold * r.n, 0), "heldCount" = GREATEST("heldCount" + p_held * r.n, 0) WHERE "id" = r.id;
  END LOOP;
  FOR r IN
    SELECT c."eventDayId" AS id, COALESCE((p_attending->>c."eventDayId")::int, 0) AS a,
      (SELECT COALESCE(SUM((l->>'quantity')::int), 0)::int FROM jsonb_array_elements(p_lines) l WHERE (l->>'allDays')::boolean OR l->'days' ? c."eventDayId") AS n
    FROM "EventDayTicketCount" c JOIN "EventDay" d ON d."id" = c."eventDayId" WHERE d."eventId" = p_event ORDER BY c."eventDayId" COLLATE "C"
  LOOP
    CONTINUE WHEN r.n = 0 AND r.a = 0;
    UPDATE "EventDayTicketCount" SET "soldCount" = GREATEST("soldCount" + p_sold * r.n, 0), "heldCount" = GREATEST("heldCount" + p_held * r.n, 0),
        "attendingCount" = GREATEST("attendingCount" + r.a, 0)
      WHERE "eventDayId" = r.id;
  END LOOP;
  RETURN TRUE;
END $$;
