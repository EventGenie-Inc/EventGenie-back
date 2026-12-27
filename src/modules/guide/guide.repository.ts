import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// ─────────────────────────────────────────
//  THE GUIDE — Prisma only. The platform's, so no tenant scoping: every
//  write is a super admin's, and the one public read takes published only.
// ─────────────────────────────────────────

const ORDER = [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.GuideVideoOrderByWithRelationInput[];
const WITH_FILE = { storedFile: { select: { publicId: true, cloudName: true, bytes: true } } } as const;

export type GuideVideoRow = Prisma.GuideVideoGetPayload<{ include: typeof WITH_FILE }>;

export const guideRepository = {
  // Every write, one at a time: an order, a move and a removal each depend on
  // what is in the folders at that moment.
  withLock: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('get-started-guide', 0))`;
        return fn(tx);
      },
      { maxWait: 10_000, timeout: 30_000 }
    ),

  list: (publishedOnly: boolean) => {
    const where = publishedOnly ? { isPublished: true } : {};
    return prisma.guideFolder.findMany({
      where,
      orderBy: [...ORDER],
      include: { videos: { where, orderBy: [...ORDER], include: WITH_FILE } },
    });
  },

  findFolder: (id: string, db: Db = prisma) => db.guideFolder.findUnique({ where: { id } }),
  folderIds: async (db: Db): Promise<string[]> => (await db.guideFolder.findMany({ select: { id: true } })).map((f) => f.id),
  nextFolderOrder: async (db: Db): Promise<number> => ((await db.guideFolder.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1,
  createFolder: (data: Prisma.GuideFolderUncheckedCreateInput, db: Db) => db.guideFolder.create({ data }),
  updateFolder: (id: string, data: Prisma.GuideFolderUncheckedUpdateInput, db: Db) => db.guideFolder.update({ where: { id }, data }),
  deleteFolder: (id: string, db: Db) => db.guideFolder.delete({ where: { id } }),

  findVideo: (id: string, db: Db = prisma): Promise<GuideVideoRow | null> => db.guideVideo.findUnique({ where: { id }, include: WITH_FILE }),
  videoIds: async (folderId: string, db: Db): Promise<string[]> =>
    (await db.guideVideo.findMany({ where: { folderId }, select: { id: true } })).map((v) => v.id),
  nextVideoOrder: async (folderId: string, db: Db): Promise<number> =>
    ((await db.guideVideo.aggregate({ where: { folderId }, _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1,
  createVideo: (data: Prisma.GuideVideoUncheckedCreateInput, db: Db): Promise<GuideVideoRow> => db.guideVideo.create({ data, include: WITH_FILE }),
  updateVideo: (id: string, data: Prisma.GuideVideoUncheckedUpdateInput, db: Db): Promise<GuideVideoRow> =>
    db.guideVideo.update({ where: { id }, data, include: WITH_FILE }),
  deleteVideo: (id: string, db: Db) => db.guideVideo.delete({ where: { id } }),
};
