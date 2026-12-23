import { VendorCategory } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';

// ─────────────────────────────────────────
//  SERVICE CATEGORIES (Ticket 16, Round 6; Levy, 23 Dec)
//
//  A vendor space has no category: category lives on its services
//  (VendorService.category, the VendorCategory enum). Searching by category
//  finds the spaces with at least one non-archived service in it
//  (vendor-discovery.ts). The list and its labels come from here, for the
//  frontend's filter (GET /api/vendors/categories); a Record so a value
//  added to the enum can't be left without a label.
// ─────────────────────────────────────────

const LABELS: Record<VendorCategory, string> = {
  CATERING: 'Catering',
  DECOR: 'Decor',
  FURNITURE: 'Furniture',
  PHOTOGRAPHY: 'Photography',
  ENTERTAINMENT: 'Entertainment',
  FLORISTRY: 'Floristry',
  OTHER: 'Other',
};

export const VENDOR_CATEGORIES = Object.values(VendorCategory) as VendorCategory[];

export const vendorCategoryList = (): { value: VendorCategory; label: string }[] =>
  VENDOR_CATEGORIES.map((value) => ({ value, label: LABELS[value] }));

export const isVendorCategory = (value: unknown): value is VendorCategory =>
  typeof value === 'string' && (VENDOR_CATEGORIES as string[]).includes(value);

// A service's category on create (required) or edit (undefined = not sent):
// one of VENDOR_CATEGORIES exactly, else 422 (it used to reach Prisma and
// fail as a 500).
export function parseServiceCategory(value: unknown, required: true): VendorCategory;
export function parseServiceCategory(value: unknown, required: false): VendorCategory | undefined;
export function parseServiceCategory(value: unknown, required: boolean): VendorCategory | undefined {
  if (value === undefined && !required) return undefined;
  if (!isVendorCategory(value)) {
    throw new HttpError(422, `category must be one of ${VENDOR_CATEGORIES.join(', ')}.`);
  }
  return value;
}
