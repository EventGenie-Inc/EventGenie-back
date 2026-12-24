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
  // No image (Ticket 16, Round 11; Levy, 24 Dec): a service takes no
  // picture. imageUrl, imagePublicId and the old lists are ignored like any
  // unknown key.
}

export interface UpdateVendorServiceDto {
  name?: string;
  category?: VendorCategory;
  description?: string;
  operatingSchedule?: OperatingSchedule | null;
}

// ── Product ───────────────────────────────

// A product's gallery (Ticket 16, Round 11): images, the whole ordered list
// (at most 20), each { url, publicId } from the vendor upload flow; a
// picture already on the product is kept by sending it back. Left out on an
// update: the gallery is kept. The old single imageUrl and imagePublicId
// (and the older lists) are refused (vendor-images.service.ts's
// planProductImages).
export interface ProductImageInput {
  url: string;
  publicId: string | null;
}

export interface CreateProductDto {
  name: string;
  description?: string;
  price?: number;
  currency?: string;
  images?: ProductImageInput[];
}

export interface UpdateProductDto {
  name?: string;
  description?: string;
  price?: number;
  currency?: string;
  images?: ProductImageInput[];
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
  // (imageUrls, imagePublicIds; one image since Ticket 16, Round 4). On a
  // product (Ticket 16, Round 11): images that isn't a list of
  // { url, publicId }, a picture twice, or the old single imageUrl or
  // imagePublicId (a product has a gallery).
  MEDIA_INVALID: 'VENDOR_MEDIA_INVALID',
  // 422, a product's gallery over PRODUCT_IMAGE_LIMIT (20) pictures.
  MEDIA_LIMIT: 'VENDOR_MEDIA_LIMIT',
  // 409, a product's gallery changed by another save between this save's
  // checks and its write; nothing saved (reload and save again).
  MEDIA_CHANGED: 'VENDOR_MEDIA_CHANGED',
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
