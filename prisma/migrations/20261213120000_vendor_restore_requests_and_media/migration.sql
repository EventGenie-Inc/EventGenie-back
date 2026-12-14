-- Vendor restore requests and vendor images. Vendor fix round, step 2b
-- (2026-12-14, Levy's decision of 2026-12-13: the repository is the only
-- truth for every database).
--
-- Replaces `20261204100000_vendor_restore_requests_and_media` (feature branch
-- only, never on dev's or main's code), re-dated after dev's newest committed
-- migration so the history reads in the order it ran. Dev already has all of
-- it from two hand runs (`20261128100000_…`, uncommitted, and the
-- `20261204100000_…` row); both rows are removed by
-- scripts/dev-remove-uncommitted-migration-rows.ts, which only Levy runs.
--
-- Every statement is guarded, so this is safe on:
--   - a fresh database (creates everything);
--   - dev, which already has every object (changes nothing except, if still
--     missing, Product.imageUrls' default, which dev already has);
--   - a database still holding the first hand-made shape, where the request
--     text column was `message` (renamed, rows kept).
-- Running it twice changes nothing the second time.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'VendorRestoreRequestStatus') THEN
    CREATE TYPE "VendorRestoreRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
  END IF;
END $$;

ALTER TYPE "StoredFileKind" ADD VALUE IF NOT EXISTS 'VENDOR_SPACE';
ALTER TYPE "StoredFileKind" ADD VALUE IF NOT EXISTS 'VENDOR_SERVICE';
ALTER TYPE "StoredFileKind" ADD VALUE IF NOT EXISTS 'VENDOR_PRODUCT';

CREATE TABLE IF NOT EXISTS "VendorRestoreRequest" (
  "id" TEXT NOT NULL,
  "vendorSpaceId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "requestedById" TEXT NOT NULL,
  "status" "VendorRestoreRequestStatus" NOT NULL DEFAULT 'PENDING',
  "requestMessage" TEXT,
  "rejectionReason" TEXT,
  "resolutionNote" TEXT,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VendorRestoreRequest_pkey" PRIMARY KEY ("id")
);

-- Only where the first hand-made table exists: its request text column was
-- `message`. Rename it (rows kept). A database created above skips this.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'VendorRestoreRequest' AND column_name = 'message'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'VendorRestoreRequest' AND column_name = 'requestMessage'
  ) THEN
    ALTER TABLE "VendorRestoreRequest" RENAME COLUMN "message" TO "requestMessage";
  END IF;
END $$;

ALTER TABLE "VendorRestoreRequest" ADD COLUMN IF NOT EXISTS "requestMessage" TEXT;
ALTER TABLE "VendorRestoreRequest" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "VendorRestoreRequest" ADD COLUMN IF NOT EXISTS "resolutionNote" TEXT;
ALTER TABLE "VendorRestoreRequest" ADD COLUMN IF NOT EXISTS "resolvedById" TEXT;
ALTER TABLE "VendorRestoreRequest" ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "VendorRestoreRequest_tenantId_status_createdAt_idx"
  ON "VendorRestoreRequest"("tenantId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "VendorRestoreRequest_vendorSpaceId_status_idx"
  ON "VendorRestoreRequest"("vendorSpaceId", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorRestoreRequest_vendorSpaceId_fkey') THEN
    ALTER TABLE "VendorRestoreRequest" ADD CONSTRAINT "VendorRestoreRequest_vendorSpaceId_fkey"
      FOREIGN KEY ("vendorSpaceId") REFERENCES "VendorSpace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorRestoreRequest_tenantId_fkey') THEN
    ALTER TABLE "VendorRestoreRequest" ADD CONSTRAINT "VendorRestoreRequest_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorRestoreRequest_requestedById_fkey') THEN
    ALTER TABLE "VendorRestoreRequest" ADD CONSTRAINT "VendorRestoreRequest_requestedById_fkey"
      FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorRestoreRequest_resolvedById_fkey') THEN
    ALTER TABLE "VendorRestoreRequest" ADD CONSTRAINT "VendorRestoreRequest_resolvedById_fkey"
      FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Images on spaces, services and products.
ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "VendorService" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- Product.imageUrls is older (20260801103633) and had no default; dev has had
-- one since the hand run. The repository now matches dev.
ALTER TABLE "Product" ALTER COLUMN "imageUrls" SET DEFAULT ARRAY[]::TEXT[];

-- Which vendor space, service or product an upload belongs to (no foreign
-- keys, like StoredFile's other owner columns). vendorDraftId is unused by
-- the code; kept because dev has it (see the fix round's changelog).
ALTER TABLE "StoredFile" ADD COLUMN IF NOT EXISTS "vendorSpaceId" TEXT, ADD COLUMN IF NOT EXISTS "vendorServiceId" TEXT, ADD COLUMN IF NOT EXISTS "productId" TEXT, ADD COLUMN IF NOT EXISTS "vendorDraftId" TEXT;
CREATE INDEX IF NOT EXISTS "StoredFile_vendorSpaceId_idx" ON "StoredFile"("vendorSpaceId");
CREATE INDEX IF NOT EXISTS "StoredFile_vendorServiceId_idx" ON "StoredFile"("vendorServiceId");
CREATE INDEX IF NOT EXISTS "StoredFile_vendorDraftId_idx" ON "StoredFile"("vendorDraftId");
CREATE INDEX IF NOT EXISTS "StoredFile_productId_idx" ON "StoredFile"("productId");
