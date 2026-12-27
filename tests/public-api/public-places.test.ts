import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createActor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { clearPlacesCache, PLACES_PER_IP_PER_MINUTE } from '../../src/modules/public-website/public-places.service.js';
import { clearWaitingCounts, waitingCounts } from '../../src/modules/analytics/analytics-buffer.js';
import { ALLOWED, STAGING, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 4b: GET /public/v1/places/suggest, places in South
//  Africa from HERE (mocked: fetch is stubbed, nothing leaves the machine).
// ─────────────────────────────────────────

const PATH = '/public/v1/places/suggest';
const HERE_KEY = `here-secret-${randomUUID()}`;
const HERE_TEXT = 'HERE internal detail';

let superAdmin: Actor;
let key: string;
let calls: URL[];
let respond: (url: URL, signal: AbortSignal | undefined) => Promise<Response> | Response;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: `here:place:${n}`,
  title: `Place ${n}`,
  resultType: 'locality',
  address: { label: `Place ${n}, South Africa`, countryCode: 'ZAF' },
  position: { lat: -33 - n / 100, lng: 18 + n / 100 },
  distance: 12,
  ...over,
});
const isLookup = (url: URL) => url.hostname.startsWith('lookup.');
const suggest = (q: string | undefined, k: string | null = key, origin?: string | null) =>
  publicGet(PATH, k, q === undefined ? {} : { q }, ...(origin === undefined ? [] : [origin]));

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
}, 60_000);

afterAll(async () => {
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 60_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('HERE_API_KEY', HERE_KEY);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  clearPlacesCache();
  calls = [];
  respond = () => json({ items: [item(1)] });
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!url.hostname.endsWith('.hereapi.com')) throw new Error(`Unexpected call to ${url.hostname}`);
    calls.push(url);
    return respond(url, init?.signal ?? undefined);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearPlacesCache();
});

describe('the suggestions', () => {
  it('are exactly { id, label, lat, lng }, at most 8, in HERE’s order, cacheable like every public read', async () => {
    respond = () => json({ items: Array.from({ length: 12 }, (_, i) => item(i + 1)) });
    const res = await suggest('place');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      data: Array.from({ length: 8 }, (_, i) => ({
        id: `here:place:${i + 1}`, label: `Place ${i + 1}, South Africa`, lat: -33 - (i + 1) / 100, lng: 18 + (i + 1) / 100,
      })),
    });
    expect(calls).toHaveLength(1);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['vary']).toMatch(/x-api-key/i);
  });

  it('a place HERE gives without coordinates is looked up; a category suggestion is left out', async () => {
    respond = (url) =>
      isLookup(url)
        ? json({ id: url.searchParams.get('id'), title: 'x', position: { lat: -26.1, lng: 28.05 } })
        : json({ items: [{ id: 'cat', title: 'Restaurants', resultType: 'categoryQuery' }, item(1), item(2, { position: undefined })] });
    const res = await suggest('sandton');
    expect(res.body.data).toEqual([
      { id: 'here:place:1', label: 'Place 1, South Africa', lat: -33.01, lng: 18.01 },
      { id: 'here:place:2', label: 'Place 2, South Africa', lat: -26.1, lng: 28.05 },
    ]);
    expect(calls.filter(isLookup).map((u) => u.searchParams.get('id'))).toEqual(['here:place:2']);
  });

  it('one failed lookup leaves that place out, and the short answer isn’t kept', async () => {
    let lookupWorks = false;
    respond = (url) => {
      if (!isLookup(url)) return json({ items: [item(1), item(2, { position: undefined })] });
      return lookupWorks ? json({ id: 'here:place:2', title: 'x', position: { lat: -26.1, lng: 28.05 } }) : json({}, 500);
    };
    expect((await suggest('durban')).body.data.map((p: { id: string }) => p.id)).toEqual(['here:place:1']);
    lookupWorks = true;
    expect((await suggest('durban')).body.data.map((p: { id: string }) => p.id)).toEqual(['here:place:1', 'here:place:2']);
  });

  it('South Africa only: HERE is asked for ZAF alone, and a place elsewhere is dropped', async () => {
    respond = () => json({ items: [item(1, { address: { label: 'Maseru, Lesotho', countryCode: 'LSO' } }), item(2)] });
    const res = await suggest('maseru');
    expect(calls[0]!.searchParams.get('in')).toBe('countryCode:ZAF');
    expect(res.body.data.map((p: { label: string }) => p.label)).toEqual(['Place 2, South Africa']);
  });

  it('nothing found: 200 with an empty list', async () => {
    respond = () => json({ items: [] });
    const res = await suggest('zzzz');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('fewer than 2 characters: 400 and no HERE call; 2 is enough', async () => {
    for (const q of [undefined, '', ' ', 'a', '  a  ']) expect((await suggest(q)).status, String(q)).toBe(400);
    expect(calls).toHaveLength(0);
    expect((await suggest('ab')).status).toBe(200);
  });

  it('are not counted by analytics', async () => {
    clearWaitingCounts();
    expect((await suggest('george')).status).toBe(200);
    expect(waitingCounts()).toEqual([]);
  });
});

