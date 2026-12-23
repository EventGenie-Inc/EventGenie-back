import { type ApiKeyKind } from '@prisma/client';

// ─────────────────────────────────────────
//  PUBLIC API KEYS (Ticket 18, Round 1)
// ─────────────────────────────────────────

export const API_KEY_ERROR_CODES = {
  // The public API's refusals (api-key.middleware.ts).
  REQUIRED: 'API_KEY_REQUIRED',
  INVALID: 'API_KEY_INVALID',
  ORIGIN_NOT_ALLOWED: 'API_KEY_ORIGIN_NOT_ALLOWED',
  RATE_LIMITED: 'API_KEY_RATE_LIMITED',
  // The super admin's (api-key.service.ts).
  NOT_FOUND: 'API_KEY_NOT_FOUND',
  NAME_REQUIRED: 'API_KEY_NAME_REQUIRED',
  KIND_INVALID: 'API_KEY_KIND_INVALID',
  KIND_NOT_AVAILABLE: 'API_KEY_KIND_NOT_AVAILABLE',
  ORIGINS_INVALID: 'API_KEY_ORIGINS_INVALID',
  RATE_LIMIT_INVALID: 'API_KEY_RATE_LIMIT_INVALID',
  NOTHING_TO_UPDATE: 'API_KEY_NOTHING_TO_UPDATE',
  ALREADY_REVOKED: 'API_KEY_ALREADY_REVOKED',
} as const;

// The header a key travels in. Express reads headers case-insensitively.
export const API_KEY_HEADER = 'X-Api-Key';

// A key as the super admin sees it: never the key or its hash, only its
// first characters.
export interface ApiKeyView {
  id: string;
  name: string;
  kind: ApiKeyKind;
  keyPrefix: string;
  allowedOrigins: string[];
  // The whole key's budget, requests a minute across every visitor.
  rateLimitPerMinute: number;
  createdBy: { id: string; email: string };
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  status: 'ACTIVE' | 'REVOKED';
}

// POST /api/admin/api-keys's answer: the view and, this once, the key.
export type CreatedApiKey = ApiKeyView & { key: string };

export interface CreateApiKeyInput {
  name?: unknown;
  kind?: unknown;
  allowedOrigins?: unknown;
  rateLimitPerMinute?: unknown;
}

// PATCH /api/admin/api-keys/:id: either or both. The origins and kind are
// fixed for a key's life (make a new key to change them).
export interface UpdateApiKeyInput {
  name?: unknown;
  rateLimitPerMinute?: unknown;
}

// What the middleware puts on the request for the routes after it.
export interface RequestApiKey {
  id: string;
  name: string;
  kind: ApiKeyKind;
  rateLimitPerMinute: number;
}

declare global {
  namespace Express {
    interface Request {
      // Set by requireApiKey on the public API's routes only.
      apiKey?: RequestApiKey;
    }
  }
}
