import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { HttpError } from '../../shared/errors/http-error.js';
import { hereSuggestPlaces } from '../../shared/geocoding/here.client.js';
import { apiKeyLimiter, rateLimited, recordApiKeyUse, requireApiKey } from '../api-key/api-key.middleware.js';
import { parseQueryText } from '../vendor/vendor-discovery-query.util.js';

// ─────────────────────────────────────────
//  THE PUBLIC WEBSITE'S PLACE SEARCH (Ticket 18, Round 4b)
//
//  GET /public/v1/places/suggest?q=: places in South Africa from HERE, with
//  their coordinates, for a visitor to search events and vendors from. HERE
//  is called here only, so its key never reaches a browser.
//
//  - The answer is an allowlist: { id, label, lat, lng }, at most 8.
//  - Each query (letter case and spacing aside) is asked of HERE once a day:
//    kept in memory on this instance, the least recently used dropped first,
//    and visitors asking the same thing at once share one call. An answer
//    missing a place whose lookup failed isn't kept, nor is a failure.
//  - HERE failing, or taking more than 3 seconds in all: 503
//    PLACES_UNAVAILABLE. Its own message is logged, never sent.
//  - The limit per visitor is this route's own, so typing a place never uses
//    up the visitor's reads; the key's whole budget is shared with them.
// ─────────────────────────────────────────

const MIN_QUERY_LENGTH = 2;
const MAX_PLACES = 8;
const HERE_DEADLINE_MS = 3_000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5_000;

export const PLACES_PER_IP_PER_MINUTE = 30;
export const PLACES_UNAVAILABLE = 'PLACES_UNAVAILABLE';

export interface PublicPlace {
  id: string;
  label: string;
  lat: number;
  lng: number;
}

const placesLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: PLACES_PER_IP_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `places:${req.apiKey!.id}:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  handler: rateLimited,
});

// publicApiGuard, with this route's own limit per visitor.
export const placesGuard = [requireApiKey, placesLimiter, apiKeyLimiter, recordApiKeyUse];

const cache = new Map<string, { expiresAt: number; places: PublicPlace[] }>();
const inFlight = new Map<string, Promise<PublicPlace[]>>();

// For tests.
export const clearPlacesCache = (): void => cache.clear();

const askHere = async (query: string): Promise<PublicPlace[]> => {
  try {
    const { places: found, complete } = await hereSuggestPlaces(query, {
      limit: MAX_PLACES,
      signal: AbortSignal.timeout(HERE_DEADLINE_MS),
    });
    const places = found.map((p) => ({ id: p.id, label: p.label, lat: p.latitude, lng: p.longitude }));
    if (complete) {
      if (cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(query, { expiresAt: Date.now() + CACHE_TTL_MS, places });
    }
    return places;
  } catch (err) {
    console.error('[HERE places]', err instanceof Error ? err.message : err);
    throw new HttpError(503, "Place search isn't available right now. Please try again in a moment.", PLACES_UNAVAILABLE);
  }
};

export const suggestPublicPlaces = async (params: Record<string, unknown>): Promise<PublicPlace[]> => {
  const query = (parseQueryText(params, 'q') ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
  if (query.length < MIN_QUERY_LENGTH) {
    throw new HttpError(400, `q must be at least ${MIN_QUERY_LENGTH} characters.`);
  }

  const hit = cache.get(query);
  if (hit) {
    cache.delete(query);
    if (hit.expiresAt > Date.now()) {
      cache.set(query, hit); // now the most recently used
      return hit.places;
    }
  }

  const pending = inFlight.get(query);
  if (pending) return pending;
  const asked = askHere(query).finally(() => inFlight.delete(query));
  inFlight.set(query, asked);
  return asked;
};
