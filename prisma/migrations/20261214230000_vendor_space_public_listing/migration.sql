-- Vendor admins, Levy's decisions (2026-12-14): the public listing.
-- Additive and guarded; safe to run twice.
--
-- area: the public location (suburb and city) marketplace search shows
-- instead of the street address. Backfilled from the address where it has
-- one: the comma-separated parts after the first (the street), leaving out
-- postcodes (digits only) and the country, the first two of what remains
-- ("12 Main Rd, Claremont, Cape Town, 7708, South Africa" -> "Claremont,
-- Cape Town"). The same rule as src/modules/vendor/vendor-area.util.ts.
-- Left null where nothing remains; only rows still without an area.
--
-- showEmail / showPhone / showWebsite: per-space switches for the public
-- listing's contact fields, all off by default.

ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "area" TEXT;
ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "showEmail" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "showPhone" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "showWebsite" BOOLEAN NOT NULL DEFAULT false;

-- area backfill
UPDATE "VendorSpace" AS s
SET "area" = derived.area
FROM (
  SELECT v."id",
         NULLIF(array_to_string((ARRAY(
           SELECT btrim(t.part)
           FROM unnest(string_to_array(v."address", ',')) WITH ORDINALITY AS t(part, n)
           WHERE t.n > 1
             AND btrim(t.part) <> ''
             AND btrim(t.part) !~ '^[0-9]+$'
             AND lower(btrim(t.part)) NOT IN ('south africa', 'za', 'rsa')
           ORDER BY t.n
         ))[1:2], ', '), '') AS area
  FROM "VendorSpace" AS v
  WHERE v."address" IS NOT NULL AND v."area" IS NULL
) AS derived
WHERE s."id" = derived."id" AND derived.area IS NOT NULL;
