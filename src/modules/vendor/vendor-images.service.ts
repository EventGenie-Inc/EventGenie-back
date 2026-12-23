import { type PlatformRole, type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { requireCloudinaryConfig } from '../../shared/cloudinary/cloudinary.client.js';
import { isCloudinaryDeliveryUrlFor } from '../upload/upload-folders.js';
import { VENDOR_MEDIA_ALLOWED_FORMATS, VENDOR_MEDIA_MAX_BYTES } from '../upload/upload-constants.js';
import { type RequestUploadSignatureDto, type UploadSignatureResponse, type VendorUploadPurpose } from '../upload/upload.types.js';
import { storedFileService, type VendorStoredFileKind } from '../storage/stored-file.service.js';
import { type VendorFileOwner } from '../storage/stored-file.repository.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { vendorRepository, type VendorImage } from './vendor.repository.js';
import { assertVendorImagesAvailable } from './vendor-tier-enforcement.util.js';
import { VENDOR_ERROR_CODES as CODES } from './vendor.types.js';

type Tx = Prisma.TransactionClient;

// ─────────────────────────────────────────
//  VENDOR IMAGES (STEERING "Storage")
//
//  A vendor space's listing, a service's and a product's image: ONE each
//  (Ticket 16, Round 4; Levy), in imageUrl and imagePublicId, as an
//  event's cover. jpg/png/webp, 5MB, in
//  <env>/t/<tenantId>/v/<spaceId>/<listing|service|product>/<uuid> (a new
//  space's listing images in the tenant's vendor-listing folder).
//
//  SIGNING (requestUploadSignature, POST /api/upload/signature with a vendor
//  purpose): the people who can save them, for a space they can manage in
//  their own organisation. A tenant admin: their organisation's spaces, and
//  a new space's listing. A vendor: only spaces they are a member of. A
//  super admin: any space with an organisation. Refused while `vendors` is
//  off (422, before anything else; never for a super admin) and when the
//  organisation's plan has no vendor marketplace (403).
//
//  SAVING is the cover's shape (event-cover-image.util.ts): planImage,
//  outside any transaction, accepts a new image through
//  storedFileService.acceptUpload (this tenant's, this kind, signed for this
//  space and this service or product or none yet, not yet used; Cloudinary's
//  own size, an oversized one requested for deletion); applyImage, inside
//  the save's transaction, attaches it and requests the deletion of the
//  image it replaces or removes. The image already on the record, sent
//  back unchanged, isn't checked again.
// ─────────────────────────────────────────

const NOT_FOUND = { SPACE: 'Vendor space not found', SERVICE: 'Vendor service not found', PRODUCT: 'Product not found' } as const;

const IMAGE_NOT_OURS_MESSAGE = "This image wasn't uploaded for this listing. Upload it again.";
const IMAGE_URL_MISMATCH_MESSAGE = "An image's link must be the one our uploader returned for it. Upload it again.";
const URL_EXTENSIONS = VENDOR_MEDIA_ALLOWED_FORMATS.split(',');
const LISTS_GONE_MESSAGE = 'A listing has one image now: send imageUrl and imagePublicId instead of imageUrls and imagePublicIds.';

export const vendorImageTooLargeMessage = (bytes: number): string =>
  `This image is too large (${(bytes / (1024 * 1024)).toFixed(1)}MB). Images must be ${VENDOR_MEDIA_MAX_BYTES / (1024 * 1024)}MB or smaller.`;

// Vendors switched off: refused before anything else, as other switched-off
// features (STEERING "Feature flags"); a super admin is never refused.
const assertVendorsOn = (role: PlatformRole): void => {
  if (role === 'SUPER_ADMIN' || isFeatureEnabled('vendors')) return;
  throw new HttpError(422, "Vendor images can't be uploaded right now.", CODES.UPLOADS_UNAVAILABLE);
};

const invalidUpload = (message: string): HttpError => new HttpError(422, message, CODES.UPLOAD_INVALID);

// The space a caller may add images to, in their own organisation: 404
// otherwise, the same answer as a space that doesn't exist.
const spaceForUploader = async (role: PlatformRole, tenantId: string | null, userId: string, vendorSpaceId: string) => {
  const space = await vendorRepository.findSpaceRow(vendorSpaceId);
  if (!space || space.isArchived) throw new HttpError(404, NOT_FOUND.SPACE);
  if (role !== 'SUPER_ADMIN') {
    if (!tenantId || space.tenantId !== tenantId) throw new HttpError(404, NOT_FOUND.SPACE);
    // A vendor: the vendor admin rule (linked, own organisation).
    if (role === 'EVENT_VENDOR' && !(await vendorRepository.findSpaceForVendorAdmin(space.id, { id: userId, tenantId }))) throw new HttpError(404, NOT_FOUND.SPACE);
  }
  if (!space.tenantId) throw invalidUpload('Images can only be added to a vendor space that belongs to an organisation.');
  return { ...space, tenantId: space.tenantId };
};

export const vendorImagesService = {
  // ── Signing ─────────────────────────────

  requestUploadSignature: async (
    role: PlatformRole,
    requestingTenantId: string | null,
    userId: string,
    data: RequestUploadSignatureDto & { purpose: VendorUploadPurpose }
  ): Promise<UploadSignatureResponse> => {
    assertVendorsOn(role);
    // Only those who can save a vendor's images (upload.router.ts lets no
    // one else this far; checked again here).
    if (role !== 'SUPER_ADMIN' && role !== 'TENANT_ADMIN' && role !== 'EVENT_VENDOR') {
      throw new HttpError(403, 'You do not have permission to access this resource');
    }
    if (data.mediaType !== undefined && data.mediaType !== 'IMAGE') throw invalidUpload('Vendor uploads are images only.');

    // A new space's listing image: whoever can create a space.
    if (data.purpose === 'VENDOR_SPACE' && !data.vendorSpaceId) {
      if (role === 'EVENT_VENDOR') throw new HttpError(403, 'You do not have permission to access this resource');
      let tenantId: string;
      if (role === 'SUPER_ADMIN') {
        if (typeof data.tenantId !== 'string' || !data.tenantId) {
          throw invalidUpload('tenantId is required for a new vendor space’s image, to name the organisation it belongs to.');
        }
        tenantId = data.tenantId;
      } else {
        if (!requestingTenantId) throw new HttpError(400, 'User has no associated tenant');
        tenantId = requestingTenantId;
      }
      const tenant = await tenantRepository.findById(tenantId);
      if (!tenant || tenant.isArchived) throw new HttpError(404, 'Tenant not found');
      await assertVendorImagesAvailable(tenantId);
      return storedFileService.signUpload({ kind: 'VENDOR_SPACE', tenantId, eventId: null, vendorSpaceId: null, uploadedBy: { userId } });
    }

    if (typeof data.vendorSpaceId !== 'string' || !data.vendorSpaceId) throw invalidUpload('vendorSpaceId is required for this upload.');
    const space = await spaceForUploader(role, requestingTenantId, userId, data.vendorSpaceId);
    await assertVendorImagesAvailable(space.tenantId);

    let vendorServiceId: string | null = null;
    let productId: string | null = null;
    if (data.purpose === 'VENDOR_PRODUCT' && !data.vendorServiceId) throw invalidUpload('vendorServiceId is required for a product image.');
    if (data.vendorServiceId && data.purpose !== 'VENDOR_SPACE') {
      if (!(await vendorRepository.findServiceInSpace(data.vendorServiceId, space.id))) throw new HttpError(404, NOT_FOUND.SERVICE);
      vendorServiceId = data.vendorServiceId;
    }
    if (data.purpose === 'VENDOR_PRODUCT' && data.vendorProductId) {
      if (!(await vendorRepository.findProductInService(data.vendorProductId, vendorServiceId!))) throw new HttpError(404, NOT_FOUND.PRODUCT);
      productId = data.vendorProductId;
    }

    return storedFileService.signUpload({
      kind: data.purpose,
      tenantId: space.tenantId,
      eventId: null,
      vendorSpaceId: space.id,
      vendorServiceId,
      productId,
      uploadedBy: { userId },
    });
  },

  // ── Saving ──────────────────────────────

  // What a save does to a record's one image (Ticket 16, Round 4), or null
  // when it sends none (both fields left out). imageUrl and imagePublicId go
  // together: both strings set or replace the image, both null remove it.
  // A new image is accepted here, before any transaction (no Cloudinary call
  // ever runs inside one); the one already on the record, sent back
  // unchanged, passes as it is. The old lists (imageUrls, imagePublicIds)
  // are refused, so a client still sending them learns at once rather than
  // losing its images.
  planImage: async (
    input: { imageUrl?: unknown; imagePublicId?: unknown; imageUrls?: unknown; imagePublicIds?: unknown },
    owner: { kind: VendorStoredFileKind; tenantId: string | null; vendorSpaceId: string | null; vendorServiceId?: string | null; productId?: string | null },
    current: VendorImage | null
  ): Promise<VendorImageChange | null> => {
    if (input.imageUrls !== undefined || input.imagePublicIds !== undefined) {
      throw new HttpError(422, LISTS_GONE_MESSAGE, CODES.MEDIA_INVALID);
    }
    const { imageUrl: url, imagePublicId: id } = input;
    if (url === undefined && id === undefined) return null;
    const currentId = current?.imagePublicId ?? null;

    // Kept as it is (an older product's link with no public id included).
    if (current && url === current.imageUrl && id === current.imagePublicId) {
      return { image: { imageUrl: current.imageUrl, imagePublicId: current.imagePublicId }, newFileId: null, removedPublicId: null };
    }
    // Removed.
    if (url === null && id === null) {
      return { image: { imageUrl: null, imagePublicId: null }, newFileId: null, removedPublicId: currentId };
    }
    if (typeof url !== 'string' || typeof id !== 'string' || !id) {
      throw new HttpError(422, 'Send the image as imageUrl and imagePublicId together, or both null to remove it.', CODES.MEDIA_INVALID);
    }

    // A new image: our uploader's link for exactly this public id, checked
    // first, so a mismatched pair is refused with nothing measured or
    // requested for deletion.
    if (!owner.tenantId) throw invalidUpload('Images can only be added to a vendor space that belongs to an organisation.');
    const { cloudName } = requireCloudinaryConfig();
    if (!isCloudinaryDeliveryUrlFor(url, { cloudName, resourceType: 'image', publicId: id, extensions: URL_EXTENSIONS })) {
      throw new HttpError(422, IMAGE_URL_MISMATCH_MESSAGE, CODES.MEDIA_INVALID);
    }
    const { file } = await storedFileService.acceptUpload({
      publicId: id,
      kind: owner.kind,
      resourceType: 'IMAGE',
      tenantId: owner.tenantId,
      eventId: null,
      vendorSpaceId: owner.vendorSpaceId,
      vendorServiceId: owner.vendorServiceId ?? null,
      productId: owner.productId ?? null,
      notFoundMessage: IMAGE_NOT_OURS_MESSAGE,
      tooLarge: (bytes) => new HttpError(422, vendorImageTooLargeMessage(bytes), CODES.MEDIA_TOO_LARGE),
    });
    return { image: { imageUrl: url, imagePublicId: id }, newFileId: file.id, removedPublicId: currentId !== id ? currentId : null };
  },

  // Inside the save's transaction, once the record exists: the new image
  // attached to it (409 UPLOAD_ALREADY_USED if it was used meanwhile, and
  // the save rolls back), the replaced or removed one requested for deletion.
  applyImage: async (tx: Tx, change: VendorImageChange, kind: VendorStoredFileKind, tenantId: string | null, owner: VendorFileOwner, now: Date = new Date()): Promise<void> => {
    if (change.newFileId) await storedFileService.attach(tx, change.newFileId, { eventId: null, vendor: owner }, now);
    if (change.removedPublicId && tenantId) {
      await storedFileService.requestDeletion(tx, { tenantId, kind, publicId: change.removedPublicId, vendorSpaceId: owner.vendorSpaceId }, now);
    }
  },

  // Archiving a space, service or product: its uploads never saved are
  // requested at once (as an archived event's); its saved images stay for
  // 30 days (storage-retention.service.ts, rule 6), so a restore before then
  // brings them back.
  requestUnsavedForArchive: (tx: Tx, where: { vendorSpaceId: string; vendorServiceId?: string; productId?: string }, now: Date = new Date()): Promise<number> =>
    storedFileService.requestDeletion(tx, { ...where, status: { in: ['SIGNED', 'UPLOADED'] } }, now),
};

export interface VendorImageChange {
  image: VendorImage;
  // The new upload to attach (null when kept or removed).
  newFileId: string | null;
  // The image it replaces or removes, to request for deletion.
  removedPublicId: string | null;
}
