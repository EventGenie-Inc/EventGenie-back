import { type PlatformRole, type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { requireCloudinaryConfig } from '../../shared/cloudinary/cloudinary.client.js';
import { isCloudinaryDeliveryUrlFor } from '../upload/upload-folders.js';
import { VENDOR_MEDIA_ALLOWED_FORMATS, VENDOR_MEDIA_MAX_BYTES, VENDOR_MEDIA_MAX_IMAGES } from '../upload/upload-constants.js';
import { type RequestUploadSignatureDto, type UploadSignatureResponse, type VendorUploadPurpose } from '../upload/upload.types.js';
import { storedFileService, type VendorStoredFileKind } from '../storage/stored-file.service.js';
import { type VendorFileOwner } from '../storage/stored-file.repository.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { vendorRepository, type VendorImages } from './vendor.repository.js';
import { assertVendorImagesAvailable } from './vendor-tier-enforcement.util.js';
import { VENDOR_ERROR_CODES as CODES } from './vendor.types.js';

type Tx = Prisma.TransactionClient;

// ─────────────────────────────────────────
//  VENDOR IMAGES (STEERING "Storage")
//
//  A vendor space's listing, a service's and a product's images: at most
//  VENDOR_MEDIA_MAX_IMAGES each, jpg/png/webp, 5MB, in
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
//  SAVING is the cover's shape (event-cover-image.util.ts): planImages,
//  outside any transaction, accepts each new image through
//  storedFileService.acceptUpload (this tenant's, this kind, signed for this
//  space and this service or product or none yet, not yet used; Cloudinary's
//  own size, an oversized one requested for deletion); applyImages, inside
//  the save's transaction, attaches them and requests the deletion of the
//  images the save drops. Images already on the record, sent back
//  unchanged, aren't checked again.
// ─────────────────────────────────────────

const NOT_FOUND = { SPACE: 'Vendor space not found', SERVICE: 'Vendor service not found', PRODUCT: 'Product not found' } as const;

const IMAGE_NOT_OURS_MESSAGE = "This image wasn't uploaded for this listing. Upload it again.";
const IMAGE_URL_MISMATCH_MESSAGE = "An image's link must be the one our uploader returned for it. Upload it again.";
const URL_EXTENSIONS = VENDOR_MEDIA_ALLOWED_FORMATS.split(',');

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

  // What a save does to a record's images, or null when it sends none
  // (both arrays left out). The arrays go together, as pairs: url i is
  // public id i. New images are accepted here, before any transaction (no
  // Cloudinary call ever runs inside one); kept ones pass as they are.
  planImages: async (
    input: { imageUrls?: unknown; imagePublicIds?: unknown },
    owner: { kind: VendorStoredFileKind; tenantId: string | null; vendorSpaceId: string | null; vendorServiceId?: string | null; productId?: string | null },
    current: VendorImages | null
  ): Promise<VendorImageChange | null> => {
    if (input.imageUrls === undefined && input.imagePublicIds === undefined) return null;
    const urls = input.imageUrls;
    const ids = input.imagePublicIds;
    if (!Array.isArray(urls) || !Array.isArray(ids) || urls.length !== ids.length) {
      throw new HttpError(422, 'imageUrls and imagePublicIds must be lists of the same length, one link for each image.', CODES.MEDIA_INVALID);
    }
    if (urls.length > VENDOR_MEDIA_MAX_IMAGES) {
      throw new HttpError(422, `A listing can have at most ${VENDOR_MEDIA_MAX_IMAGES} images.`, CODES.MEDIA_TOO_MANY);
    }
    if (urls.some((u) => typeof u !== 'string') || ids.some((i) => typeof i !== 'string' || !i)) {
      throw new HttpError(422, 'Each image needs its link and its public id.', CODES.MEDIA_INVALID);
    }
    if (new Set(ids).size !== ids.length) throw new HttpError(422, 'The same image is listed twice.', CODES.MEDIA_INVALID);

    const images: VendorImages = { imageUrls: urls as string[], imagePublicIds: ids as string[] };
    const kept = new Map((current?.imagePublicIds ?? []).map((id, i) => [id, current!.imageUrls[i]]));
    const newFileIds: string[] = [];
    const fresh = images.imagePublicIds.filter((id, i) => !(kept.has(id) && kept.get(id) === images.imageUrls[i]));

    if (fresh.length > 0) {
      if (!owner.tenantId) throw invalidUpload('Images can only be added to a vendor space that belongs to an organisation.');
      const { cloudName } = requireCloudinaryConfig();
      // Every link first, so a mismatched pair is refused with nothing
      // measured or requested for deletion.
      for (const publicId of fresh) {
        const url = images.imageUrls[images.imagePublicIds.indexOf(publicId)];
        if (!isCloudinaryDeliveryUrlFor(url, { cloudName, resourceType: 'image', publicId, extensions: URL_EXTENSIONS })) {
          throw new HttpError(422, IMAGE_URL_MISMATCH_MESSAGE, CODES.MEDIA_INVALID);
        }
      }
      for (const publicId of fresh) {
        const { file } = await storedFileService.acceptUpload({
          publicId,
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
        newFileIds.push(file.id);
      }
    }

    const removedPublicIds = (current?.imagePublicIds ?? []).filter((id) => !images.imagePublicIds.includes(id));
    return { images, newFileIds, removedPublicIds };
  },

  // Inside the save's transaction, once the record exists: the new images
  // attached to it (409 UPLOAD_ALREADY_USED if one was used meanwhile, and
  // the save rolls back), the dropped ones requested for deletion.
  applyImages: async (tx: Tx, change: VendorImageChange, kind: VendorStoredFileKind, tenantId: string | null, owner: VendorFileOwner, now: Date = new Date()): Promise<void> => {
    for (const fileId of change.newFileIds) await storedFileService.attach(tx, fileId, { eventId: null, vendor: owner }, now);
    if (change.removedPublicIds.length > 0 && tenantId) {
      await storedFileService.requestDeletion(
        tx,
        { tenantId, kind, publicId: { in: change.removedPublicIds }, vendorSpaceId: owner.vendorSpaceId },
        now
      );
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
  images: VendorImages;
  newFileIds: string[];
  removedPublicIds: string[];
}
