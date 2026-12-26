import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../../shared/errors/http-error.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { hashToken } from '../auth/device-token.util.js';
import { apiKeyRepository } from './api-key.repository.js';
import { API_KEY_ERROR_CODES as CODES, API_KEY_HEADER } from './api-key.types.js';

// ─────────────────────────────────────────
//  THE PUBLIC API'S GATE (Ticket 18, Round 1)
//
//  Every /public/v1 route runs these, in order (publicApiGuard):
//  1. requireApiKey: the X-Api-Key header names a key that exists and isn't
//     revoked (401 API_KEY_REQUIRED without one, 401 API_KEY_INVALID for a
//     wrong or revoked one: the two can't be told apart). Only PUBLISHABLE
//     keys are accepted: SECRET is reserved, and refused as invalid until
//     its own round. A publishable key works only from its allowedOrigins:
//     the request's Origin must be one of them exactly (403
//     API_KEY_ORIGIN_NOT_ALLOWED; no Origin at all is refused too, since
//     the website calls from a browser). The Origin header proves nothing
//     outside a browser: a publishable key is public by design, reads only
//     public data, and the rate limits below are what bound its use.
//  2. The rate limits, per key (429 API_KEY_RATE_LIMITED): one caller (an
//     IP) on a key, then the key as a whole. The first comes first so one
//     visitor can't spend the whole website's budget. Per minute: the
//     caller's from PUBLIC_API_RATE_LIMIT_PER_IP (default 60), the key's
//     its own rateLimitPerMinute (default 10,000; every visitor of the
//     website shares its one key, so this is the whole site's budget), set
//     by the super admin and read with the key on every request, so a
//     change applies at once. In memory, like every limiter here
//     (rate-limit.middleware.ts): one instance only.
//  3. recordApiKeyUse: lastUsedAt, at most once a minute per key
//     (LAST_USED_RESOLUTION_MS). A failure to record never fails the
//     request.
// ─────────────────────────────────────────

const WINDOW_MS = 60 * 1000;
export const DEFAULT_RATE_LIMIT_PER_IP = 60;

const limitFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

export const requireApiKey = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  try {
    const presented = req.get(API_KEY_HEADER)?.trim();
    if (!presented) {
      throw new HttpError(401, `This request needs an API key, in the ${API_KEY_HEADER} header.`, CODES.REQUIRED);
    }
    const key = await apiKeyRepository.findByHash(hashToken(presented));
    if (!key || key.revokedAt !== null || key.kind !== 'PUBLISHABLE') {
      throw new HttpError(401, "This API key isn't valid.", CODES.INVALID);
    }
    const origin = req.get('Origin');
    if (!origin || !key.allowedOrigins.includes(origin)) {
      throw new HttpError(403, "This API key can't be used from this website.", CODES.ORIGIN_NOT_ALLOWED);
    }
    req.apiKey = { id: key.id, name: key.name, kind: key.kind, rateLimitPerMinute: key.rateLimitPerMinute };
    next();
  } catch (err) {
    next(err);
  }
};

export const rateLimited = (_req: Request, res: Response): void => {
  res.status(429).json({ status: 'error', message: 'Too many requests. Please try again in a minute.', code: CODES.RATE_LIMITED });
};

export const apiKeyCallerLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: () => limitFromEnv('PUBLIC_API_RATE_LIMIT_PER_IP', DEFAULT_RATE_LIMIT_PER_IP),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `api-key-ip:${req.apiKey!.id}:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  handler: rateLimited,
});

export const apiKeyLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: (req) => req.apiKey!.rateLimitPerMinute,
  // The caller's limit already sent the headers.
  standardHeaders: false,
  legacyHeaders: false,
  keyGenerator: (req) => `api-key:${req.apiKey!.id}`,
  handler: rateLimited,
});

export const recordApiKeyUse = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  try {
    await apiKeyRepository.recordUse(req.apiKey!.id, new Date());
  } catch (err) {
    console.error('[api key] could not record a key’s last use:', err);
    reportError(err);
  }
  next();
};

export const publicApiGuard = [requireApiKey, apiKeyCallerLimiter, apiKeyLimiter, recordApiKeyUse];
