-- ─────────────────────────────────────────
--  TICKET 21, ROUND 1: the vendor's public page (additive only)
--
--  1. A plan setting, vendorPublicPage, on every standard tier and custom
--     tier (Levy, 24 Dec): on for Elevate, off for Free, Spark and
--     Celebrate; off on every existing custom tier (it waits for the super
--     admin). A custom tier made later starts off (the column default).
--  2. VendorSpace.publicPageEnabled (false for every space: no page is on
--     until its organisation switches it on) and VendorSpace.pageSlug (null:
--     a name is suggested on first switch-on), unique.
--  3. VendorPageSlugHistory: a page's earlier names, each unique, so an old
--     address leads to the current one and no other space can take it.
--  The slug's shape is also held by the database (CHECK): lowercase letters,
--  digits and single hyphens, 3 to 60 characters (vendor-page-slug.util.ts).
-- ─────────────────────────────────────────

-- 1. The plan setting
ALTER TABLE "SubscriptionTierConfig" ADD COLUMN "vendorPublicPage" BOOLEAN NOT NULL DEFAULT false;
UPDATE "SubscriptionTierConfig" SET "vendorPublicPage" = true WHERE "tier" = 'ELEVATE';

ALTER TABLE "CustomTier" ADD COLUMN "vendorPublicPage" BOOLEAN NOT NULL DEFAULT false;

-- 2. The space's page
ALTER TABLE "VendorSpace" ADD COLUMN "publicPageEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "VendorSpace" ADD COLUMN "pageSlug" TEXT;

CREATE UNIQUE INDEX "VendorSpace_pageSlug_key" ON "VendorSpace"("pageSlug");

ALTER TABLE "VendorSpace" ADD CONSTRAINT "VendorSpace_pageSlug_shape"
  CHECK ("pageSlug" IS NULL OR ("pageSlug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("pageSlug") BETWEEN 3 AND 60));

-- 3. Earlier names
CREATE TABLE "VendorPageSlugHistory" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "vendorSpaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "VendorPageSlugHistory_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "VendorPageSlugHistory_slug_shape"
      CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") BETWEEN 3 AND 60)
);

CREATE UNIQUE INDEX "VendorPageSlugHistory_slug_key" ON "VendorPageSlugHistory"("slug");
CREATE INDEX "VendorPageSlugHistory_vendorSpaceId_idx" ON "VendorPageSlugHistory"("vendorSpaceId");

ALTER TABLE "VendorPageSlugHistory" ADD CONSTRAINT "VendorPageSlugHistory_vendorSpaceId_fkey" FOREIGN KEY ("vendorSpaceId") REFERENCES "VendorSpace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
