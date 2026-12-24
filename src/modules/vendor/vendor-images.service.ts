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
import { PRODUCT_IMAGE_LIMIT, vendorRepository, type ProductImageRow, type ProductImageWrite, type VendorImage } from './vendor.repository.js';
import { assertVendorImagesAvailable } from './vendor-tier-enforcement.util.js';
import { VENDOR_ERROR_CODES as CODES } from './vendor.types.js';

type Tx = Prisma.TransactionClient;

// ─────────────────────────────────────────
//  VENDOR IMAGES (STEERING "Storage")
//
//  A vendor space's listing: ONE image (Ticket 16, Round 4; Levy), in
//  imageUrl and imagePublicId, as an event's cover. A product: a gallery of
//  up to PRODUCT_IMAGE_LIMIT (20) pictures in the vendor's order, the first
//  its cover (ProductImage; Ticket 16, Round 11, Levy 24 Dec). A service: no
//  picture (Round 11; signing one is refused, and a save's image fields are
//  ignored). jpg/png/webp, 5MB each, in
//  <env>/t/<tenantId>/v/<spaceId>/<listing|product>/<uuid> (a new space's
//  listing images in the tenant's vendor-listing folder).
//
//  SIGNING (requestUploadSignature, POST /api/upload/signature with a vendor
//  purpose): the people who can save them, for a space they can manage in
//  their own organisation. A tenant admin: their organisation's spaces, and
//  a new space's listing. A vendor: only spaces they are a member of. A
//  super admin: any space with an organisation. Refused while `vendors` is
//  off (422, before anything else; never for a super admin) and when the
//  organisation's plan has no vendor marketplace (403).
//
//  SAVING is the cover's shape (event-cover-image.util.ts): planImage (a
//  space) and planProductImages (a product's whole gallery), outside any
//  transaction, accept each new image through storedFileService.acceptUpload
//  (this tenant's, this kind, signed for this space and this product's
//  service and this product or none yet, not yet used; Cloudinary's own
//  size, an oversized one requested for deletion); applyImage and
//  applyProductImages, inside the save's transaction, attach them and
//  request the deletion of every image replaced or removed. An image already
//  on the record, sent back unchanged, isn't checked again.
// ─────────────────────────────────────────

const NOT_FOUND = { SPACE: 'Vendor space not found', SERVICE: 'Vendor service not found', PRODUCT: 'Product not found' } as const;

