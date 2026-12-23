import { type VendorCategory } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { VENDOR_CATEGORIES } from './vendor-categories.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, type DiscoveryQuery } from './vendor-discovery.js';

// ─────────────────────────────────────────
//  DISCOVERY'S QUERY PARAMETERS (Ticket 16, Round 6), from a plain query
//  object (Express's req.query, or ticket 18's public route's), to the
//  engine's input (vendor-discovery.ts). 400 on anything it can't read.
//
//   q            text: the name, description or a service's name
//   category     a service category, repeated or comma-separated
//   latitude     with longitude: nearest first, distanceKm and ringKm
//   longitude
//   region       text matched against the area ("Suburb, City"); not
//                with coordinates
//   radius       km, a hard cap (at most 200); needs a coordinate location
//   page         from 1; with pageSize (default 25, at most 100). Neither
//   pageSize     sent: every result
// ─────────────────────────────────────────

type Query = Record<string, unknown>;

const MAX_TEXT_CHARS = 200;

const strings = (value: unknown): string[] =>
  value === undefined ? [] : (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');

const one = (query: Query, key: string): string | undefined => {
  const values = strings(query[key]);
  if (query[key] !== undefined && values.length === 0) throw new HttpError(400, `${key} must be text.`);
  return values[0];
};

// Also the public events search's q and region (Ticket 18, Round 2).
export const parseQueryText = (query: Query, key: string): string | undefined => {
  const raw = one(query, key)?.trim();
  return raw ? raw.slice(0, MAX_TEXT_CHARS) : undefined;
};
const text = parseQueryText;

const number = (query: Query, key: string): number | undefined => {
  const raw = one(query, key)?.trim();
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new HttpError(400, `${key} must be a number.`);
  return n;
};

const positiveInteger = (query: Query, key: string, max?: number): number | undefined => {
  const n = number(query, key);
  if (n === undefined) return undefined;
  if (!Number.isInteger(n) || n < 1 || (max !== undefined && n > max)) {
    throw new HttpError(400, max ? `${key} must be a whole number from 1 to ${max}.` : `${key} must be a whole number from 1.`);
  }
  return n;
};

export const parseCategories = (query: Query): VendorCategory[] | undefined => {
  const values = strings(query['category']).flatMap((v) => v.split(',')).map((v) => v.trim().toUpperCase()).filter(Boolean);
  if (values.length === 0) return undefined;
  const unknown = values.filter((v) => !(VENDOR_CATEGORIES as string[]).includes(v));
  if (unknown.length > 0) throw new HttpError(400, `category must be one or more of ${VENDOR_CATEGORIES.join(', ')}.`);
  return [...new Set(values)] as VendorCategory[];
};

export const parseCoordinates = (query: Query): { latitude: number; longitude: number } | undefined => {
  const latitude = number(query, 'latitude');
  const longitude = number(query, 'longitude');
  if (latitude === undefined && longitude === undefined) return undefined;
  if (latitude === undefined || longitude === undefined) throw new HttpError(400, 'Send both latitude and longitude, or neither.');
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new HttpError(400, 'latitude must be from -90 to 90 and longitude from -180 to 180.');
  }
  return { latitude, longitude };
};

export const parseRadius = (query: Query): number | undefined => {
  const radius = number(query, 'radius');
  if (radius !== undefined && radius <= 0) throw new HttpError(400, 'radius must be more than 0 km.');
  return radius;
};

export const parsePaging = (query: Query): DiscoveryQuery['paging'] => {
  const page = positiveInteger(query, 'page');
  const pageSize = positiveInteger(query, 'pageSize', MAX_PAGE_SIZE);
  if (page === undefined && pageSize === undefined) return undefined;
  return { page: page ?? 1, pageSize: pageSize ?? DEFAULT_PAGE_SIZE };
};

// The whole query. eventLocated: the location comes from an event
// (GET /api/vendors/nearby?eventId), so none may be sent, and a radius may.
export const parseDiscoveryQuery = (query: Query, opts: { eventLocated?: boolean } = {}): DiscoveryQuery => {
  const coordinates = parseCoordinates(query);
  const region = text(query, 'region');
  const radiusKm = parseRadius(query);
  if (opts.eventLocated && (coordinates || region)) {
    throw new HttpError(400, 'Send eventId, or a location (latitude and longitude, or region), not both.');
  }
  if (coordinates && region) throw new HttpError(400, 'Send latitude and longitude, or region, not both.');
  if (radiusKm !== undefined && !coordinates && !opts.eventLocated) {
    throw new HttpError(400, 'radius needs latitude and longitude.');
  }
  const q = text(query, 'q');
  const categories = parseCategories(query);
  const paging = parsePaging(query);
  return {
    ...(q && { q }),
    ...(categories && { categories }),
    ...(coordinates ? { location: coordinates } : region ? { location: { region } } : {}),
    ...(radiusKm !== undefined && { radiusKm }),
    ...(paging && { paging }),
  };
};
