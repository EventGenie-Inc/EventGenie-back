import crypto from 'node:crypto';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { hashToken } from '../auth/device-token.util.js';
import { isAllowedOrigin } from '../../shared/utils/allowed-origins.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { apiKeyRepository, type ApiKeyViewRow } from './api-key.repository.js';
import {
  API_KEY_ERROR_CODES as CODES,
  type ApiKeyView,
  type CreateApiKeyInput,
  type CreatedApiKey,
  type UpdateApiKeyInput,
} from './api-key.types.js';

// ─────────────────────────────────────────
//  PUBLIC API KEYS — the super admin's side (Ticket 18, Round 1)
//
//  POST   /api/admin/api-keys             make one; the key is in this answer only
//  GET    /api/admin/api-keys             every key, newest first, its prefix only
//  PATCH  /api/admin/api-keys/:id         change its name or its rate limit
//  POST   /api/admin/api-keys/:id/revoke  refuse it from now on (never deleted)
//
//  A key is "evl_pk_" and 43 random base64url characters (32 bytes). Only
//  its SHA-256 is stored (hashToken, as device tokens are: a key this long
//  can't be guessed, so a slow hash buys nothing) and its first 14
//  characters, to tell keys apart. Making, changing and revoking are
//  audited (API_KEY_CREATED, API_KEY_UPDATED, API_KEY_REVOKED) in the same
//  transaction as the change, never with the key.
//
//  Each key has its own rate limit, rateLimitPerMinute (default 10,000):
//  the whole key's budget across every visitor, since every visitor of the
//  website shares its one publishable key. The per-visitor limit (60 a
//  minute) is separate (api-key.middleware.ts).
//
//  Only PUBLISHABLE keys can be made: SECRET is reserved for real
//  integrations, built later on the same table. A publishable key names the
//  exact origins it works from, each one this server's CORS check already
//  allows (allowed-origins.util.ts: FRONTEND_BASE_URL's origin and
//  ALLOWED_ORIGINS): no other origin could ever reach the API, so a key
//  naming one would never work.
// ─────────────────────────────────────────

const KEY_PREFIXES = { PUBLISHABLE: 'evl_pk_', SECRET: 'evl_sk_' } as const;
const KEY_RANDOM_BYTES = 32;
export const KEY_PREFIX_LENGTH = 14;
const NAME_MAX_LENGTH = 60;
const MAX_ORIGINS = 10;
export const DEFAULT_KEY_RATE_LIMIT_PER_MINUTE = 10_000;
export const MAX_KEY_RATE_LIMIT_PER_MINUTE = 1_000_000;

const toView = (row: ApiKeyViewRow): ApiKeyView => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  keyPrefix: row.keyPrefix,
  allowedOrigins: row.allowedOrigins,
  rateLimitPerMinute: row.rateLimitPerMinute,
  createdBy: { id: row.createdBy.id, email: row.createdBy.email },
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
  status: row.revokedAt ? 'REVOKED' : 'ACTIVE',
});

const parseName = (raw: unknown): string => {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > NAME_MAX_LENGTH) {
    throw new HttpError(422, `Give the key a name of up to ${NAME_MAX_LENGTH} characters.`, CODES.NAME_REQUIRED);
  }
  return name;
};

const parseKind = (raw: unknown): 'PUBLISHABLE' => {
  if (raw === undefined || raw === 'PUBLISHABLE') return 'PUBLISHABLE';
  if (raw === 'SECRET') throw new HttpError(422, "Secret keys aren't available yet. Make a publishable key.", CODES.KIND_NOT_AVAILABLE);
  throw new HttpError(422, 'The kind must be PUBLISHABLE.', CODES.KIND_INVALID);
};

// One origin exactly as a browser sends it: scheme, host and port, nothing
// more ("https://www.e-velope.co.za", never ".../" or a path).
const parseOrigin = (raw: unknown): string => {
  const invalid = (why: string) => new HttpError(422, why, CODES.ORIGINS_INVALID);
  if (typeof raw !== 'string' || !raw.trim()) throw invalid('Each allowed origin must be a web address, like https://www.e-velope.co.za.');
  const value = raw.trim();
  let origin: string;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('not http');
    origin = url.origin;
  } catch {
    throw invalid(`${value} isn't a web address, like https://www.e-velope.co.za.`);
  }
  if (origin !== value) {
    throw invalid(`Give ${value} as its origin only, ${origin}: no path and no trailing slash.`);
  }
  if (!isAllowedOrigin(origin)) {
    throw invalid(`${origin} isn't one of this server's own websites, so a key can't be used from it.`);
  }
  return origin;
};

const parseOrigins = (raw: unknown): string[] => {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(422, 'Name at least one website the key will be used from.', CODES.ORIGINS_INVALID);
  }
  if (raw.length > MAX_ORIGINS) {
    throw new HttpError(422, `A key can name at most ${MAX_ORIGINS} websites.`, CODES.ORIGINS_INVALID);
  }
  return [...new Set(raw.map(parseOrigin))];
};

