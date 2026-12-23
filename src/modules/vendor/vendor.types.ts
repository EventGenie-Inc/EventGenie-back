import { type VendorCategory } from '@prisma/client';
import type { OperatingSchedule } from './vendor-service-schedule.util.js';

// ── Vendor Space ──────────────────────────

export interface CreateVendorSpaceDto {
  name: string;
  description?: string;
  email: string;
  phoneNumber?: string;
  website?: string | null;
  address?: string;
  latitude: number;
  longitude: number;
  tenantId?: string;
  // The public listing (Levy, 2026-12-14): the area search shows (blank =
  // derived from the address), and the contact switches. Checked in
  // vendor.service.ts (vendor-area.util.ts) before they reach the repository.
  area?: string | null;
  showEmail?: boolean;
  showPhone?: boolean;
  showWebsite?: boolean;
  // Both or neither (vendor-images.service.ts): the listing's ONE image
  // (Ticket 16, Round 4); both null removes it.
  imageUrl?: string | null;
  imagePublicId?: string | null;
}

export interface UpdateVendorSpaceDto {
  name?: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  website?: string | null;
  address?: string;
  latitude?: number;
  longitude?: number;
  isVerified?: boolean;
  isActive?: boolean;
  // The public listing (Levy, 2026-12-14): the area search shows (blank =
  // derived from the address), and the contact switches. Checked in
  // vendor.service.ts (vendor-area.util.ts) before they reach the repository.
  area?: string | null;
  showEmail?: boolean;
  showPhone?: boolean;
  showWebsite?: boolean;
  imageUrl?: string | null;
  imagePublicId?: string | null;
}

// ── Vendor Service ────────────────────────

export interface CreateVendorServiceDto {
  name: string;
  category: VendorCategory;
  description?: string;
  // The hours (Ticket 16, Round 8): checked by parseOperatingSchedule
  // (vendor-service-schedule.util.ts) before they reach the repository;
  // null clears them, left out keeps them. The old operatingDays and
  // operatingHours are ignored like any unknown key.
  operatingSchedule?: OperatingSchedule | null;
  imageUrl?: string | null;
  imagePublicId?: string | null;
}

export interface UpdateVendorServiceDto {
  name?: string;
  category?: VendorCategory;
  description?: string;
  operatingSchedule?: OperatingSchedule | null;
  imageUrl?: string | null;
  imagePublicId?: string | null;
}

// ── Product ───────────────────────────────

export interface CreateProductDto {
  name: string;
  description?: string;
  price?: number;
  currency?: string;
  imageUrl?: string | null;
  imagePublicId?: string | null;
}

export interface UpdateProductDto {
  name?: string;
  description?: string;
  price?: number;
  currency?: string;
  imageUrl?: string | null;
  imagePublicId?: string | null;
  isAvailable?: boolean;
}
// ── Error codes ───────────────────────────
// Vendor 404s carry no code, like every other vendor 404 (getSpaceById and
// requireVendorSpaceOwner): "not found" and "not yours" are one answer.
export const VENDOR_ERROR_CODES = {
  // 403, the plan's active vendor-space limit: creating or restoring a space.
  SPACE_LIMIT_REACHED: 'VENDOR_SPACE_LIMIT_REACHED',
  // 409, restoring a space that isn't archived.
  SPACE_NOT_ARCHIVED: 'VENDOR_SPACE_NOT_ARCHIVED',
  // 422, a vendor image signature or save while vendors are switched off.
  UPLOADS_UNAVAILABLE: 'VENDOR_UPLOADS_UNAVAILABLE',
  // 422, a vendor image signature missing what it needs (a space, a service).
  UPLOAD_INVALID: 'VENDOR_UPLOAD_INVALID',
  // 422, an image that isn't valid: imageUrl without imagePublicId (or the
  // other way round), a link that isn't the upload's own, or the old lists
  // (imageUrls, imagePublicIds; one image since Ticket 16, Round 4).
  MEDIA_INVALID: 'VENDOR_MEDIA_INVALID',
  // 422, an image over VENDOR_MEDIA_MAX_BYTES (requested for deletion).
  MEDIA_TOO_LARGE: 'VENDOR_MEDIA_TOO_LARGE',
  // 403, inviting a vendor admin (or resending the invitation) on a plan
  // without the vendor marketplace; the shared plan wording.
  MARKETPLACE_UNAVAILABLE: 'VENDOR_MARKETPLACE_UNAVAILABLE',
  // 422, a service's operatingSchedule that isn't valid (a day that isn't
  // MONDAY to SUNDAY, a day twice, a time that isn't HH:MM, open not before
  // close, more than 7 days): vendor-service-schedule.util.ts.
  SCHEDULE_INVALID: 'VENDOR_SCHEDULE_INVALID',
} as const;
