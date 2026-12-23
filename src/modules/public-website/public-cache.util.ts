import { type Response } from 'express';
import { API_KEY_HEADER } from '../api-key/api-key.types.js';

// ─────────────────────────────────────────
//  THE PUBLIC API'S CACHING (Ticket 18, Round 2; Levy, 23 Dec)
//
//  Two layers, each at most 60 seconds:
//   - a short server cache: the answer to one route and its parsed
//     parameters (coordinates already rounded to 2 decimal places,
//     public-query.util.ts), in memory on this instance, for
//     PUBLIC_API_CACHE_TTL_MS (default 60,000; 0 turns it off). At most
//     MAX_ENTRIES answers, the oldest dropped first;
//   - Cache-Control: public, max-age=60 on every successful answer, and
//     Vary: X-Api-Key, so a shared cache keeps one copy per key.
//  So the website shows a change (an event switched off, a plan lapsed, a
//  vendor hidden) at most about 2 minutes late: up to 60 seconds in the
//  server's cache, then up to 60 in the browser's. Every rule is still
//  checked on each search the server actually runs.
//
//  Only searches are cached, never a refusal: the key, origin, rate limit,
//  feature and parameter checks run before the cache on every request. A
//  vendor profile found not visible (404) is remembered the same way, so it
//  too may show up to the same limit late.
// ─────────────────────────────────────────

export const PUBLIC_MAX_AGE_SECONDS = 60;
const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 60_000;
const MAX_ENTRIES = 1_000;

const ttlMs = (): number => {
  const raw = process.env['PUBLIC_API_CACHE_TTL_MS'];
  if (raw === undefined || raw.trim() === '') return DEFAULT_TTL_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_TTL_MS) : DEFAULT_TTL_MS;
};

const entries = new Map<string, { expiresAt: number; value: unknown }>();

// One stable key for a route and its parsed parameters, whatever order they
// came in.
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

export const publicCacheKey = (route: string, params: unknown): string => `${route} ${stable(params)}`;

// The cached answer while it is fresh, else compute it (and keep it).
export const cachedPublicAnswer = async <T>(key: string, compute: () => Promise<T>, now: number = Date.now()): Promise<T> => {
  const ttl = ttlMs();
  if (ttl > 0) {
    const hit = entries.get(key);
    if (hit && hit.expiresAt > now) return hit.value as T;
    if (hit) entries.delete(key);
  }
  const value = await compute();
  if (ttl > 0) {
    if (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(key, { expiresAt: now + ttl, value });
  }
  return value;
};

// For tests.
export const clearPublicCache = (): void => entries.clear();

// The headers every successful public answer carries.
export const setPublicCacheHeaders = (res: Response): void => {
  res.set('Cache-Control', `public, max-age=${PUBLIC_MAX_AGE_SECONDS}`);
  res.vary(API_KEY_HEADER);
};
