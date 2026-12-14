import { type VendorCategory } from '@prisma/client';

// ── Vendor Space ──────────────────────────

export interface CreateVendorSpaceDto {
  name: string;
  description?: string;
  email: string;
  phoneNumber?: string;
  website?: string;
  address?: string;
  latitude: number;
  longitude: number;
  tenantId?: string;
  // Both or neither (vendor-images.service.ts): the listing's images.
  imageUrls?: string[];
  imagePublicIds?: string[];
}

export interface UpdateVendorSpaceDto {
  name?: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  website?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  isVerified?: boolean;
  isActive?: boolean;
  imageUrls?: string[];
  imagePublicIds?: string[];
}

// ── Vendor Service ────────────────────────

export interface CreateVendorServiceDto {
  name: string;
  category: VendorCategory;
  description?: string;
  operatingDays?: string;
  operatingHours?: string;
  imageUrls?: string[];
  imagePublicIds?: string[];
}

export interface UpdateVendorServiceDto {
  name?: string;
  category?: VendorCategory;
  description?: string;
  operatingDays?: string;
  operatingHours?: string;
  imageUrls?: string[];
  imagePublicIds?: string[];
}

// ── Product ───────────────────────────────

export interface CreateProductDto {
  name: string;
  description?: string;
  price?: number;
  currency?: string;
  imageUrls?: string[];
  imagePublicIds?: string[];
}

export interface UpdateProductDto {
  name?: string;
  description?: string;
  price?: number;
  currency?: string;
  imageUrls?: string[];
  imagePublicIds?: string[];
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
  // 422, images that don't make a valid set (arrays, pairs, duplicates, links).
  MEDIA_INVALID: 'VENDOR_MEDIA_INVALID',
  // 422, more than VENDOR_MEDIA_MAX_IMAGES.
  MEDIA_TOO_MANY: 'VENDOR_MEDIA_TOO_MANY',
  // 422, an image over VENDOR_MEDIA_MAX_BYTES (requested for deletion).
  MEDIA_TOO_LARGE: 'VENDOR_MEDIA_TOO_LARGE',
  // 422, a restore request's or a decision's text.
  RESTORE_REQUEST_INVALID: 'VENDOR_RESTORE_REQUEST_INVALID',
  // 404, no such restore request (or no pending one to cancel).
  RESTORE_REQUEST_NOT_FOUND: 'VENDOR_RESTORE_REQUEST_NOT_FOUND',
  // 409, approving or rejecting a request already decided or cancelled.
  RESTORE_REQUEST_ALREADY_RESOLVED: 'VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED',
} as const;

// A restore request's message, a rejection's reason, an approval's note.
export const RESTORE_REQUEST_TEXT_MAX_LENGTH = 500;