describe('the cache', () => {
  it('the same query again, whatever its case and spacing, makes no HERE call; another one does', async () => {
    const first = await suggest('Cape Town');
    const second = await suggest('  cape   TOWN ');
    expect(second.body).toEqual(first.body);
    expect(calls).toHaveLength(1);
    await suggest('cape towns');
    expect(calls).toHaveLength(2);
  });

  it('lasts a day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();
    await suggest('knysna');
    vi.setSystemTime(t0 + 24 * 60 * 60 * 1000 - 5_000);
    await suggest('knysna');
    expect(calls).toHaveLength(1);
    vi.setSystemTime(t0 + 24 * 60 * 60 * 1000 + 5_000);
    await suggest('knysna');
    expect(calls).toHaveLength(2);
  });

  it('two visitors asking at once share one HERE call', async () => {
    respond = async () => {
      await new Promise((r) => setTimeout(r, 500));
      return json({ items: [item(1)] });
    };
    const [a, b] = await Promise.all([suggest('paarl'), suggest('paarl')]);
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(calls).toHaveLength(1);
  });
});

describe('who may ask', () => {
  it('no key or a wrong one: 401; another origin or none: 403; publicWebsite off: 404; never a HERE call, a kept answer included', async () => {
    await suggest('hermanus');
    calls = [];
    for (const q of ['hermanus', 'not kept']) {
      expect((await suggest(q, null)).body.code).toBe('API_KEY_REQUIRED');
      expect((await suggest(q, 'evl_pk_wrong')).body.code).toBe('API_KEY_INVALID');
      for (const origin of [STAGING, null]) {
        const res = await suggest(q, key, origin);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
      }
    }
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    expect((await suggest('hermanus')).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('30 a minute per visitor, kept answers included, apart from their reads; another visitor is unaffected', async () => {
    const from = (ip: string, path = PATH) => publicGet(path, key, { q: 'stellenbosch' }).set('X-Forwarded-For', ip);
    expect(PLACES_PER_IP_PER_MINUTE).toBe(30);
    for (let i = 0; i < 30; i++) expect((await from('203.0.113.41')).status, `call ${i + 1}`).toBe(200);
    const limited = await from('203.0.113.41');
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('API_KEY_RATE_LIMITED');
    const read = await from('203.0.113.41', '/public/v1/ping');
    expect(read.status).toBe(200);
    expect(read.headers['ratelimit-remaining']).toBe('59');
    expect((await from('203.0.113.42')).status).toBe(200);
  }, 60_000);

  it('the key’s own limit covers it too', async () => {
    const small = await makePublicKey(superAdmin.id);
    await prisma.apiKey.update({ where: { id: small.id }, data: { rateLimitPerMinute: 1 } });
    expect((await suggest('ceres', small.key)).status).toBe(200);
    expect((await suggest('ceres', small.key)).status).toBe(429);
  });
});

describe('HERE failing', () => {
  const UNAVAILABLE = {
    status: 'error',
    message: "Place search isn't available right now. Please try again in a moment.",
    code: 'PLACES_UNAVAILABLE',
  };

  it('an error, a refusal, a broken answer, no key set, every lookup failing: the same 503, never kept, never HERE’s words', async () => {
    const failures: Record<string, () => Response | Promise<Response>> = {
      'a 401': () => json({ error: HERE_TEXT }, 401),
      'a 429': () => json({ error: HERE_TEXT }, 429),
      'a 500': () => json({ error: HERE_TEXT }, 500),
      'not JSON': () => new Response(HERE_TEXT),
      'no network': () => Promise.reject(new TypeError(`${HERE_TEXT} ${HERE_KEY}`)),
    };
    for (const [name, fail] of Object.entries(failures)) {
      respond = fail;
      const res = await suggest('worcester');
      expect(res.status, name).toBe(503);
      expect(res.body, name).toEqual(UNAVAILABLE);
      expect(res.headers['cache-control'] ?? '', name).not.toMatch(/public/);
    }
    respond = (url) => (isLookup(url) ? json({}, 500) : json({ items: [item(1, { position: undefined })] }));
    expect((await suggest('worcester')).body).toEqual(UNAVAILABLE);
    vi.stubEnv('HERE_API_KEY', '');
    expect((await suggest('worcester')).body).toEqual(UNAVAILABLE);
    vi.stubEnv('HERE_API_KEY', HERE_KEY);
    respond = () => json({ items: [item(1)] });
    expect((await suggest('worcester')).status).toBe(200);
  });

  it('a timeout: 503 after about 3 seconds, whether HERE or a lookup hangs', async () => {
    const hang = (signal: AbortSignal | undefined) =>
      new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
    const timed = async (q: string) => {
      const started = Date.now();
      const res = await suggest(q);
      expect(res.status).toBe(503);
      expect(res.body).toEqual(UNAVAILABLE);
      const took = Date.now() - started;
      expect(took).toBeGreaterThan(2_500);
      expect(took).toBeLessThan(5_000);
    };
    respond = (_url, signal) => hang(signal);
    await timed('upington');
    respond = (url, signal) => (isLookup(url) ? hang(signal) : json({ items: [item(1, { position: undefined })] }));
    await timed('springbok');
  }, 20_000);
});

it('the HERE key goes to HERE and is in no answer, body or headers', async () => {
  const answers = [await suggest('mossel bay'), await suggest('mossel bay'), await suggest('a')];
  respond = () => Promise.reject(new Error(`https://autosuggest.search.hereapi.com/v1/autosuggest?apiKey=${HERE_KEY}`));
  answers.push(await suggest('oudtshoorn'));
  expect(answers.map((r) => r.status)).toEqual([200, 200, 400, 503]);
  expect(calls[0]!.searchParams.get('apiKey')).toBe(HERE_KEY);
  for (const res of answers) expect(res.text + JSON.stringify(res.headers)).not.toContain(HERE_KEY);
});
