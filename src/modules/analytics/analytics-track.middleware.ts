import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../../shared/errors/http-error.js';
import { isAllowedOrigin } from '../../shared/utils/allowed-origins.util.js';
import { apiKeyLimiter, rateLimited, recordApiKeyUse, requireApiKey } from '../api-key/api-key.middleware.js';
import { API_KEY_ERROR_CODES, API_KEY_HEADER } from '../api-key/api-key.types.js';

// ─────────────────────────────────────────
//  WHO MAY SEND THE BEACON (Ticket 18, Round 5)
//
//  With an X-Api-Key: the same key check as every public read, so a wrong or
//  revoked key, or one from another origin, is refused even from our own
//  pages. Without one: only a browser on one of e-velope's own sites, by
//  its Origin (allowed-origins.util.ts: the app and the API are on different
//  hosts, so "our own pages" is that list, not the same host). No key and no
//  Origin is refused.
//
//  Its own limit per address, so beacons never use up a visitor's reads; a
//  key's whole budget is shared with them. An Origin proves nothing outside
//  a browser: these limits and the repeat rule are what bound made-up counts.
// ─────────────────────────────────────────

export const TRACKS_PER_IP_PER_MINUTE = 120;

const requireKeyOrOwnPage = (req: Request, res: Response, next: NextFunction): void => {
  if (req.get(API_KEY_HEADER) !== undefined) {
    void requireApiKey(req, res, next);
    return;
  }
  const origin = req.get('Origin');
  next(origin && isAllowedOrigin(origin) ? undefined : new HttpError(401, `This request needs an API key, in the ${API_KEY_HEADER} header.`, API_KEY_ERROR_CODES.REQUIRED));
};

const trackLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: TRACKS_PER_IP_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `track:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  handler: rateLimited,
});

type Middleware = (req: Request, res: Response, next: NextFunction) => unknown;
const withKey = (middleware: Middleware): Middleware => (req, res, next) => (req.apiKey ? middleware(req, res, next) : next());

export const trackGuard = [requireKeyOrOwnPage, trackLimiter, withKey(apiKeyLimiter), withKey(recordApiKeyUse)];
