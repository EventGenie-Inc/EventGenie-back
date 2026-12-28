import crypto from 'crypto';
import { type Prisma, type StoredFile, type StoredFileDeliveryType, type StoredFileKind, type StoredFileResourceType, type StoredFileStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { signCloudinaryParams } from '../../shared/cloudinary/cloudinary-signature.util.js';
import { copyAssetFromUrl, explicitResource, type CloudinaryDeliveryType, guideCloudinaryConfig, requireCloudinaryConfig } from '../../shared/cloudinary/cloudinary.client.js';
import { GUIDE_VIDEO_EAGER } from '../../shared/cloudinary/guide-video-delivery.util.js';
import {
  ACTIVITY_PROOF_ALLOWED_FORMATS,
  ACTIVITY_PROOF_MAX_BYTES,
  DESIGN_ASSET_ALLOWED_FORMATS,
  DESIGN_ASSET_MAX_BYTES,
  DESIGN_RENDER_ALLOWED_FORMATS,
  DESIGN_RENDER_MAX_BYTES,
  STARTER_ASSET_ALLOWED_FORMATS,
  STARTER_ASSET_MAX_BYTES,
  STARTER_RENDER_ALLOWED_FORMATS,
  STARTER_RENDER_MAX_BYTES,
  EVENT_COVER_ALLOWED_FORMATS,
  EVENT_COVER_MAX_BYTES,
  FEEDBACK_LOGO_ALLOWED_FORMATS,
  FEEDBACK_LOGO_MAX_BYTES,
  GUEST_DOCUMENT_CEILING_BYTES,
  GUIDE_VIDEO_ALLOWED_FORMATS,
  guideVideoMaxBytes,
  INVITATION_DESIGN_ALLOWED_FORMATS,
  INVITATION_DESIGN_MAX_BYTES,
  MEMORY_ITEM_IMAGE_ALLOWED_FORMATS,
  MEMORY_ITEM_IMAGE_MAX_BYTES,
  MEMORY_ITEM_VIDEO_ALLOWED_FORMATS,
  MEMORY_ITEM_VIDEO_MAX_BYTES,
  VENDOR_MEDIA_ALLOWED_FORMATS,
  VENDOR_MEDIA_MAX_BYTES,
} from '../upload/upload-constants.js';
import {
  activityProofFolder,
  eventFileFolder,
  feedbackLogoFolder,
  guideVideoFolder,
  starterAssetFolder,
  starterPreviewFolder,
  tenantCoverFolder,
  tenantVendorListingFolder,
  vendorFileFolder,
} from '../upload/upload-folders.js';
import { type UploadSignatureResponse } from '../upload/upload.types.js';
import { storedFileRepository, type NewStoredFile, type VendorFileOwner } from './stored-file.repository.js';
import { STORAGE_ERROR_CODES } from './stored-file.types.js';

type Db = Prisma.TransactionClient | typeof prisma;

// ─────────────────────────────────────────
//  STORED FILES (STEERING "Storage")
//
//  One row per file this app puts in Cloudinary, written when the upload is
//  SIGNED. That is what makes every file deletable: an upload whose save
//  never happens still has a row, and the unsaved-uploads sweep deletes it.
//
//  - SIGNING (signUpload) chooses the folder from the owner alone
//    (upload-folders.ts) and records who asked.
//  - SAVING (acceptUpload) accepts a client-reported public id only through
//    its row: signed by this server, of this kind, for this tenant and
//    event, not yet used. Its size is Cloudinary's, never the browser's.
//    Too large: refused, and the file requested for deletion.
//  - ATTACHING (attach) ties it to its owner, conditionally, so one upload
//    can't be saved twice.
//  - DELETING is only ever a request (requestDeletion), recorded in the
//    same transaction as the change that made the file unwanted (a
//    replacement saved, an event deleted). The worker does the deleting
//    (storage-deletion.worker.ts).
// ─────────────────────────────────────────

export const UNSAVED_UPLOAD_AFTER_MS = 24 * 60 * 60 * 1000;
// An image placed in a CANVAS design is uploaded the moment it's placed, and
// a design is often worked on over days (a weekend) before it's saved: it
// is kept 7 days unsaved. Gone after that, the save is 422 UPLOAD_NOT_FOUND.
// A starter design's image the same (the super admin works on one the same
// way), and a starter's image copied for an organiser is a DESIGN_ASSET.
export const DESIGN_ASSET_UNSAVED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const SEVEN_DAY_KINDS: StoredFileKind[] = ['DESIGN_ASSET', 'STARTER_ASSET'];

const RESOURCE_TYPE: Record<StoredFileResourceType, 'image' | 'video' | 'raw'> = { IMAGE: 'image', VIDEO: 'video', RAW: 'raw' };
export const DELIVERY: Record<StoredFileDeliveryType, CloudinaryDeliveryType> = { UPLOAD: 'upload', PRIVATE: 'private', AUTHENTICATED: 'authenticated' };

// The most a file of each kind may be: checked against Cloudinary's own
// figure at save, and when its notification arrives.
export const maxBytesFor = (kind: StoredFileKind, resourceType: StoredFileResourceType): number => {
  switch (kind) {
    case 'COVER': return EVENT_COVER_MAX_BYTES;
    case 'INVITATION_DESIGN': return INVITATION_DESIGN_MAX_BYTES;
    case 'FEEDBACK_LOGO': return FEEDBACK_LOGO_MAX_BYTES;
    case 'GUEST_DOCUMENT': return GUEST_DOCUMENT_CEILING_BYTES;
    case 'MEMORY_ITEM': return resourceType === 'VIDEO' ? MEMORY_ITEM_VIDEO_MAX_BYTES : MEMORY_ITEM_IMAGE_MAX_BYTES;
    case 'DESIGN_ASSET': return DESIGN_ASSET_MAX_BYTES;
    case 'DESIGN_RENDER': return DESIGN_RENDER_MAX_BYTES;
    case 'STARTER_ASSET': return STARTER_ASSET_MAX_BYTES;
    case 'STARTER_RENDER': return STARTER_RENDER_MAX_BYTES;
    case 'VENDOR_SPACE':
    case 'VENDOR_SERVICE':
    case 'VENDOR_PRODUCT': return VENDOR_MEDIA_MAX_BYTES;
    case 'GUIDE_VIDEO': return guideVideoMaxBytes();
    case 'ACTIVITY_PROOF': return ACTIVITY_PROOF_MAX_BYTES;
  }
};

// A starter design's files: the platform's, tied to a starter, never an event.
const STARTER_KINDS: ReadonlySet<StoredFileKind> = new Set(['STARTER_ASSET', 'STARTER_RENDER']);
export const isStarterKind = (kind: StoredFileKind): boolean => STARTER_KINDS.has(kind);

// A vendor space's images: tied to the space (and its service or product),
// never an event.
export const VENDOR_FILE_KINDS = ['VENDOR_SPACE', 'VENDOR_SERVICE', 'VENDOR_PRODUCT'] as const;
export type VendorStoredFileKind = (typeof VENDOR_FILE_KINDS)[number];
export const isVendorKind = (kind: StoredFileKind): kind is VendorStoredFileKind =>
  (VENDOR_FILE_KINDS as readonly StoredFileKind[]).includes(kind);

export type UploadedBy = { userId: string } | { inviteId: string };

export interface SignUploadInput {
  kind: Exclude<StoredFileKind, 'GUEST_DOCUMENT'>;
  tenantId: string;
  // The event the file belongs to; null only for a cover whose event
  // doesn't exist yet. A feedback logo names its feedback's event, though
  // it is stored in the tenant's folder.
  eventId: string | null;
  mediaType?: 'IMAGE' | 'VIDEO';
  uploadedBy: UploadedBy;
  // A starter design's file: the starter it is for (tenantId is then the
  // internal organisation's, eventId null).
  starterId?: string | null;
  // A vendor image (eventId null): its space, and the service or product
  // when it already exists. A listing image with no space yet is a new
  // space's; a service's or product's always has its space.
  vendorSpaceId?: string | null;
  vendorServiceId?: string | null;
  productId?: string | null;
  // A budget proof (eventId null): the entry it is for, and its activity.
  activityEntry?: { id: string; activityId: string } | null;
}

const signingSpec = (input: SignUploadInput): { folder: string; resourceType: StoredFileResourceType; allowedFormats: string } => {
  const { kind, tenantId, eventId } = input;
  const needEvent = (): string => {
    if (!eventId) throw new Error(`An event is required to sign a ${kind} upload`);
    return eventId;
  };
  const needStarter = (): string => {
    if (!input.starterId || eventId) throw new Error(`A starter, and no event, is required to sign a ${kind} upload`);
    return input.starterId;
  };
  const needSpace = (): string => {
    if (!input.vendorSpaceId || eventId) throw new Error(`A vendor space, and no event, is required to sign a ${kind} upload`);
    return input.vendorSpaceId;
  };
  switch (kind) {
    case 'COVER':
      return { folder: eventId ? eventFileFolder(tenantId, eventId, 'COVER') : tenantCoverFolder(tenantId), resourceType: 'IMAGE', allowedFormats: EVENT_COVER_ALLOWED_FORMATS };
    case 'MEMORY_ITEM':
      return input.mediaType === 'VIDEO'
        ? { folder: eventFileFolder(tenantId, needEvent(), 'MEMORY_ITEM'), resourceType: 'VIDEO', allowedFormats: MEMORY_ITEM_VIDEO_ALLOWED_FORMATS }
        : { folder: eventFileFolder(tenantId, needEvent(), 'MEMORY_ITEM'), resourceType: 'IMAGE', allowedFormats: MEMORY_ITEM_IMAGE_ALLOWED_FORMATS };
    case 'INVITATION_DESIGN':
      return { folder: eventFileFolder(tenantId, needEvent(), 'INVITATION_DESIGN'), resourceType: 'IMAGE', allowedFormats: INVITATION_DESIGN_ALLOWED_FORMATS };
    case 'FEEDBACK_LOGO':
      return { folder: feedbackLogoFolder(tenantId), resourceType: 'IMAGE', allowedFormats: FEEDBACK_LOGO_ALLOWED_FORMATS };
    case 'DESIGN_ASSET':
      return { folder: eventFileFolder(tenantId, needEvent(), 'DESIGN_ASSET'), resourceType: 'IMAGE', allowedFormats: DESIGN_ASSET_ALLOWED_FORMATS };
    case 'DESIGN_RENDER':
      return { folder: eventFileFolder(tenantId, needEvent(), 'DESIGN_RENDER'), resourceType: 'IMAGE', allowedFormats: DESIGN_RENDER_ALLOWED_FORMATS };
    case 'STARTER_ASSET':
      return { folder: starterAssetFolder(needStarter()), resourceType: 'IMAGE', allowedFormats: STARTER_ASSET_ALLOWED_FORMATS };
    case 'STARTER_RENDER':
      return { folder: starterPreviewFolder(needStarter()), resourceType: 'IMAGE', allowedFormats: STARTER_RENDER_ALLOWED_FORMATS };
    case 'VENDOR_SPACE':
      if (eventId) throw new Error(`No event may own a ${kind} upload`);
      return {
        folder: input.vendorSpaceId ? vendorFileFolder(tenantId, input.vendorSpaceId, kind) : tenantVendorListingFolder(tenantId),
        resourceType: 'IMAGE',
        allowedFormats: VENDOR_MEDIA_ALLOWED_FORMATS,
      };
    case 'VENDOR_SERVICE':
    case 'VENDOR_PRODUCT':
      return { folder: vendorFileFolder(tenantId, needSpace(), kind), resourceType: 'IMAGE', allowedFormats: VENDOR_MEDIA_ALLOWED_FORMATS };
    case 'GUIDE_VIDEO':
      if (eventId) throw new Error(`No event may own a ${kind} upload`);
      return { folder: guideVideoFolder(), resourceType: 'VIDEO', allowedFormats: GUIDE_VIDEO_ALLOWED_FORMATS };
    case 'ACTIVITY_PROOF':
      if (!input.activityEntry || eventId) throw new Error(`A budget entry, and no event, is required to sign a ${kind} upload`);
      return { folder: activityProofFolder(tenantId, input.activityEntry.activityId), resourceType: 'IMAGE', allowedFormats: ACTIVITY_PROOF_ALLOWED_FORMATS };
  }
};

// Cloudinary's signed upload notification (storage.router.ts), when this
// environment can be reached from Cloudinary. Signed with every upload, so
// the browser can't drop it. Unset (local development; or until the
// frontend posts every field in `params`): sizes come from an explicit
// call at save instead.
const notificationUrl = (): string | null => {
  const url = process.env.STORAGE_NOTIFICATION_URL?.trim();
  return url ? url : null;
};

const DEFAULT_NOT_FOUND_MESSAGE = "This upload couldn't be found. Please upload the file again.";

// Every save refusal for an upload that isn't this owner's, or was never
// uploaded: 422 UPLOAD_NOT_FOUND, whatever the route; only the words are
// the route's own.
export const uploadNotFound = (message: string = DEFAULT_NOT_FOUND_MESSAGE): HttpError =>
  new HttpError(422, message, STORAGE_ERROR_CODES.UPLOAD_NOT_FOUND);

const uploadNotReady = (): HttpError =>
  new HttpError(503, "We couldn't check your upload just now. Please try again in a moment.", STORAGE_ERROR_CODES.UPLOAD_NOT_READY);

export interface AcceptUploadInput {
  publicId: unknown;
  kind: StoredFileKind;
  resourceType: StoredFileResourceType;
  tenantId: string;
  // The event it is being saved to; null for a cover saved to a draft or a
  // new event's cover, which must then have been signed without one.
  eventId: string | null;
  // A wizard draft saving or materialising: a cover already ATTACHED to
  // this draft is accepted too.
  draftId?: string | null;
  // A starter design's file: only one signed for this starter (eventId null).
  starterId?: string | null;
  // A vendor image (eventId null): the space, service and product it is
  // being saved to, null for one being created in the same save. Accepted
  // only if signed for that space (or, for a listing image, for no space
  // yet), and for that service or product or none yet.
  vendorSpaceId?: string | null;
  vendorServiceId?: string | null;
  productId?: string | null;
  // A budget proof: only one signed for this entry (eventId null).
  activityEntryId?: string | null;
  // The route's own words for an upload that isn't this owner's or was never
  // uploaded; the refusal is always 422 UPLOAD_NOT_FOUND.
  notFoundMessage?: string;
  // The route's own refusal for a file over its kind's limit.
  tooLarge: (bytes: number) => HttpError;
  // Ask Cloudinary for the image's pixel size and format too, even when its
  // size is already known (one explicit call): for a caller that checks
  // them (a design's rendered card). Its format is recorded on the row.
  measureImage?: boolean;
  // The same for a video: its duration and pixel size.
  measureVideo?: boolean;
}

export interface AcceptedUpload {
  file: StoredFile;
  bytes: number;
  // With measureImage: Cloudinary's own figures.
  image?: { width: number | null; height: number | null; format: string | null };
  // With measureVideo: Cloudinary's own figures.
  video?: { width: number | null; height: number | null; durationSeconds: number | null };
}

export interface CopyFileInput {
  // The file to copy: its public id, type and (when it has a row) the row's
  // status. A legacy file with no row passes status null.
  source: { publicId: string; resourceType: StoredFileResourceType; status: StoredFileStatus | null };
  kind: 'COVER' | 'INVITATION_DESIGN' | 'DESIGN_ASSET' | 'DESIGN_RENDER';
  tenantId: string;
  // The event the copy will belong to: names its folder.
  eventId: string;
  uploadedByUserId: string;
  // The event already exists and the copy is an unsaved upload of it (a
  // starter's image copied for an organiser to edit): the row names the
  // event now, so the event's save accepts it and its unsaved-upload rules
  // apply. Otherwise (a duplicated event, not yet created) it names it when
  // the caller attaches it.
  forExistingEvent?: boolean;
}

export interface CopiedFile {
  fileId: string;
  publicId: string;
  secureUrl: string;
  bytes: number;
}

const fileCopyFailed = (): HttpError =>
  new HttpError(503, "We couldn't copy this event's images just now, so nothing was created. Please try again in a moment.", STORAGE_ERROR_CODES.FILE_COPY_FAILED);

const belongsTo = (file: StoredFile, input: AcceptUploadInput): boolean => {
  if (file.kind !== input.kind || file.tenantId !== input.tenantId || file.resourceType !== input.resourceType) return false;
  const usable = file.status === 'SIGNED' || file.status === 'UPLOADED' || (file.status === 'ATTACHED' && !!input.draftId && file.draftId === input.draftId);
  if (!usable) return false;
  // A starter's file only to the starter it was signed for, never an event.
  if (isStarterKind(input.kind)) return !!input.starterId && file.starterId === input.starterId && file.eventId === null && input.eventId === null;
  // A vendor image only to the space it was signed for (a listing image
  // signed before its space existed: to a new space of its tenant, as a
  // cover), and to its own service or product or one not yet made.
  if (isVendorKind(input.kind)) {
    if (file.eventId !== null || input.eventId !== null) return false;
    const space = input.vendorSpaceId ?? null;
    const spaceMatches = input.kind === 'VENDOR_SPACE'
      ? file.vendorSpaceId === null || file.vendorSpaceId === space
      : space !== null && file.vendorSpaceId === space;
    if (!spaceMatches) return false;
    if (input.kind === 'VENDOR_SPACE') return file.vendorServiceId === null && file.productId === null;
    const service = input.vendorServiceId ?? null;
    if (input.kind === 'VENDOR_SERVICE') return file.productId === null && (file.vendorServiceId === null || file.vendorServiceId === service);
    return service !== null && file.vendorServiceId === service && (file.productId === null || file.productId === (input.productId ?? null));
  }
  // A proof only to the budget entry it was signed for.
  if (input.kind === 'ACTIVITY_PROOF' && (!input.activityEntryId || file.activityEntryId !== input.activityEntryId)) return false;
  // A cover signed before its event existed may be saved to any event of
  // its tenant; every other file only to the event it was signed for.
  if (input.kind === 'COVER') return file.eventId === null || file.eventId === input.eventId;
  return file.eventId === input.eventId;
};

export const storedFileService = {
  // ── Signing ─────────────────────────────

  signUpload: async (input: SignUploadInput, db: Db = prisma): Promise<UploadSignatureResponse> => {
    const isGuideVideo = input.kind === 'GUIDE_VIDEO';
    const deliveryType: StoredFileDeliveryType = input.kind === 'ACTIVITY_PROOF' ? 'AUTHENTICATED' : 'UPLOAD';
    const { cloudName, apiKey, apiSecret } = isGuideVideo ? guideCloudinaryConfig() : requireCloudinaryConfig();
    const { folder, resourceType, allowedFormats } = signingSpec(input);
    const uuid = crypto.randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const notify = notificationUrl();

    // The row first: a file can't reach Cloudinary without one.
    await storedFileRepository.create({
      publicId: `${folder}/${uuid}`,
      cloudName: isGuideVideo ? cloudName : null,
      resourceType,
      deliveryType,
      kind: input.kind,
      tenantId: input.tenantId,
      eventId: input.eventId,
      uploadedByUserId: 'userId' in input.uploadedBy ? input.uploadedBy.userId : null,
      uploadedByInviteId: 'inviteId' in input.uploadedBy ? input.uploadedBy.inviteId : null,
      starterId: input.starterId ?? null,
      vendorSpaceId: input.vendorSpaceId ?? null,
      vendorServiceId: input.vendorServiceId ?? null,
      productId: input.productId ?? null,
      activityEntryId: input.activityEntry?.id ?? null,
    }, db);

    const signed: Record<string, string | number> = {
      allowed_formats: allowedFormats,
      folder,
      public_id: uuid,
      timestamp,
      // Signed, so the browser can't make a protected file a public one.
      ...(deliveryType !== 'UPLOAD' ? { type: DELIVERY[deliveryType] } : {}),
      ...(notify ? { notification_url: notify } : {}),
      // Its playback versions and poster, made in the background once uploaded.
      ...(isGuideVideo ? { eager: GUIDE_VIDEO_EAGER, eager_async: 'true' } : {}),
    };
    const signature = signCloudinaryParams(signed, apiSecret);

    return {
      signature,
      timestamp,
      apiKey,
      cloudName,
      uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/${RESOURCE_TYPE[resourceType]}/upload`,
      folder,
      publicId: uuid,
      allowedFormats,
      // Advisory: lets the browser refuse an oversized file before
      // uploading it. The real check is Cloudinary's own figure, at save.
      maxFileSizeBytes: maxBytesFor(input.kind, resourceType),
      // Every field to POST with the file, signed: the browser sends these
      // as they are. New signed fields (notification_url) arrive here
      // without a frontend change.
      params: {
        ...Object.fromEntries(Object.entries(signed).map(([k, v]) => [k, String(v)])),
        api_key: apiKey,
        signature,
      },
    };
  },

  // ── Saving ──────────────────────────────

  // The file behind a client-reported public id, with its real size, or a
  // refusal. Over its kind's limit: requested for deletion, then refused
  // with the caller's own error. Never deleted for any other refusal: a
  // file this check doesn't accept is not this request's to delete.
  acceptUpload: async (input: AcceptUploadInput, now: Date = new Date()): Promise<AcceptedUpload> => {
    const notFound = (): HttpError => uploadNotFound(input.notFoundMessage);
    if (typeof input.publicId !== 'string' || !input.publicId) throw notFound();
    const file = await storedFileRepository.findByPublicId(input.publicId);
    if (!file || !belongsTo(file, input)) throw notFound();

    let bytes = file.bytes;
    let image: AcceptedUpload['image'];
    let video: AcceptedUpload['video'];
    if (bytes === null || input.measureImage || input.measureVideo) {
      const measured = await explicitResource(file.publicId, RESOURCE_TYPE[file.resourceType], DELIVERY[file.deliveryType], {
        cloudName: file.cloudName,
        mediaMetadata: input.measureVideo === true,
      });
      if (!measured.ok && measured.notFound) {
        // Signed but never uploaded (or already gone): nothing to save.
        await storedFileRepository.requestDeletion({ id: file.id }, now);
        throw notFound();
      }
      if (!measured.ok) {
        console.error(`[storage] couldn't measure ${file.id}: ${measured.reason}`);
        throw uploadNotReady();
      }
      bytes = measured.bytes;
      await storedFileRepository.recordMeasured(file.id, bytes, measured.format, now);
      if (input.measureImage) image = { width: measured.width, height: measured.height, format: measured.format };
      if (input.measureVideo) video = { width: measured.width, height: measured.height, durationSeconds: measured.durationSeconds };
    }

    if (bytes > maxBytesFor(file.kind, file.resourceType)) {
      await storedFileRepository.requestDeletion({ id: file.id }, now);
      throw input.tooLarge(bytes);
    }
    return { file: { ...file, bytes, ...(image ? { format: image.format } : {}) }, bytes, ...(image ? { image } : {}), ...(video ? { video } : {}) };
  },

  // Ties an accepted file to its owner, inside the owner's own write. A
  // file used or released since it was accepted: the save is refused (and
  // rolled back with the transaction).
  attach: async (
    db: Db,
    fileId: string,
    owner: { eventId: string | null; draftId?: string | null; fromDraftId?: string | null; vendor?: VendorFileOwner | null },
    now: Date = new Date()
  ): Promise<void> => {
    const attached = await storedFileRepository.attach(
      fileId,
      { eventId: owner.eventId, draftId: owner.draftId ?? null, fromDraftId: owner.fromDraftId ?? null, vendor: owner.vendor ?? null },
      now,
      db
    );
    if (!attached) {
      throw new HttpError(409, 'This upload has already been saved.', STORAGE_ERROR_CODES.UPLOAD_ALREADY_USED);
    }
  },

  // ── Files this server uploads itself (guest documents) ──

  // The row, before the file is sent (SIGNED: not yet confirmed there).
  recordServerUpload: (data: NewStoredFile, db: Db = prisma): Promise<StoredFile> => storedFileRepository.create(data, db),

  // Its size, as Cloudinary confirmed it.
  recordMeasured: (db: Db, id: string, bytes: number, format: string | null, now: Date = new Date()): Promise<void> =>
    storedFileRepository.recordMeasured(id, bytes, format, now, db),

  // ── Copying (a duplicated event's cover and design) ──

  // A new, independent file with the same contents as `source`, in the
  // copy's own event folder, with its own row: written (SIGNED) before
  // Cloudinary is asked, then UPLOADED with Cloudinary's size. Its eventId
  // stays null until the caller attaches it inside the write that creates
  // the event (the event doesn't exist yet; the folder already names it).
  //
  // null, with nothing written, when the source is gone: its row deleted or
  // requested for deletion (an archived event's purge), or Cloudinary no
  // longer has it. Cloudinary unreachable or refusing: 503
  // FILE_COPY_FAILED, the new row (if any) requested for deletion.
  copyFile: async (input: CopyFileInput, now: Date = new Date()): Promise<CopiedFile | null> => {
    const { source } = input;
    if (source.status === 'DELETE_REQUESTED' || source.status === 'DELETED') return null;
    const resourceType = RESOURCE_TYPE[source.resourceType];
    if (resourceType === 'raw') throw new Error('Only image and video files are copied');

    const found = await explicitResource(source.publicId, resourceType, 'upload');
    if (!found.ok && found.notFound) return null;
    if (!found.ok || !found.secureUrl) {
      console.error(`[storage] couldn't read a file to copy: ${found.ok ? 'no delivery URL' : found.reason}`);
      throw fileCopyFailed();
    }

    const publicId = `${eventFileFolder(input.tenantId, input.eventId, input.kind)}/${crypto.randomUUID()}`;
    const row = await storedFileRepository.create({
      publicId,
      resourceType: source.resourceType,
      deliveryType: 'UPLOAD',
      kind: input.kind,
      tenantId: input.tenantId,
      eventId: input.forExistingEvent ? input.eventId : null,
      uploadedByUserId: input.uploadedByUserId,
    });
    const copied = await copyAssetFromUrl(found.secureUrl, publicId, resourceType);
    if (!copied.ok) {
      // Cloudinary may have stored it before the answer was lost: the row
      // makes sure it is deleted either way.
      await storedFileRepository.requestDeletion({ id: row.id }, now);
      console.error(`[storage] couldn't copy file ${row.id}: ${copied.reason}`);
      throw fileCopyFailed();
    }
    await storedFileRepository.recordMeasured(row.id, copied.bytes, copied.format, now);
    return { fileId: row.id, publicId, secureUrl: copied.secureUrl, bytes: copied.bytes };
  },

  // ── Deleting ────────────────────────────

  // The id of the StoredFile for a file whose owner names none (a legacy
  // row is written: storedFileRepository.ensureLegacy).
  ensureRecorded: (db: Db, data: NewStoredFile, now: Date = new Date()): Promise<string> =>
    storedFileRepository.ensureLegacy(data, now, db),

  // Recorded, never done here: the worker deletes. Pass the transaction of
  // the change that made the files unwanted, so the two land together.
  requestDeletion: (db: Db, where: Prisma.StoredFileWhereInput, now: Date = new Date()): Promise<number> =>
    storedFileRepository.requestDeletion(where, now, db),

  // An archived vendor owner's images (storage retention, rule 6): every
  // vendor file of that space, service or product still kept, requested in
  // the claim's transaction. Returns their ids, for an immediate delete.
  requestVendorFiles: async (
    db: Db,
    owner: { tenantId: string; vendorSpaceId?: string; vendorServiceId?: string; productId?: string },
    now: Date = new Date()
  ): Promise<string[]> => {
    const ids = await storedFileRepository.findIdsOpenForDeletion({ ...owner, kind: { in: [...VENDOR_FILE_KINDS] } }, db);
    if (ids.length > 0) await storedFileRepository.requestDeletion({ id: { in: ids } }, now, db);
    return ids;
  },

  // Memory Hub items whose files are to go (an archived event's purge, the
  // 7-day rule for rejected and removed items): each item's StoredFile
  // requested for deletion, a legacy row written first for an item that
  // names none. In the caller's transaction, with the items' own claim.
  // Returns the files' ids, for an immediate delete.
  requestItemFiles: async (
    db: Db,
    items: { id: string; cloudinaryPublicId: string; mediaType: 'IMAGE' | 'VIDEO'; storedFileId: string | null }[],
    owner: { tenantId: string; eventId: string },
    now: Date = new Date()
  ): Promise<string[]> => {
    const fileIds: string[] = [];
    for (const item of items) {
      let fileId = item.storedFileId;
      if (!fileId) {
        fileId = await storedFileRepository.ensureLegacy({
          publicId: item.cloudinaryPublicId,
          resourceType: item.mediaType === 'VIDEO' ? 'VIDEO' : 'IMAGE',
          deliveryType: 'UPLOAD',
          kind: 'MEMORY_ITEM',
          tenantId: owner.tenantId,
          eventId: owner.eventId,
        }, now, db);
        await storedFileRepository.linkMemoryItem(item.id, fileId, db);
      }
      fileIds.push(fileId);
    }
    if (fileIds.length > 0) await storedFileRepository.requestDeletion({ id: { in: fileIds } }, now, db);
    return fileIds;
  },

  // The file a record named before it was replaced (an old cover, design or
  // logo): requested for deletion, unless it is the file now kept.
  requestReplacedDeletion: async (db: Db, oldFileId: string | null | undefined, keptFileId: string | null | undefined, now: Date = new Date()): Promise<void> => {
    if (!oldFileId || oldFileId === keptFileId) return;
    await storedFileRepository.requestDeletion({ id: oldFileId }, now, db);
  },

  // POST /api/storage/files/release (and the guest's): the uploader drops
  // an upload they never saved (picked another cover, removed it from the
  // queue). Only their own, only while SIGNED or UPLOADED; anything else is
  // the same 404, so the answer never says whose a file is. Releasing again
  // is a no-op. Returns the released file's id, for an immediate delete.
  release: async (by: UploadedBy, publicId: unknown, now: Date = new Date()): Promise<string> => {
    const notFound = new HttpError(404, "This upload couldn't be found.", STORAGE_ERROR_CODES.UPLOAD_NOT_FOUND);
    if (typeof publicId !== 'string' || !publicId) throw notFound;
    const file = await storedFileRepository.findByPublicId(publicId);
    const mine = !!file && ('userId' in by ? file.uploadedByUserId === by.userId : file.uploadedByInviteId === by.inviteId);
    if (!file || !mine) throw notFound;
    if (file.status === 'DELETE_REQUESTED' || file.status === 'DELETED') return file.id;
    if (file.status !== 'SIGNED' && file.status !== 'UPLOADED') throw notFound;
    await storedFileRepository.requestDeletion({ id: file.id, status: { in: ['SIGNED', 'UPLOADED'] } }, now);
    return file.id;
  },

  // Uploads never saved within 24 hours (a design image: 7 days, see
  // DESIGN_ASSET_UNSAVED_AFTER_MS). A guest document with its GuestDocument
  // row is the documents sweep's (guest-document.service.ts); one that never
  // got a row (its upload or its row failed) is this one's.
  sweepUnsaved: (now: Date = new Date()): Promise<number> =>
    storedFileRepository.requestDeletion(
      {
        status: { in: ['SIGNED', 'UPLOADED'] },
        guestDocument: { is: null },
        OR: [
          { kind: { notIn: SEVEN_DAY_KINDS }, signedAt: { lt: new Date(now.getTime() - UNSAVED_UPLOAD_AFTER_MS) } },
          { kind: { in: SEVEN_DAY_KINDS }, signedAt: { lt: new Date(now.getTime() - DESIGN_ASSET_UNSAVED_AFTER_MS) } },
        ],
      },
      now
    ),

  // ── Cloudinary's upload notification ───

  // Already signature-checked (storage.router.ts). Records the real size of
  // a file still SIGNED; one over its kind's limit is requested for
  // deletion at once, before anyone tries to save it. Anything else (an
  // unknown public id, another kind of notification) is acknowledged and
  // ignored, so Cloudinary stops retrying.
  handleUploadNotification: async (body: unknown, now: Date = new Date()): Promise<'recorded' | 'too_large' | 'ignored'> => {
    if (!body || typeof body !== 'object') return 'ignored';
    const n = body as { notification_type?: unknown; public_id?: unknown; bytes?: unknown; format?: unknown };
    if (n.notification_type !== 'upload' || typeof n.public_id !== 'string' || typeof n.bytes !== 'number') return 'ignored';
    const file = await storedFileRepository.findByPublicId(n.public_id);
    if (!file || file.status !== 'SIGNED') return 'ignored';
    await storedFileRepository.recordMeasured(file.id, n.bytes, typeof n.format === 'string' ? n.format : null, now);
    if (n.bytes > maxBytesFor(file.kind, file.resourceType)) {
      await storedFileRepository.requestDeletion({ id: file.id }, now);
      return 'too_large';
    }
    return 'recorded';
  },
};
