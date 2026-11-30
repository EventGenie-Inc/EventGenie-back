-- ─────────────────────────────────────────
--  DESIGN ENGINE CLEAN-UP (tech debt after EG-64). NOT ADDITIVE: an
--  exception to "migrations are additive only", approved for this one
--  migration. Deployed on its own, AFTER the code that no longer reads
--  any of this (chore/design-cleanup), and only once
--  scripts/sql/design-cleanup-check.sql has been run on the environment.
--
--  1. Deletes every InvitationDesign of kind TEMPLATE (the retired template
--     engine's), live and archived. A TEMPLATE design never has a file: its
--     CHECK has kept imageUrl, cloudinaryPublicId and pngStoredFileId empty,
--     and every template save wrote storedFileId null. The guard below makes
--     sure: if any TEMPLATE row names a StoredFile, the migration stops
--     before changing anything.
--  2. Drops the template columns: templateId, templateVersion, overrides.
--  3. Rewrites the kind CHECK without them (UPLOAD and CANVAS only).
--  4. Recreates the InvitationDesignKind enum without TEMPLATE, the safe way
--     for a Postgres enum (a value can't be dropped): rename the old type,
--     create the new one, move the column onto it, drop the old type.
--  5. Drops dragDropBuilder (a plan setting nothing ever used) from
--     SubscriptionTierConfig and CustomTier.
--
--  One transaction: Postgres runs this script as one (Prisma sends it as a
--  single multi-statement query), so a failure anywhere, the guard
--  included, leaves the database exactly as it was.
-- ─────────────────────────────────────────

-- 1. The guard, then the TEMPLATE rows.
DO $$
DECLARE
    with_files INTEGER;
BEGIN
    SELECT count(*) INTO with_files
    FROM "InvitationDesign"
    WHERE "kind"::text = 'TEMPLATE'
      AND ("storedFileId" IS NOT NULL OR "pngStoredFileId" IS NOT NULL);
    IF with_files > 0 THEN
        RAISE EXCEPTION 'design clean-up: % TEMPLATE design(s) name a StoredFile. Nothing was changed. Run scripts/sql/design-cleanup-check.sql and report before applying this.', with_files;
    END IF;
END $$;

DELETE FROM "InvitationDesign" WHERE "kind"::text = 'TEMPLATE';

-- 2 and 3. The CHECK names the template columns, so it goes first, and comes
-- back (below) once the column is on the new type.
ALTER TABLE "InvitationDesign" DROP CONSTRAINT "InvitationDesign_kind_fields_check";

ALTER TABLE "InvitationDesign"
    DROP COLUMN "templateId",
    DROP COLUMN "templateVersion",
    DROP COLUMN "overrides";

-- 4. The enum, without TEMPLATE.
ALTER TYPE "InvitationDesignKind" RENAME TO "InvitationDesignKind_old";
CREATE TYPE "InvitationDesignKind" AS ENUM ('UPLOAD', 'CANVAS');
ALTER TABLE "InvitationDesign"
    ALTER COLUMN "kind" TYPE "InvitationDesignKind" USING ("kind"::text::"InvitationDesignKind");
DROP TYPE "InvitationDesignKind_old";

-- 3. Each kind carries only its own columns (see 20261126090000_canvas_designs
-- for why pngStoredFileId and storedFileId aren't required).
ALTER TABLE "InvitationDesign" ADD CONSTRAINT "InvitationDesign_kind_fields_check" CHECK (
  (
    "kind"::text = 'UPLOAD'
    AND "imageUrl" IS NOT NULL AND "cloudinaryPublicId" IS NOT NULL
    AND "width" IS NOT NULL AND "width" > 0
    AND "height" IS NOT NULL AND "height" > 0
    AND "document" IS NULL AND "documentVersion" IS NULL AND "format" IS NULL
    AND "svgMarkup" IS NULL AND "pngStoredFileId" IS NULL
    AND "envelopeColor" IS NULL AND "sealColor" IS NULL AND "hasRsvpButton" IS NULL
  )
  OR
  (
    "kind"::text = 'CANVAS'
    AND "document" IS NOT NULL
    AND "documentVersion" IS NOT NULL AND "documentVersion" > 0
    AND "format" IN ('4:5', '9:16')
    AND "svgMarkup" IS NOT NULL
    AND "envelopeColor" ~ '^#[0-9A-Fa-f]{6}$'
    AND "sealColor" ~ '^#[0-9A-Fa-f]{6}$'
    AND "altText" IS NOT NULL
    AND "hasRsvpButton" IS NOT NULL
    AND "imageUrl" IS NULL AND "cloudinaryPublicId" IS NULL AND "storedFileId" IS NULL
    AND "width" IS NULL AND "height" IS NULL
  )
);

-- 5. The unused plan setting.
ALTER TABLE "SubscriptionTierConfig" DROP COLUMN "dragDropBuilder";
ALTER TABLE "CustomTier" DROP COLUMN "dragDropBuilder";
