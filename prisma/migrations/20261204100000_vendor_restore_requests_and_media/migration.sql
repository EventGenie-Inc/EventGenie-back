-- Compatibility migration: 202611281_vendor_restore_requests_and_media
-- already created the restore table/enums in some environments. Make this
-- migration additive and safe for both that older shape and a fresh database.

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
  "message" TEXT,
  "rejectionReason" TEXT,
  "resolutionNote" TEXT,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VendorRestoreRequest_pkey" PRIMARY KEY ("id")
);

-- Existing databases used `message`; current Prisma schema uses `requestMessage`.
-- Keep database compatibility by renaming the existing column and expose the
-- same request text through the current schema name.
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
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'VendorRestoreRequest' AND column_name = 'requestMessage'
  ) THEN
    ALTER TABLE "VendorRestoreRequest" ADD COLUMN "requestMessage" TEXT;
  END IF;
END $$;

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

ALTER TABLE "VendorSpace" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "VendorService" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "imagePublicIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "StoredFile" ADD COLUMN IF NOT EXISTS "vendorSpaceId" TEXT, ADD COLUMN IF NOT EXISTS "vendorServiceId" TEXT, ADD COLUMN IF NOT EXISTS "productId" TEXT, ADD COLUMN IF NOT EXISTS "vendorDraftId" TEXT;
CREATE INDEX IF NOT EXISTS "StoredFile_vendorSpaceId_idx" ON "StoredFile"("vendorSpaceId");
CREATE INDEX IF NOT EXISTS "StoredFile_vendorServiceId_idx" ON "StoredFile"("vendorServiceId");
CREATE INDEX IF NOT EXISTS "StoredFile_productId_idx" ON "StoredFile"("productId");
CREATE INDEX IF NOT EXISTS "StoredFile_vendorDraftId_idx" ON "StoredFile"("vendorDraftId");
