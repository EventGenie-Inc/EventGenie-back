import { type GuideFolder, type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { requireCloudinaryConfig } from '../../shared/cloudinary/cloudinary.client.js';
import { guidePosterUrls, guideVideoUrls } from '../../shared/cloudinary/guide-video-delivery.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS, type AdminAuditAction } from '../admin-audit/admin-audit.types.js';
import { storedFileService } from '../storage/stored-file.service.js';
import { storageDeletionWorker } from '../storage/storage-deletion.worker.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { guideVideoMaxBytes } from '../upload/upload-constants.js';
import { type UploadSignatureResponse } from '../upload/upload.types.js';
import { guideRepository, type GuideVideoRow } from './guide.repository.js';
import { parseFolderChanges, parseNewFolder, parseNewVideo, parseOrder, parseVideoChanges } from './guide-input.util.js';
import { GUIDE_ERROR_CODES as CODES, type AdminGuideFolder, type AdminGuideVideo, type PublicGuideFolder } from './guide.types.js';

// ─────────────────────────────────────────
//  THE GET STARTED GUIDE (Ticket 19, Round 1; Levy, 27 Dec)
//
//  How-to videos in folders on e-velope's website: made here by the super
//  admin, read by anyone through GET /public/v1/guide.
//
//  A video is uploaded straight to Cloudinary with a signature from
//  signVideoUpload, then saved with createVideo, like every upload
//  (stored-file.service.ts): video formats only, in <env>/platform/guide/,
//  its size Cloudinary's own figure, one over the limit refused and
//  deleted. Its StoredFile is held by the internal e-velope organisation.
//  Removing a video requests its file's deletion in the same transaction,
//  and the storage worker deletes it at once, or retries until it can.
//
//  A folder or video starts unpublished. The website shows a published
//  video only while its folder is published too. A new or moved video goes
//  last in its folder. Every change is audited.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;

const folderNotFound = (): HttpError => new HttpError(404, 'Guide folder not found', CODES.FOLDER_NOT_FOUND);
const videoNotFound = (): HttpError => new HttpError(404, 'Guide video not found', CODES.VIDEO_NOT_FOUND);

const megabytes = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');

const internalTenantId = async (): Promise<string> => {
  const tenant = await tenantRepository.findInternal();
  // Made by the custom tiers migration; never deleted.
  if (!tenant) throw new Error('The internal e-velope organisation is missing');
  return tenant.id;
};

const cloudOf = (video: GuideVideoRow): string => video.storedFile.cloudName ?? requireCloudinaryConfig().cloudName;
const urlsOf = (video: GuideVideoRow) => guideVideoUrls(cloudOf(video), video.storedFile.publicId);

const toAdminVideo = (v: GuideVideoRow): AdminGuideVideo => ({
  id: v.id,
  folderId: v.folderId,
  title: v.title,
  description: v.description,
  sortOrder: v.sortOrder,
  isPublished: v.isPublished,
  publicId: v.storedFile.publicId,
  bytes: v.storedFile.bytes,
  durationSeconds: v.durationSeconds,
  width: v.width,
  height: v.height,
  createdAt: v.createdAt,
  updatedAt: v.updatedAt,
  ...urlsOf(v),
});

const toAdminFolder = (f: GuideFolder, videos: GuideVideoRow[]): AdminGuideFolder => ({
  id: f.id,
  name: f.name,
  description: f.description,
  sortOrder: f.sortOrder,
  isPublished: f.isPublished,
  createdAt: f.createdAt,
  updatedAt: f.updatedAt,
  videos: videos.map(toAdminVideo),
});

const audit = (tx: Tx, actorUserId: string, action: AdminAuditAction, details: Record<string, unknown>) =>
  adminAuditService.record({ actorUserId, tenantId: null, action, details }, tx);

// { field: { from, to } } for what really changes.
const changesOf = <T extends object>(before: T, input: Partial<T>): Record<string, { from: unknown; to: unknown }> =>
  Object.fromEntries(
    (Object.keys(input) as (keyof T & string)[]).filter((k) => input[k] !== before[k]).map((k) => [k, { from: before[k], to: input[k] }])
  );

export const guideService = {
  // ── The super admin's ───────────────────

  list: async (): Promise<AdminGuideFolder[]> => (await guideRepository.list(false)).map((f) => toAdminFolder(f, f.videos)),

  createFolder: (body: unknown, actorUserId: string): Promise<AdminGuideFolder> => {
    const input = parseNewFolder(body);
    return guideRepository.withLock(async (tx) => {
      const sortOrder = await guideRepository.nextFolderOrder(tx);
      const folder = await guideRepository.createFolder({ ...input, sortOrder, createdById: actorUserId, updatedById: actorUserId }, tx);
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_FOLDER_CREATED, { folderId: folder.id, name: folder.name, isPublished: folder.isPublished });
      return toAdminFolder(folder, []);
    });
  },

  updateFolder: async (id: string, body: unknown, actorUserId: string): Promise<AdminGuideFolder> => {
    const input = parseFolderChanges(body);
    await guideRepository.withLock(async (tx) => {
      const before = await guideRepository.findFolder(id, tx);
      if (!before) throw folderNotFound();
      const folder = await guideRepository.updateFolder(id, { ...input, updatedById: actorUserId }, tx);
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_FOLDER_UPDATED, { folderId: id, name: folder.name, changes: changesOf(before, input) });
    });
    const saved = (await guideService.list()).find((f) => f.id === id);
    if (!saved) throw folderNotFound();
    return saved;
  },

  removeFolder: (id: string, actorUserId: string): Promise<null> =>
    guideRepository.withLock(async (tx) => {
      const folder = await guideRepository.findFolder(id, tx);
      if (!folder) throw folderNotFound();
      const count = (await guideRepository.videoIds(id, tx)).length;
      if (count > 0) {
        throw new HttpError(
          409,
          `This folder still has ${count} ${count === 1 ? 'video' : 'videos'}. Move or remove ${count === 1 ? 'it' : 'them'} first.`,
          CODES.FOLDER_NOT_EMPTY
        );
      }
      await guideRepository.deleteFolder(id, tx);
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_FOLDER_DELETED, { folderId: id, name: folder.name });
      return null;
    }),

  reorderFolders: async (body: unknown, actorUserId: string): Promise<AdminGuideFolder[]> => {
    await guideRepository.withLock(async (tx) => {
      const folderIds = parseOrder(body, 'folderIds', await guideRepository.folderIds(tx));
      for (const [sortOrder, id] of folderIds.entries()) await guideRepository.updateFolder(id, { sortOrder }, tx);
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_FOLDERS_REORDERED, { folderIds });
    });
    return guideService.list();
  },

  // The browser posts the file with every field of `params`, then saves it
  // with createVideo; one never saved is deleted after a day.
  signVideoUpload: async (actorUserId: string): Promise<UploadSignatureResponse> =>
    storedFileService.signUpload({
      kind: 'GUIDE_VIDEO',
      tenantId: await internalTenantId(),
      eventId: null,
      mediaType: 'VIDEO',
      uploadedBy: { userId: actorUserId },
    }),

  createVideo: async (body: unknown, actorUserId: string): Promise<AdminGuideVideo> => {
    const { publicId, folderId, durationSeconds, ...input } = parseNewVideo(body);
    if (!(await guideRepository.findFolder(folderId))) throw folderNotFound();
    // Asks Cloudinary, so before the lock.
    const { file, video } = await storedFileService.acceptUpload({
      publicId,
      kind: 'GUIDE_VIDEO',
      resourceType: 'VIDEO',
      tenantId: await internalTenantId(),
      eventId: null,
      measureVideo: true,
      tooLarge: (bytes) =>
        new HttpError(
          422,
          `This video is too large (${megabytes(bytes)} MB). A guide video can be at most ${megabytes(guideVideoMaxBytes())} MB.`,
          CODES.VIDEO_TOO_LARGE
        ),
    });
    const seconds = video?.durationSeconds ?? durationSeconds;
    return guideRepository.withLock(async (tx) => {
      if (!(await guideRepository.findFolder(folderId, tx))) throw folderNotFound();
      await storedFileService.attach(tx, file.id, { eventId: null });
      const saved = await guideRepository.createVideo(
        {
          ...input,
          folderId,
          storedFileId: file.id,
          sortOrder: await guideRepository.nextVideoOrder(folderId, tx),
          durationSeconds: seconds === null ? null : Math.max(1, Math.round(seconds)),
          width: video?.width ?? null,
          height: video?.height ?? null,
          createdById: actorUserId,
          updatedById: actorUserId,
        },
        tx
      );
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_VIDEO_CREATED, {
        videoId: saved.id, folderId, title: saved.title, isPublished: saved.isPublished, bytes: saved.storedFile.bytes,
      });
      return toAdminVideo(saved);
    });
  },

  // Its title, description, published flag, and folder (a move).
  updateVideo: (id: string, body: unknown, actorUserId: string): Promise<AdminGuideVideo> => {
    const input = parseVideoChanges(body);
    return guideRepository.withLock(async (tx) => {
      const before = await guideRepository.findVideo(id, tx);
      if (!before) throw videoNotFound();
      const moving = input.folderId !== undefined && input.folderId !== before.folderId;
      if (moving && !(await guideRepository.findFolder(input.folderId!, tx))) throw folderNotFound();
      const saved = await guideRepository.updateVideo(
        id,
        { ...input, ...(moving && { sortOrder: await guideRepository.nextVideoOrder(input.folderId!, tx) }), updatedById: actorUserId },
        tx
      );
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_VIDEO_UPDATED, { videoId: id, title: saved.title, changes: changesOf(before, input) });
      return toAdminVideo(saved);
    });
  },

  reorderVideos: async (folderId: string, body: unknown, actorUserId: string): Promise<AdminGuideFolder> => {
    await guideRepository.withLock(async (tx) => {
      if (!(await guideRepository.findFolder(folderId, tx))) throw folderNotFound();
      const videoIds = parseOrder(body, 'videoIds', await guideRepository.videoIds(folderId, tx));
      for (const [sortOrder, id] of videoIds.entries()) await guideRepository.updateVideo(id, { sortOrder }, tx);
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_VIDEOS_REORDERED, { folderId, videoIds });
    });
    const saved = (await guideService.list()).find((f) => f.id === folderId);
    if (!saved) throw folderNotFound();
    return saved;
  },

  removeVideo: async (id: string, actorUserId: string): Promise<null> => {
    const fileId = await guideRepository.withLock(async (tx) => {
      const video = await guideRepository.findVideo(id, tx);
      if (!video) throw videoNotFound();
      await guideRepository.deleteVideo(id, tx);
      await storedFileService.requestDeletion(tx, { id: video.storedFileId });
      await audit(tx, actorUserId, ADMIN_AUDIT_ACTIONS.GUIDE_VIDEO_DELETED, { videoId: id, folderId: video.folderId, title: video.title });
      return video.storedFileId;
    });
    await storageDeletionWorker.deleteNow([fileId]);
    return null;
  },

  // ── The website's ───────────────────────

  // Published folders in order, each with its published videos in order (a
  // folder with none yet: an empty list).
  publicGuide: async (): Promise<PublicGuideFolder[]> =>
    (await guideRepository.list(true)).map((f) => ({
      id: f.id,
      name: f.name,
      description: f.description,
      videos: f.videos.map((v) => ({
        id: v.id,
        title: v.title,
        description: v.description,
        durationSeconds: v.durationSeconds,
        width: v.width,
        height: v.height,
        ...urlsOf(v),
        // In the sizes the website shows, in place of the large one.
        ...guidePosterUrls(cloudOf(v), v.storedFile.publicId, v.width),
      })),
    })),
};
