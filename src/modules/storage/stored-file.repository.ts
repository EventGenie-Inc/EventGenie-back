import { Prisma, type StoredFile, type StoredFileDeliveryType, type StoredFileKind, type StoredFileResourceType, type StoredFileStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Db = Prisma.TransactionClient | typeof prisma;

// ─────────────────────────────────────────
//  STORED FILE REPOSITORY — Prisma only (storage module).
//
//  Status only moves forward (see the model in schema.prisma). Every write
//  that moves it is conditional on the status it moves from, so two
//  requests racing on one file can't both win.
// ─────────────────────────────────────────

const OPEN_FOR_DELETION: StoredFileStatus[] = ['SIGNED', 'UPLOADED', 'ATTACHED'];

export interface NewStoredFile {
  publicId: string;
  // The Cloudinary account it is in; null or absent: the main one.
  cloudName?: string | null;
  resourceType: StoredFileResourceType;
  deliveryType: StoredFileDeliveryType;
  kind: StoredFileKind;
  tenantId: string;
  eventId: string | null;
  uploadedByUserId?: string | null;
  uploadedByInviteId?: string | null;
  // A starter design's file (STARTER_ASSET, STARTER_RENDER).
  starterId?: string | null;
  // A vendor image's owners (VENDOR_SPACE, VENDOR_SERVICE, VENDOR_PRODUCT).
  vendorSpaceId?: string | null;
  vendorServiceId?: string | null;
  productId?: string | null;
  // The budget entry a proof is for (ACTIVITY_PROOF).
  activityEntryId?: string | null;
}

// A vendor image's owners, set when it is attached.
export interface VendorFileOwner {
  vendorSpaceId: string;
  vendorServiceId?: string | null;
  productId?: string | null;
}

export interface ClaimedFile {
  id: string;
  publicId: string;
  cloudName: string | null;
  resourceType: StoredFileResourceType;
  deliveryType: StoredFileDeliveryType;
  deleteAttempts: number;
}

export const storedFileRepository = {
  create: (data: NewStoredFile, db: Db = prisma) =>
    db.storedFile.create({ data: { ...data, status: 'SIGNED' } }),

  findByPublicId: (publicId: string, db: Db = prisma) =>
    db.storedFile.findUnique({ where: { publicId } }),

  findById: (id: string, db: Db = prisma) =>
    db.storedFile.findUnique({ where: { id } }),

  // Its real size, known: from Cloudinary's notification or an explicit
  // call. A SIGNED file becomes UPLOADED; any other keeps its status.
  recordMeasured: async (id: string, bytes: number, format: string | null, now: Date, db: Db = prisma): Promise<void> => {
    await db.storedFile.updateMany({ where: { id, status: 'SIGNED' }, data: { status: 'UPLOADED', uploadedAt: now } });
    await db.storedFile.update({ where: { id }, data: { bytes, format } });
  },

  // ATTACHED to its owner: from SIGNED or UPLOADED, or from ATTACHED to
  // the draft named (a wizard draft's cover becoming its event's). Returns
  // whether this call attached it: false means it was used or released in
  // the meantime.
  attach: async (
    id: string,
    owner: { eventId: string | null; draftId: string | null; fromDraftId?: string | null; vendor?: VendorFileOwner | null },
    now: Date,
    db: Db = prisma
  ): Promise<boolean> => {
    const from: Prisma.StoredFileWhereInput[] = [{ status: { in: ['SIGNED', 'UPLOADED'] } }];
    if (owner.fromDraftId) from.push({ status: 'ATTACHED', draftId: owner.fromDraftId });
    const vendor = owner.vendor
      ? { vendorSpaceId: owner.vendor.vendorSpaceId, vendorServiceId: owner.vendor.vendorServiceId ?? null, productId: owner.vendor.productId ?? null }
      : {};
    const { count } = await db.storedFile.updateMany({
      where: { id, OR: from },
      data: { status: 'ATTACHED', attachedAt: now, eventId: owner.eventId, draftId: owner.draftId, ...vendor },
    });
    return count === 1;
  },

  // The ids of the files matching `where` still kept (not yet requested).
  findIdsOpenForDeletion: async (where: Prisma.StoredFileWhereInput, db: Db = prisma): Promise<string[]> =>
    (await db.storedFile.findMany({ where: { AND: [where, { status: { in: OPEN_FOR_DELETION } }] }, select: { id: true } })).map((f) => f.id),

  // Marks every file matching `where` that is still kept for deletion.
  // The worker deletes it (storage-deletion.worker.ts). Returns the count.
  requestDeletion: async (where: Prisma.StoredFileWhereInput, now: Date, db: Db = prisma): Promise<number> =>
    (await db.storedFile.updateMany({
      where: { AND: [where, { status: { in: OPEN_FOR_DELETION } }] },
      data: { status: 'DELETE_REQUESTED', deleteRequestedAt: now, nextDeleteAttemptAt: null },
    })).count,

  // A file whose owner never had a row (a Memory Hub item the backfill
  // couldn't match, or one written outside the upload flow): a legacy row
  // for it, ATTACHED, so it can be requested for deletion like any other.
  // An existing row with the same public id is kept as it is. Returns the id.
  ensureLegacy: async (data: NewStoredFile, now: Date, db: Db = prisma): Promise<string> =>
    (await db.storedFile.upsert({
      where: { publicId: data.publicId },
      create: { ...data, status: 'ATTACHED', legacy: true, signedAt: now, attachedAt: now },
      update: {},
      select: { id: true },
    })).id,

  linkMemoryItem: (itemId: string, fileId: string, db: Db = prisma) =>
    db.memoryItem.update({ where: { id: itemId }, data: { storedFileId: fileId } }),

  // Closed without being sent to Cloudinary: a file a pipeline won't send
  // (a Memory Hub item outside its event's folder).
  markDeletedWhere: async (where: Prisma.StoredFileWhereInput, now: Date, db: Db = prisma): Promise<number> =>
    (await db.storedFile.updateMany({
      where: { AND: [where, { status: { not: 'DELETED' } }] },
      data: { status: 'DELETED', deletedAt: now, nextDeleteAttemptAt: null },
    })).count,

  // ── The worker ────────────────────────────

  // Claims up to `limit` files due for deletion, by taking a lease on them
  // (nextDeleteAttemptAt = leaseUntil) in one statement: SKIP LOCKED, so two
  // workers on two servers never take the same file. Every kind, guest
  // documents and purged Memory Hub media included: this is the one path a
  // file is deleted by. `ids`: only these (an immediate delete).
  //
  // The due rows are picked in a MATERIALIZED CTE, which runs once. Not
  // `UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)`:
  // on a plan that runs that subquery once per outer row (a nested-loop
  // semi join, which stale statistics on a new or emptied table invite),
  // each run skips the rows the UPDATE already changed and returns the next
  // ones, so a claim of 20 took all 60 due rows. `db`: a transaction (the
  // test that pins that plan).
  claimDue: (now: Date, leaseUntil: Date, limit: number, ids?: string[], db: Db = prisma): Promise<ClaimedFile[]> =>
    db.$queryRaw<ClaimedFile[]>`
      WITH due AS MATERIALIZED (
        SELECT s."id" FROM "StoredFile" s
        WHERE s."status" = 'DELETE_REQUESTED'
          AND (s."nextDeleteAttemptAt" IS NULL OR s."nextDeleteAttemptAt" <= ${now})
          ${ids ? Prisma.sql`AND s."id" IN (${Prisma.join(ids.length ? ids : [''])})` : Prisma.empty}
        ORDER BY s."deleteRequestedAt" ASC NULLS FIRST
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "StoredFile" AS f SET "nextDeleteAttemptAt" = ${leaseUntil}
      FROM due WHERE f."id" = due."id"
      RETURNING f."id", f."publicId", f."cloudName", f."resourceType", f."deliveryType", f."deleteAttempts"`,

  // A guest document's row records it too (deletedAt), in the same
  // transaction: its file is gone.
  markDeleted: async (ids: string[], now: Date): Promise<number> =>
    ids.length === 0
      ? 0
      : prisma.$transaction(async (tx) => {
          const { count } = await tx.storedFile.updateMany({
            where: { id: { in: ids }, status: 'DELETE_REQUESTED' },
            data: { status: 'DELETED', deletedAt: now, nextDeleteAttemptAt: null, lastDeleteError: null },
          });
          await tx.guestDocument.updateMany({
            where: { storedFileId: { in: ids }, deletedAt: null },
            data: { deletedAt: now, lastDeleteError: null },
          });
          return count;
        }),

  recordFailure: async (id: string, attempts: number, nextAttemptAt: Date, reason: string): Promise<void> => {
    await prisma.storedFile.updateMany({
      where: { id, status: 'DELETE_REQUESTED' },
      data: { deleteAttempts: attempts, nextDeleteAttemptAt: nextAttemptAt, lastDeleteError: reason.slice(0, 500) },
    });
    await prisma.guestDocument.updateMany({ where: { storedFileId: id, deletedAt: null }, data: { lastDeleteError: reason.slice(0, 500) } });
  },

  // ── Reconciliation ────────────────────────

  // Every row whose public id starts with `prefix`, in pages (a cursor on id).
  findByPrefixPage: (prefix: string, afterId: string | null, take: number): Promise<Pick<StoredFile, 'id' | 'publicId' | 'status' | 'bytes' | 'kind'>[]> =>
    prisma.storedFile.findMany({
      where: { publicId: { startsWith: prefix }, ...(afterId ? { id: { gt: afterId } } : {}) },
      select: { id: true, publicId: true, status: true, bytes: true, kind: true },
      orderBy: { id: 'asc' },
      take,
    }),
};