// A whole number of requests a minute, 1 to 1,000,000.
const parseRateLimit = (raw: unknown): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_KEY_RATE_LIMIT_PER_MINUTE) {
    throw new HttpError(
      422,
      `The rate limit must be a whole number of requests a minute, from 1 to ${MAX_KEY_RATE_LIMIT_PER_MINUTE.toLocaleString('en-ZA')}.`,
      CODES.RATE_LIMIT_INVALID
    );
  }
  return raw;
};

const notFound = (): HttpError => new HttpError(404, 'API key not found', CODES.NOT_FOUND);

export const apiKeyService = {
  create: async (body: CreateApiKeyInput, actorUserId: string): Promise<CreatedApiKey> => {
    const input = body && typeof body === 'object' ? body : {};
    const name = parseName(input.name);
    const kind = parseKind(input.kind);
    const allowedOrigins = parseOrigins(input.allowedOrigins);
    const rateLimitPerMinute =
      input.rateLimitPerMinute === undefined ? DEFAULT_KEY_RATE_LIMIT_PER_MINUTE : parseRateLimit(input.rateLimitPerMinute);

    const key = `${KEY_PREFIXES[kind]}${crypto.randomBytes(KEY_RANDOM_BYTES).toString('base64url')}`;
    const keyPrefix = key.slice(0, KEY_PREFIX_LENGTH);

    const created = await prisma.$transaction(async (tx) => {
      const row = await apiKeyRepository.create(
        { name, kind, keyHash: hashToken(key), keyPrefix, allowedOrigins, rateLimitPerMinute, createdByUserId: actorUserId },
        tx
      );
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: null,
          action: ADMIN_AUDIT_ACTIONS.API_KEY_CREATED,
          details: { apiKeyId: row.id, name, kind, keyPrefix, allowedOrigins, rateLimitPerMinute },
        },
        tx
      );
      return row;
    });
    return { ...toView(created), key };
  },

  list: async (): Promise<ApiKeyView[]> => (await apiKeyRepository.findAll()).map(toView),

  // Its name or its rate limit, or both; audited with what changed. A
  // revoked key can't be changed (409). Sending the values it already has
  // changes nothing and records nothing.
  update: async (id: string, body: UpdateApiKeyInput, actorUserId: string): Promise<ApiKeyView> => {
    const input = body && typeof body === 'object' ? body : {};
    if (input.name === undefined && input.rateLimitPerMinute === undefined) {
      throw new HttpError(422, 'Send a new name or rate limit for the key.', CODES.NOTHING_TO_UPDATE);
    }
    const name = input.name === undefined ? undefined : parseName(input.name);
    const rateLimitPerMinute = input.rateLimitPerMinute === undefined ? undefined : parseRateLimit(input.rateLimitPerMinute);

    const key = await apiKeyRepository.findById(id);
    if (!key) throw notFound();
    const alreadyRevoked = new HttpError(409, "This key has been revoked, so it can't be changed.", CODES.ALREADY_REVOKED);
    if (key.revokedAt) throw alreadyRevoked;

    const changes: Record<string, { from: string | number; to: string | number }> = {};
    if (name !== undefined && name !== key.name) changes['name'] = { from: key.name, to: name };
    if (rateLimitPerMinute !== undefined && rateLimitPerMinute !== key.rateLimitPerMinute) {
      changes['rateLimitPerMinute'] = { from: key.rateLimitPerMinute, to: rateLimitPerMinute };
    }
    if (Object.keys(changes).length === 0) return toView(key);

    const updated = await prisma.$transaction(async (tx) => {
      const data = {
        ...(changes['name'] && name !== undefined && { name }),
        ...(changes['rateLimitPerMinute'] && rateLimitPerMinute !== undefined && { rateLimitPerMinute }),
      };
      if ((await apiKeyRepository.update(id, data, tx)) === 0) throw alreadyRevoked;
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: null,
          action: ADMIN_AUDIT_ACTIONS.API_KEY_UPDATED,
          details: { apiKeyId: id, keyPrefix: key.keyPrefix, changes },
        },
        tx
      );
      return apiKeyRepository.findById(id, tx);
    });
    return toView(updated!);
  },

  revoke: async (id: string, actorUserId: string, now: Date = new Date()): Promise<ApiKeyView> => {
    const key = await apiKeyRepository.findById(id);
    if (!key) throw notFound();
    const alreadyRevoked = new HttpError(409, 'This key has already been revoked.', CODES.ALREADY_REVOKED);
    if (key.revokedAt) throw alreadyRevoked;

    const revoked = await prisma.$transaction(async (tx) => {
      if ((await apiKeyRepository.revoke(id, now, tx)) === 0) throw alreadyRevoked;
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: null,
          action: ADMIN_AUDIT_ACTIONS.API_KEY_REVOKED,
          details: { apiKeyId: id, name: key.name, keyPrefix: key.keyPrefix },
        },
        tx
      );
      return apiKeyRepository.findById(id, tx);
    });
    return toView(revoked!);
  },
};
