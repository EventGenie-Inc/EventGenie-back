export type UploadPurpose = 'EVENT_COVER' | 'MEMORY_ITEM' | VendorUploadPurpose;

// A vendor space's images: its listing, a service's, a product's.
export type VendorUploadPurpose = 'VENDOR_SPACE' | 'VENDOR_SERVICE' | 'VENDOR_PRODUCT';
export const VENDOR_UPLOAD_PURPOSES: readonly VendorUploadPurpose[] = ['VENDOR_SPACE', 'VENDOR_SERVICE', 'VENDOR_PRODUCT'];
export const isVendorUploadPurpose = (purpose: unknown): purpose is VendorUploadPurpose =>
  (VENDOR_UPLOAD_PURPOSES as readonly unknown[]).includes(purpose);

export interface RequestUploadSignatureDto {
  purpose: UploadPurpose;
  eventId?: string;
  // Required for MEMORY_ITEM (both image and video allowed there,
  // unlike EVENT_COVER which is always an image) — picks the resource
  // type, allowed formats, and size limit.
  mediaType?: 'IMAGE' | 'VIDEO';
  // Vendor images: the space (none for a new space's listing image), the
  // service (VENDOR_SERVICE: none for a new service; VENDOR_PRODUCT:
  // required) and the product (none for a new one).
  vendorSpaceId?: string;
  vendorServiceId?: string;
  vendorProductId?: string;
  // A super admin's listing image for a new space only: the organisation the
  // space will be created for. Never read for anyone else (their own
  // organisation is used), nor when the space exists (its own is used).
  tenantId?: string;
}

export interface UploadSignatureResponse {
  signature: string;
  timestamp: number;
  apiKey: string;
  cloudName: string;
  uploadUrl: string;
  folder: string;
  publicId: string;
  allowedFormats: string;
  maxFileSizeBytes: number;
  // Every field to POST to uploadUrl with the file, exactly as given
  // (api_key, timestamp, signature, folder, public_id, allowed_formats, and
  // notification_url when the environment has one). The fields above are
  // the same values, kept for the current frontend.
  params: Record<string, string>;
}
