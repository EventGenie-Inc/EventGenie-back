import { HttpError } from '../../shared/errors/http-error.js';
import { DEFAULT_PAGE_SIZE, type DiscoveryQuery } from '../vendor/vendor-discovery.js';
import { parseCoordinates, parseDiscoveryQuery, parsePaging, parseQueryText } from '../vendor/vendor-discovery-query.util.js';
import { roundPublicCoordinate } from '../vendor/vendor-area.util.js';

// ─────────────────────────────────────────
//  THE PUBLIC API'S QUERY PARAMETERS (Ticket 18, Round 2; Levy, 23 Dec)
//
//  The in-app parsers (vendor-discovery-query.util.ts), with two public rules
//  on top:
//   - always paged: page from 1 (default 1), pageSize 1 to 100 (default 25),
//     so a public call never pulls everything;
//   - coordinates rounded to 2 decimal places (about 1 km) BEFORE searching,
//     so a cached answer (public-cache.util.ts, keyed by the rounded values)
//     is exactly what that search computes.
// ─────────────────────────────────────────

type Query = Record<string, unknown>;

export type Coordinates = { latitude: number; longitude: number };

const rounded = (c: Coordinates): Coordinates => ({
  latitude: roundPublicCoordinate(c.latitude),
  longitude: roundPublicCoordinate(c.longitude),
});

const alwaysPaged = (query: Query): { page: number; pageSize: number } =>
  parsePaging(query) ?? { page: 1, pageSize: DEFAULT_PAGE_SIZE };

// GET /public/v1/vendors: exactly the in-app parameters (q, category,
// latitude and longitude or region, radius, page, pageSize).
export const parsePublicVendorQuery = (query: Query): DiscoveryQuery & { paging: { page: number; pageSize: number } } => {
  const parsed = parseDiscoveryQuery(query);
  const location = parsed.location && 'latitude' in parsed.location ? rounded(parsed.location) : parsed.location;
  return { ...parsed, ...(location && { location }), paging: alwaysPaged(query) };
};

// GET /public/v1/vendors/:id: an optional location, for the distance.
export const parsePublicProfileLocation = (query: Query): Coordinates | undefined => {
  const coordinates = parseCoordinates(query);
  return coordinates && rounded(coordinates);
};

export interface PublicEventQuery {
  q?: string;
  location?: Coordinates | { region: string };
  paging: { page: number; pageSize: number };
}

// GET /public/v1/events: q, latitude and longitude or region, page and
// pageSize. Anything else the vendors take (category, radius) isn't an
// event search's: a 400, so a typo isn't silently ignored.
export const parsePublicEventQuery = (query: Query): PublicEventQuery => {
  for (const key of ['category', 'radius']) {
    if (query[key] !== undefined) throw new HttpError(400, `${key} isn't a parameter of the events search.`);
  }
  const coordinates = parseCoordinates(query);
  const region = parseQueryText(query, 'region');
  if (coordinates && region) throw new HttpError(400, 'Send latitude and longitude, or region, not both.');
  const q = parseQueryText(query, 'q');
  return {
    ...(q && { q }),
    ...(coordinates ? { location: rounded(coordinates) } : region ? { location: { region } } : {}),
    paging: alwaysPaged(query),
  };
};
