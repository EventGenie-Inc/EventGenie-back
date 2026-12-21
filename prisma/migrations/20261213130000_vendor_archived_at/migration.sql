-- Vendor fix round (2026-12-13): when a vendor space, service or product
-- was archived. Starts its images' 30 days (storage retention, rule 6).
-- Additive. Rows already archived are given the migration's time, so their
-- images get the full 30 days from now, never less.
ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "VendorService" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

UPDATE "VendorSpace" SET "archivedAt" = CURRENT_TIMESTAMP WHERE "isArchived" = true AND "archivedAt" IS NULL;
UPDATE "VendorService" SET "archivedAt" = CURRENT_TIMESTAMP WHERE "isArchived" = true AND "archivedAt" IS NULL;
UPDATE "Product" SET "archivedAt" = CURRENT_TIMESTAMP WHERE "isArchived" = true AND "archivedAt" IS NULL;