const IMAGE_NOT_OURS_MESSAGE = "This image wasn't uploaded for this listing. Upload it again.";
const IMAGE_URL_MISMATCH_MESSAGE = "An image's link must be the one our uploader returned for it. Upload it again.";
const URL_EXTENSIONS = VENDOR_MEDIA_ALLOWED_FORMATS.split(',');
const LISTS_GONE_MESSAGE = 'A listing has one image now: send imageUrl and imagePublicId instead of imageUrls and imagePublicIds.';
const GALLERY_ONLY_MESSAGE = 'A product has a gallery now: send images, an ordered list of { url, publicId }, instead of imageUrl and imagePublicId.';
const GALLERY_SHAPE_MESSAGE = 'images must be a list of { url, publicId }, in the order to show them.';
const SERVICE_NO_IMAGE_MESSAGE = "A service doesn't take a picture. Add pictures to its products instead.";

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

    // A service takes no picture (Ticket 16, Round 11): nothing could save it.
    if (data.purpose === 'VENDOR_SERVICE') throw invalidUpload(SERVICE_NO_IMAGE_MESSAGE);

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

  // What a save does to a space's one image (Ticket 16, Round 4), or null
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

  // What a save does to a product's gallery (Ticket 16, Round 11), or null
  // when it sends no images (kept as it is). images is the whole list in
  // the order to show it, at most PRODUCT_IMAGE_LIMIT: each { url, publicId }
  // either a picture already on the product (kept; an older product's link
  // with no public id is sent back with publicId null) or a new upload,
  // which must be our uploader's link for exactly that public id and an
  // upload accepted for this product (acceptUpload). Every shape check runs
  // before anything is measured. A picture on the product left out of the
  // list is removed: its file retired in the save's transaction. The old
  // single imageUrl and imagePublicId (and the older lists) are refused, so
  // an old frontend fails visibly rather than losing pictures.
  planProductImages: async (
    input: { images?: unknown; imageUrl?: unknown; imagePublicId?: unknown; imageUrls?: unknown; imagePublicIds?: unknown },
    owner: { tenantId: string | null; vendorSpaceId: string; vendorServiceId: string; productId: string | null },
    current: ProductImageRow[]
  ): Promise<ProductGalleryChange | null> => {
    if ([input.imageUrl, input.imagePublicId, input.imageUrls, input.imagePublicIds].some((v) => v !== undefined)) {
      throw new HttpError(422, GALLERY_ONLY_MESSAGE, CODES.MEDIA_INVALID);
    }
    if (input.images === undefined) return null;
    if (!Array.isArray(input.images)) throw new HttpError(422, GALLERY_SHAPE_MESSAGE, CODES.MEDIA_INVALID);
    if (input.images.length > PRODUCT_IMAGE_LIMIT) {
      throw new HttpError(422, `A product can have at most ${PRODUCT_IMAGE_LIMIT} pictures.`, CODES.MEDIA_LIMIT);
    }

    const keptByPublicId = new Map(current.flatMap((row) => (row.publicId ? [[row.publicId, row] as const] : [])));
    const keptLinks = new Map(current.flatMap((row) => (row.publicId ? [] : [[row.url, row] as const])));
    const seen = new Set<string>();
    const planned: ({ kept: ProductImageRow } | { url: string; publicId: string })[] = [];
    for (const item of input.images as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(422, GALLERY_SHAPE_MESSAGE, CODES.MEDIA_INVALID);
      const { url, publicId } = item as { url?: unknown; publicId?: unknown };
      if (typeof url !== 'string' || !url) throw new HttpError(422, GALLERY_SHAPE_MESSAGE, CODES.MEDIA_INVALID);
      let key: string;
      if (publicId === null || publicId === undefined) {
        // Only an older product's link already on it has no public id.
        const row = keptLinks.get(url);
        if (!row) throw new HttpError(422, 'Each new picture needs the publicId our uploader returned for it.', CODES.MEDIA_INVALID);
        key = `url:${url}`;
        planned.push({ kept: row });
      } else {
        if (typeof publicId !== 'string' || !publicId) throw new HttpError(422, GALLERY_SHAPE_MESSAGE, CODES.MEDIA_INVALID);
        key = `id:${publicId}`;
        const row = keptByPublicId.get(publicId);
        if (row) {
          if (row.url !== url) throw new HttpError(422, IMAGE_URL_MISMATCH_MESSAGE, CODES.MEDIA_INVALID);
          planned.push({ kept: row });
        } else {
          const { cloudName } = requireCloudinaryConfig();
          if (!isCloudinaryDeliveryUrlFor(url, { cloudName, resourceType: 'image', publicId, extensions: URL_EXTENSIONS })) {
            throw new HttpError(422, IMAGE_URL_MISMATCH_MESSAGE, CODES.MEDIA_INVALID);
          }
          planned.push({ url, publicId });
        }
      }
      if (seen.has(key)) throw new HttpError(422, 'A picture is in the list twice.', CODES.MEDIA_INVALID);
      seen.add(key);
    }

    // The new pictures accepted, once every shape check passed.
    const newFileIds: string[] = [];
    for (const image of planned) {
      if ('kept' in image) continue;
      if (!owner.tenantId) throw invalidUpload('Images can only be added to a vendor space that belongs to an organisation.');
      const { file } = await storedFileService.acceptUpload({
        publicId: image.publicId,
        kind: 'VENDOR_PRODUCT',
        resourceType: 'IMAGE',
        tenantId: owner.tenantId,
        eventId: null,
        vendorSpaceId: owner.vendorSpaceId,
        vendorServiceId: owner.vendorServiceId,
        productId: owner.productId,
        notFoundMessage: IMAGE_NOT_OURS_MESSAGE,
        tooLarge: (bytes) => new HttpError(422, vendorImageTooLargeMessage(bytes), CODES.MEDIA_TOO_LARGE),
      });
      newFileIds.push(file.id);
    }

    const keptIds = new Set(planned.flatMap((image) => ('kept' in image ? [image.kept.id] : [])));
    return {
      images: planned.map((image) => ('kept' in image ? { keptId: image.kept.id } : { url: image.url, publicId: image.publicId })),
      newFileIds,
      removedPublicIds: current.filter((row) => !keptIds.has(row.id) && row.publicId).map((row) => row.publicId!),
      plannedFrom: current.map((row) => row.id),
    };
  },

  // Inside the save's transaction, once the product row is written (and so
  // locked): the gallery checked unchanged since it was planned (another
  // save in between: 409 VENDOR_MEDIA_CHANGED, nothing saved), the new
  // uploads attached to the product (409 UPLOAD_ALREADY_USED if one was used
  // meanwhile), the removed pictures' files requested for deletion, and the
  // rows written in the new order.
  applyProductImages: async (tx: Tx, change: ProductGalleryChange, tenantId: string | null, owner: { vendorSpaceId: string; vendorServiceId: string; productId: string }, now: Date = new Date()): Promise<void> => {
    const productId = owner.productId;
    const rows = await vendorRepository.findProductImageRows(productId, tx);
    const sameAsPlanned = rows.length === change.plannedFrom.length && rows.every((row) => change.plannedFrom.includes(row.id));
    if (!sameAsPlanned) {
      throw new HttpError(409, "This product's pictures were changed by someone else just now. Reload it and save again.", CODES.MEDIA_CHANGED);
    }
    for (const fileId of change.newFileIds) await storedFileService.attach(tx, fileId, { eventId: null, vendor: owner }, now);
    if (change.removedPublicIds.length > 0 && tenantId) {
      await storedFileService.requestDeletion(
        tx,
        { tenantId, kind: 'VENDOR_PRODUCT', publicId: { in: change.removedPublicIds }, vendorSpaceId: owner.vendorSpaceId },
        now
      );
    }
    await vendorRepository.replaceProductImages(tx, productId, change.images);
  },

  // Archiving a space, service or product: its uploads never saved are
  // requested at once (as an archived event's); its saved images stay for
  // 30 days (storage-retention.service.ts, rule 6), so a restore before then
  // brings them back.
  requestUnsavedForArchive: (tx: Tx, where: { vendorSpaceId: string; vendorServiceId?: string; productId?: string }, now: Date = new Date()): Promise<number> =>
    storedFileService.requestDeletion(tx, { ...where, status: { in: ['SIGNED', 'UPLOADED'] } }, now),
};

export interface ProductGalleryChange {
  // The whole gallery to write, in order.
  images: ProductImageWrite[];
  // The new uploads to attach.
  newFileIds: string[];
  // The removed pictures' files, to request for deletion.
  removedPublicIds: string[];
  // The gallery's rows when it was planned (applyProductImages's check).
  plannedFrom: string[];
}

export interface VendorImageChange {
  image: VendorImage;
  // The new upload to attach (null when kept or removed).
  newFileId: string | null;
  // The image it replaces or removes, to request for deletion.
  removedPublicId: string | null;
}
