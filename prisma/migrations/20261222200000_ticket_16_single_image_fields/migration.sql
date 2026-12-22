-- Ticket 16, Round 4: one image per vendor space, service and product
-- (Levy), in single text columns as Event.coverImageUrl/coverImagePublicId
-- already are.
--
-- Additive: imageUrl and imagePublicId (nullable) on VendorSpace,
-- VendorService and Product, filled from the first item of each list. The
-- old list columns (imageUrls, imagePublicIds) stay, unused by the code, to
-- be dropped in a later clean-up with maxGuestsPerEvent and the priority
-- columns.
--
-- The first public id is taken only when the two lists are the same length,
-- so a URL is never paired with another image's id: an older product whose
-- imageUrls predate imagePublicIds (links with no public id) keeps its first
-- link with no public id, like a pasted cover link.
--
-- IMAGES BEYOND THE FIRST are retired exactly as a removed image is
-- (vendor-images.service.ts's applyImage, storedFileService.requestDeletion):
-- the StoredFile of each one, this kind, this organisation and this space,
-- still kept (SIGNED, UPLOADED or ATTACHED), marked DELETE_REQUESTED; the
-- storage worker deletes the Cloudinary file on its own schedule. A file
-- some record now keeps is never touched. An image with no StoredFile row
-- (a legacy product link) is not one of our files: nothing to delete.
--
-- One transaction (prisma migrate deploy), so the backfill and the
-- retirement land together.

-- AlterTable
ALTER TABLE "VendorSpace" ADD COLUMN "imageUrl" TEXT, ADD COLUMN "imagePublicId" TEXT;
ALTER TABLE "VendorService" ADD COLUMN "imageUrl" TEXT, ADD COLUMN "imagePublicId" TEXT;
ALTER TABLE "Product" ADD COLUMN "imageUrl" TEXT, ADD COLUMN "imagePublicId" TEXT;

-- Backfill: the first item of each list.
UPDATE "VendorSpace"
SET "imageUrl" = "imageUrls"[1],
    "imagePublicId" = CASE WHEN cardinality("imageUrls") = cardinality("imagePublicIds") THEN "imagePublicIds"[1] END
WHERE cardinality("imageUrls") > 0;

UPDATE "VendorService"
SET "imageUrl" = "imageUrls"[1],
    "imagePublicId" = CASE WHEN cardinality("imageUrls") = cardinality("imagePublicIds") THEN "imagePublicIds"[1] END
WHERE cardinality("imageUrls") > 0;

UPDATE "Product"
SET "imageUrl" = "imageUrls"[1],
    "imagePublicId" = CASE WHEN cardinality("imageUrls") = cardinality("imagePublicIds") THEN "imagePublicIds"[1] END
WHERE cardinality("imageUrls") > 0;

-- Retire every other image's file.
WITH extras AS (
  SELECT 'VENDOR_SPACE'::"StoredFileKind" AS kind, s."tenantId" AS tenant_id, s."id" AS space_id, p.public_id
  FROM "VendorSpace" s
  CROSS JOIN LATERAL unnest(s."imagePublicIds") AS p(public_id)
  WHERE p.public_id IS DISTINCT FROM s."imagePublicId"
  UNION ALL
  SELECT 'VENDOR_SERVICE'::"StoredFileKind", sp."tenantId", sp."id", p.public_id
  FROM "VendorService" v
  JOIN "VendorSpace" sp ON sp."id" = v."vendorSpaceId"
  CROSS JOIN LATERAL unnest(v."imagePublicIds") AS p(public_id)
  WHERE p.public_id IS DISTINCT FROM v."imagePublicId"
  UNION ALL
  SELECT 'VENDOR_PRODUCT'::"StoredFileKind", sp."tenantId", sp."id", p.public_id
  FROM "Product" r
  JOIN "VendorService" v ON v."id" = r."vendorServiceId"
  JOIN "VendorSpace" sp ON sp."id" = v."vendorSpaceId"
  CROSS JOIN LATERAL unnest(r."imagePublicIds") AS p(public_id)
  WHERE p.public_id IS DISTINCT FROM r."imagePublicId"
)
UPDATE "StoredFile" f
SET "status" = 'DELETE_REQUESTED',
    "deleteRequestedAt" = (now() AT TIME ZONE 'UTC'),
    "nextDeleteAttemptAt" = NULL,
    "updatedAt" = (now() AT TIME ZONE 'UTC')
FROM extras e
WHERE f."publicId" = e.public_id
  AND f."kind" = e.kind
  AND f."tenantId" = e.tenant_id
  AND f."vendorSpaceId" = e.space_id
  AND f."status" IN ('SIGNED', 'UPLOADED', 'ATTACHED')
  AND NOT EXISTS (SELECT 1 FROM "VendorSpace" k WHERE k."imagePublicId" = f."publicId")
  AND NOT EXISTS (SELECT 1 FROM "VendorService" k WHERE k."imagePublicId" = f."publicId")
  AND NOT EXISTS (SELECT 1 FROM "Product" k WHERE k."imagePublicId" = f."publicId");
