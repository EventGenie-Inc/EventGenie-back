-- Vendor admins (2026-12-14): a team invitation to EVENT_VENDOR names the
-- vendor spaces the person is linked to on acceptance (VendorSpaceUser).
-- Additive and guarded: existing invitations get an empty list.
ALTER TABLE "TeamInvite" ADD COLUMN IF NOT EXISTS "vendorSpaceIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
