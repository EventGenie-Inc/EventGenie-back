-- Ticket 16, Round 11 (Levy, 24 Dec): a service is the offer and takes no
-- picture; a product is an item under it and has a gallery of up to 20
-- pictures, in an order the vendor sets, the first being its cover.
--
-- Additive: the ProductImage table (one row per picture, its position in
-- the product's order), indexed on (productId, position).
--
-- BACKFILL: each product's single image (Product.imageUrl, with its
-- imagePublicId; Round 4) copied in at position 0, archived products
-- included (their pictures still count down to storage retention's 30
-- days). An older product's link with no public id is copied with none, as
-- Round 4 kept it. A product whose imageUrl is empty has nothing to show and
-- gets no row. A product that already has rows is skipped, so running this
-- again copies nothing twice.
--
-- SERVICE IMAGES RETIRED, as Round 4 retired the extras (the stored-file
-- path, storedFileService.requestDeletion's statuses): every VENDOR_SERVICE
-- StoredFile still kept (SIGNED, UPLOADED or ATTACHED) is marked
-- DELETE_REQUESTED; the storage worker deletes the Cloudinary file on its
-- own schedule. Unsaved service uploads go too: nothing can save one now. A
-- file some product or space now shows is never touched. A service link
-- with no StoredFile row is not one of our files: nothing to delete.
--
-- The old columns (VendorService.imageUrl and imagePublicId, Product's
-- imageUrl and imagePublicId, and the older lists) stay, unused by the
-- code, and are dropped in the later clean-up.
--
-- One transaction (prisma migrate deploy), so the table, the backfill and
-- the retirement land together.

-- CreateTable
CREATE TABLE "ProductImage" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "publicId" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductImage_productId_position_idx" ON "ProductImage"("productId", "position");

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: each product's single image at position 0.
INSERT INTO "ProductImage" ("id", "productId", "url", "publicId", "position", "createdAt")
SELECT 'pimg_' || replace(gen_random_uuid()::text, '-', ''), p."id", p."imageUrl", p."imagePublicId", 0, (now() AT TIME ZONE 'UTC')
FROM "Product" p
WHERE p."imageUrl" IS NOT NULL AND p."imageUrl" <> ''
  AND NOT EXISTS (SELECT 1 FROM "ProductImage" i WHERE i."productId" = p."id");

-- Retire every service image's file (and every unsaved service upload).
UPDATE "StoredFile" f
SET "status" = 'DELETE_REQUESTED',
    "deleteRequestedAt" = (now() AT TIME ZONE 'UTC'),
    "nextDeleteAttemptAt" = NULL,
    "updatedAt" = (now() AT TIME ZONE 'UTC')
WHERE f."kind" = 'VENDOR_SERVICE'
  AND f."status" IN ('SIGNED', 'UPLOADED', 'ATTACHED')
  AND NOT EXISTS (SELECT 1 FROM "ProductImage" k WHERE k."publicId" = f."publicId")
  AND NOT EXISTS (SELECT 1 FROM "VendorSpace" k WHERE k."imagePublicId" = f."publicId");
