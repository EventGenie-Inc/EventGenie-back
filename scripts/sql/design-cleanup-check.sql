-- ─────────────────────────────────────────
--  DESIGN CLEAN-UP — READ-ONLY CHECK, before merging or deploying
--  chore/design-cleanup-migration (20261130090000_design_cleanup)
--
--  Run on EACH environment (dev, staging, production) before the migration
--  goes there, and keep the output. Writes nothing: one READ ONLY
--  transaction, ending in ROLLBACK.
--
--    psql "$DATABASE_URL" -f scripts/sql/design-cleanup-check.sql
--
--  Run it BEFORE the migration: afterwards the TEMPLATE value and the
--  columns it reads are gone, and it fails.
--
--  1. TEMPLATE designs, live and archived: what the migration deletes.
--  2. Any StoredFile a TEMPLATE design names: what would stop the migration.
--  3. dragDropBuilder on each standard tier and custom tier: what it drops.
--
--  EXPECTED
--  1. Production and staging: 0 live, 0 archived (invitationDesigns has been
--     switched off there, so nobody could make one). Dev: any number (test
--     designs from before EG-64); they are deleted.
--  2. 0 rows, on every environment. A TEMPLATE save always wrote
--     storedFileId null, and the CHECK has kept pngStoredFileId null. ANY row
--     here: don't apply the migration (its guard would refuse it anyway,
--     changing nothing); send the output.
--  3. Informational: nothing has read these since chore/design-cleanup, so
--     whatever they hold is dropped. Expect the seed's values on the standard
--     tiers (SPARK false, CELEBRATE false, ELEVATE true) unless a super
--     admin changed them, and false on every custom tier.
-- ─────────────────────────────────────────

BEGIN READ ONLY;

-- 1. TEMPLATE designs.
SELECT
  count(*) FILTER (WHERE NOT "isArchived") AS template_live,
  count(*) FILTER (WHERE "isArchived")     AS template_archived,
  count(*)                                 AS template_total
FROM "InvitationDesign"
WHERE "kind" = 'TEMPLATE';

-- 2. Any StoredFile a TEMPLATE design names (expected: no rows).
SELECT
  d."id"            AS design_id,
  d."eventId"       AS event_id,
  d."isArchived"    AS design_archived,
  f."id"            AS stored_file_id,
  f."kind"          AS file_kind,
  f."status"        AS file_status,
  CASE WHEN f."id" = d."storedFileId" THEN 'storedFileId' ELSE 'pngStoredFileId' END AS named_by
FROM "InvitationDesign" d
JOIN "StoredFile" f ON f."id" IN (d."storedFileId", d."pngStoredFileId")
WHERE d."kind" = 'TEMPLATE'
ORDER BY d."eventId", d."id";

-- 2b. The same as one number, and any TEMPLATE row naming a file id that no
-- longer exists (expected: 0 and 0).
SELECT
  count(*) FILTER (WHERE "storedFileId" IS NOT NULL OR "pngStoredFileId" IS NOT NULL) AS template_rows_naming_a_file,
  count(*) FILTER (
    WHERE ("storedFileId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "StoredFile" f WHERE f."id" = d."storedFileId"))
       OR ("pngStoredFileId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "StoredFile" f WHERE f."id" = d."pngStoredFileId"))
  ) AS template_rows_naming_a_missing_file
FROM "InvitationDesign" d
WHERE d."kind" = 'TEMPLATE';

-- 3. dragDropBuilder values.
SELECT 'standard' AS source, "tier"::text AS tier, "dragDropBuilder"
FROM "SubscriptionTierConfig"
UNION ALL
SELECT 'custom', "name", "dragDropBuilder"
FROM "CustomTier"
ORDER BY 1 DESC, 2;

SELECT
  (SELECT count(*) FROM "SubscriptionTierConfig" WHERE "dragDropBuilder") AS standard_tiers_true,
  (SELECT count(*) FROM "CustomTier" WHERE "dragDropBuilder")             AS custom_tiers_true;

ROLLBACK;
