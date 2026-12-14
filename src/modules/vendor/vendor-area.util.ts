import { HttpError } from '../../shared/errors/http-error.js';

// ─────────────────────────────────────────
//  A VENDOR SPACE'S PUBLIC AREA (vendor admins, Levy 2026-12-14)
//
//  Marketplace search shows an area (suburb and city), never the street
//  address. deriveVendorArea fills it from the address where possible: the
//  comma-separated parts after the first (the street), leaving out postcodes
//  (digits only) and the country, the first two of what remains.
//  "12 Main Rd, Claremont, Cape Town, 7708, South Africa" -> "Claremont,
//  Cape Town". The migration 20261214230000_vendor_space_public_listing
//  backfills existing spaces with the same rule. The vendor can edit it.
// ─────────────────────────────────────────

export const VENDOR_AREA_MAX_LENGTH = 120;

const COUNTRY_PARTS = new Set(['south africa', 'za', 'rsa']);

export const deriveVendorArea = (address: string | null | undefined): string | null => {
  if (!address) return null;
  const parts = address
    .split(',')
    .slice(1)
    .map((part) => part.trim())
    .filter((part) => part !== '' && !/^[0-9]+$/.test(part) && !COUNTRY_PARTS.has(part.toLowerCase()));
  const area = parts.slice(0, 2).join(', ');
  return area ? area.slice(0, VENDOR_AREA_MAX_LENGTH) : null;
};

// The area a vendor types: plain text, control characters out, at most
// VENDOR_AREA_MAX_LENGTH; blank clears it. undefined = not sent.
export const parseVendorArea = (value: unknown): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new HttpError(422, 'The area must be plain text, like "Claremont, Cape Town".');
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length > VENDOR_AREA_MAX_LENGTH) {
    throw new HttpError(422, `The area can be at most ${VENDOR_AREA_MAX_LENGTH} characters.`);
  }
  return cleaned || null;
};

// A public-listing switch (showEmail, showPhone, showWebsite): true or
// false; undefined = not sent.
export const parseListingSwitch = (value: unknown, field: string): boolean | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new HttpError(422, `${field} must be true or false.`);
  return value;
};

// Coordinates in marketplace search: 2 decimal places (about 1 km). The
// distance is worked out from the exact ones, server-side.
export const roundPublicCoordinate = (value: number): number => Math.round(value * 100) / 100;
