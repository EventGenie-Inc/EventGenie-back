-- ─────────────────────────────────────────
--  EG-84, ROUND 1: every existing event gets its activity (data only)
--
--  The same values event-activity.sync.ts writes: the event's name, its live
--  days with their times and venue, cancelled or not, archived or not.
--
--  Safe to run again, any number of times: it adds what is missing, corrects
--  what differs and changes nothing else (custom activities, members and
--  money access are never touched). Running it once more after a deploy also
--  covers events the old server saved while the new one was starting.
-- ─────────────────────────────────────────

-- 1. One activity per event.
INSERT INTO "Activity" ("id", "tenantId", "kind", "title", "status", "eventId", "createdByUserId", "isArchived", "createdAt", "updatedAt", "updatedBy")
SELECT gen_random_uuid()::text, e."tenantId", 'EVENT', e."name",
       (CASE WHEN e."status" = 'CANCELLED' THEN 'CANCELLED' ELSE 'PLANNED' END)::"ActivityStatus",
       e."id", e."createdByUserId", e."isArchived", e."createdAt", CURRENT_TIMESTAMP, e."updatedBy"
FROM "Event" e
ON CONFLICT ("eventId") DO UPDATE
SET "title" = EXCLUDED."title", "status" = EXCLUDED."status", "isArchived" = EXCLUDED."isArchived", "updatedAt" = CURRENT_TIMESTAMP
WHERE ("Activity"."title", "Activity"."status", "Activity"."isArchived")
  IS DISTINCT FROM (EXCLUDED."title", EXCLUDED."status", EXCLUDED."isArchived");

-- 2. Its days: the event's live ones, and only those.
DELETE FROM "ActivityDay" ad USING "EventDay" d WHERE d."id" = ad."eventDayId" AND d."isArchived";

INSERT INTO "ActivityDay" ("id", "activityId", "eventDayId", "date", "allDay", "startTime", "endTime", "location", "isOnline")
SELECT gen_random_uuid()::text, a."id", d."id", d."date",
       d."startTime" IS NULL AND d."endTime" IS NULL, d."startTime", d."endTime",
       CASE WHEN d."locationType" = 'ONLINE' THEN NULL ELSE d."location" END,
       COALESCE(d."locationType" = 'ONLINE', false)
FROM "EventDay" d
JOIN "Activity" a ON a."eventId" = d."eventId"
WHERE NOT d."isArchived"
ON CONFLICT ("eventDayId") DO UPDATE
SET "date" = EXCLUDED."date", "allDay" = EXCLUDED."allDay", "startTime" = EXCLUDED."startTime",
    "endTime" = EXCLUDED."endTime", "location" = EXCLUDED."location", "isOnline" = EXCLUDED."isOnline";

-- 3. The first and last day.
UPDATE "Activity" a
SET "firstDate" = span."first", "lastDate" = span."last"
FROM (
  SELECT x."id", MIN(ad."date") AS "first", MAX(ad."date") AS "last"
  FROM "Activity" x LEFT JOIN "ActivityDay" ad ON ad."activityId" = x."id"
  WHERE x."kind" = 'EVENT'
  GROUP BY x."id"
) span
WHERE a."id" = span."id" AND (a."firstDate", a."lastDate") IS DISTINCT FROM (span."first", span."last");
