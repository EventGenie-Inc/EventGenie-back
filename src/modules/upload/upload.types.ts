export type UploadPurpose =
  | "EVENT_COVER"
  | "MEMORY_ITEM"
  | "VENDOR_SPACE"
  | "VENDOR_SERVICE"
  | "VENDOR_PRODUCT";

export interface RequestUploadSignatureDto {
  purpose: UploadPurpose;
  eventId?: string;
  vendorSpaceId?: string;
  vendorServiceId?: string;
  vendorProductId?: string;
  // Required only for a SUPER_ADMIN support upload; tenant roles are always
  // scoped to the tenant from their authenticated session.
  tenantId?: string;
  // Required for MEMORY_ITEM (both image and video allowed there,
  // unlike EVENT_COVER which is always an image) — picks the resource
  // type, allowed formats, and size limit.
  mediaType?: "IMAGE" | "VIDEO";
}

export interface UploadSignatureResponse {
  signature: string;
  timestamp: number;
  apiKey: string;
  cloudName: string;
  uploadUrl: string;
  folder: string;
  publicId: string;
  vendorDraftId?: string;
  allowedFormats: string;
  maxFileSizeBytes: number;
  // Every field to POST to uploadUrl with the file, exactly as given
  // (api_key, timestamp, signature, folder, public_id, allowed_formats, and
  // notification_url when the environment has one). The fields above are
  // the same values, kept for the current frontend.
  params: Record<string, string>;
}
