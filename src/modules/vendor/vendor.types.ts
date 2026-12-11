import { type VendorCategory } from "@prisma/client";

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
  imageUrls?: string[];
  imagePublicIds?: string[];
  vendorDraftId?: string;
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
  vendorDraftId?: string;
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
  vendorDraftId?: string;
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
