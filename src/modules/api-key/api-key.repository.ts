import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Db = Prisma.TransactionClient | typeof prisma;

// Every column but the hash, and who made it. Read keys only through here.
const viewSelect = {
  id: true,
  name: true,
  kind: true,
  keyPrefix: true,
  allowedOrigins: true,
  rateLimitPerMinute: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  createdBy: { select: { id: true, email: true } },
} as const satisfies Prisma.ApiKeySelect;

export type ApiKeyViewRow = Prisma.ApiKeyGetPayload<{ select: typeof viewSelect }>;

// A last use is written at most this often per key, so a busy website
// doesn't write the row on every request.
export const LAST_USED_RESOLUTION_MS = 60 * 1000;

export const apiKeyRepository = {
  create: (data: Prisma.ApiKeyUncheckedCreateInput, db: Db = prisma): Promise<ApiKeyViewRow> =>
    db.apiKey.create({ data, select: viewSelect }),

  findAll: (db: Db = prisma): Promise<ApiKeyViewRow[]> =>
    db.apiKey.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: viewSelect }),

  findById: (id: string, db: Db = prisma): Promise<ApiKeyViewRow | null> =>
    db.apiKey.findUnique({ where: { id }, select: viewSelect }),

  // The middleware's lookup, by the presented key's hash.
  findByHash: (keyHash: string) =>
    prisma.apiKey.findUnique({
      where: { keyHash },
      select: { id: true, name: true, kind: true, allowedOrigins: true, rateLimitPerMinute: true, revokedAt: true },
    }),

  // Only a key not yet revoked (a revoked key is never changed). Returns
  // how many rows changed (0 or 1).
  update: async (id: string, data: { name?: string; rateLimitPerMinute?: number }, db: Db = prisma): Promise<number> =>
    (await db.apiKey.updateMany({ where: { id, revokedAt: null }, data })).count,

  // Only a key not yet revoked: a revoke racing another is refused, not
  // recorded twice. Returns how many rows changed (0 or 1).
  revoke: async (id: string, now: Date, db: Db = prisma): Promise<number> =>
    (await db.apiKey.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } })).count,

  recordUse: (id: string, now: Date) =>
    prisma.apiKey.updateMany({
      where: { id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_RESOLUTION_MS) } }] },
      data: { lastUsedAt: now },
    }),
};
