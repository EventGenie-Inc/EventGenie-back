import { randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import app from '../../src/app.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createActor, createTenant, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { ALLOWED, STAGING, WWW, inDays, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 2: every public read behind the Round 1 gate (the key,
//  its origin, the publicWebsite flag, the rate limits), and the caching:
//  Cache-Control: public, max-age=60 and Vary: X-Api-Key on each answer,
//  a server cache of at most 60 seconds keyed by the parameters with the
//  coordinates rounded to 2 decimal places, never a refusal cached.
// ─────────────────────────────────────────

const run = `Pubgc${randomUUID().slice(0, 6)}`;
const tenantIds: string[] = [];
let superAdmin: Actor;
let key: { id: string; key: string };
let restoreTiers: () => Promise<void>;
let vendorId: string;
let tenantId: string;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true, publicEventsEnabled: true, publicEventsOnWebsite: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = await makePublicKey(superAdmin.id);
  const tenant = await createTenant(`Guards ${run}`); // ELEVATE
  tenantIds.push(tenant.id);
  tenantId = tenant.id;
  vendorId = (
    await prisma.vendorSpace.create({
      data: { tenantId, name: `${run} vendor`, email: `g-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, createdBy: superAdmin.id, updatedBy: superAdmin.id },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  await deleteVendorOrgs(tenantIds);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
  clearPublicCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  clearPublicCache();
});

const routes = () => ['/public/v1/events', '/public/v1/vendors', `/public/v1/vendors/${vendorId}`, '/public/v1/categories'];

describe('the key gate on every public read', () => {
  it('no key, a wrong key, a revoked key: 401; another origin or none: 403; a valid key from its origin: 200', async () => {
    const revoked = await makePublicKey(superAdmin.id);
    await prisma.apiKey.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    for (const path of routes()) {
      expect((await publicGet(path, null)).body.code, path).toBe('API_KEY_REQUIRED');
      expect((await publicGet(path, 'evl_pk_wrong')).status, path).toBe(401);
      expect((await publicGet(path, revoked.key)).body.code, path).toBe('API_KEY_INVALID');
      const other = await publicGet(path, key.key, {}, STAGING);
      expect(other.status, path).toBe(403);
      expect(other.body.code).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
      expect((await publicGet(path, key.key, {}, null)).status, path).toBe(403);
      expect((await publicGet(path, key.key)).status, path).toBe(200);
    }
  }, 60_000);

  it('publicWebsite off: 404 on every route, a valid key included', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    for (const path of routes()) {
      const res = await publicGet(path, key.key);
      expect(res.status, path).toBe(404);
      expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
    }
  }, 60_000);

  it('the per-visitor limit applies to the reads (and refused requests carry no public caching)', async () => {
    vi.stubEnv('PUBLIC_API_RATE_LIMIT_PER_IP', '2');
    const ip = '203.0.113.90';
    const get = (path: string) =>
      publicGet(path, key.key).set('X-Forwarded-For', ip);
    expect((await get('/public/v1/events')).status).toBe(200);
    expect((await get('/public/v1/vendors')).status).toBe(200);
    const limited = await get('/public/v1/categories');
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('API_KEY_RATE_LIMITED');
    expect(limited.headers['cache-control'] ?? '').not.toMatch(/public/);
  }, 60_000);

  it('reads only: a write to any public route is not a route', async () => {
    for (const path of routes()) {
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        const res = await request(app)[method](path).set('X-Api-Key', key.key).set('Origin', WWW).send({});
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
  }, 60_000);
});

describe('caching', () => {
  it('every answer says Cache-Control: public, max-age=60 and Vary: X-Api-Key; ping stays no-store', async () => {
    for (const path of routes()) {
      const res = await publicGet(path, key.key);
      expect(res.status, path).toBe(200);
      expect(res.headers['cache-control'], path).toBe('public, max-age=60');
      expect(res.headers['vary'], path).toMatch(/x-api-key/i);
    }
    expect((await publicGet('/public/v1/ping', key.key)).headers['cache-control']).toBe('no-store');
  }, 60_000);

  it('the server cache: an answer is reused while fresh (keyed by the parameters, coordinates to 2 decimal places), then read again', async () => {
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '60000');
    const event = await prisma.event.create({
      data: {
        tenantId,
        createdByUserId: superAdmin.id,
        name: `${run} cached`,
        status: 'PUBLISHED',
        visibility: 'PUBLIC',
        showOnWebsite: true,
        shareToken: randomBytes(32).toString('hex'),
        createdBy: superAdmin.id,
        updatedBy: superAdmin.id,
      },
    });
    await prisma.eventDay.create({
      data: { eventId: event.id, label: 'Day 1', date: inDays(5), location: 'Hall', latitude: -33.9, longitude: 18.4, createdBy: superAdmin.id, updatedBy: superAdmin.id },
    });
    const has = (res: { body: { data: { id: string }[] } }) => res.body.data.some((e) => e.id === event.id);
    const at = (latitude: number, longitude: number) => publicGet('/public/v1/events', key.key, { q: run, latitude, longitude });

    expect(has(await at(-33.921, 18.421))).toBe(true);
    // Switched off: the cached answer (the same rounded point) still has it.
    await prisma.event.update({ where: { id: event.id }, data: { showOnWebsite: false } });
    expect(has(await at(-33.9214, 18.4199))).toBe(true);
    // Another point (another key), or other parameters: read afresh.
    expect(has(await at(-33.95, 18.42))).toBe(false);
    expect(has(await publicGet('/public/v1/events', key.key, { q: run }))).toBe(false);
    // Expired: read afresh.
    clearPublicCache();
    expect(has(await at(-33.921, 18.421))).toBe(false);
    await prisma.eventDay.deleteMany({ where: { eventId: event.id } });
    await prisma.event.delete({ where: { id: event.id } });
  }, 60_000);

  it('the cache lasts at most 60 seconds, whatever is configured; 0 turns it off', async () => {
    const { cachedPublicAnswer } = await import('../../src/modules/public-website/public-cache.util.js');
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '600000');
    let calls = 0;
    const compute = async () => ++calls;
    const t0 = 1_000_000;
    expect(await cachedPublicAnswer('k', compute, t0)).toBe(1);
    expect(await cachedPublicAnswer('k', compute, t0 + 59_999)).toBe(1);
    expect(await cachedPublicAnswer('k', compute, t0 + 60_000)).toBe(2);
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
    expect(await cachedPublicAnswer('k', compute, t0 + 60_001)).toBe(3);
    expect(await cachedPublicAnswer('k', compute, t0 + 60_002)).toBe(4);
  }, 60_000);

  it('a refusal is never cached: a bad key after a good one is still refused', async () => {
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '60000');
    expect((await publicGet('/public/v1/vendors', key.key)).status).toBe(200);
    expect((await publicGet('/public/v1/vendors', 'evl_pk_wrong')).status).toBe(401);
    expect((await publicGet('/public/v1/vendors', key.key, {}, STAGING)).status).toBe(403);
  }, 60_000);
});
