import { randomUUID } from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { freshSlug, pageOrganisation, pageSpace } from '../vendor-page/helpers.js';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { discoverVendors, livePageSlug } from '../../src/modules/vendor/vendor-discovery.js';
import { ALLOWED, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 4a: pageSlug on GET /public/v1/vendors and /vendors/:id
//
//  The name of the vendor's public page while the page is live, else null,
//  by the rule of /public/v1/vendor-pages/:slug (livePageSlug, one function
//  for both). Loaded with the listing: no query of its own. Nothing else in
//  the answer changes, and signed-in discovery never carries it.
//
//  Every tier here has the marketplace and the website listing, so a vendor
//  whose plan loses only the page stays listed; only Elevate has the page.
//  This file's vendors carry its own word, searched as q.
// ─────────────────────────────────────────

// Prisma runs on node-postgres here (PRISMA_TEST_ADAPTER=pg), so every
// query, pooled or in a transaction, goes through Client.prototype.query.
const pg = createRequire(import.meta.url)('pg') as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };

const countQueries = async <T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> => {
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const result = await run();
    return { result, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
};

const LISTED = { vendorMarketplace: true, publicVendorListing: true };
const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;
let elevate: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { ...LISTED, vendorPublicPage: false });
  await writeTierConfig('CELEBRATE', { ...LISTED, vendorPublicPage: false });
  await writeTierConfig('ELEVATE', { ...LISTED, vendorPublicPage: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  elevate = await pageOrganisation(tenantIds, 'ELEVATE');
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await deleteVendorOrgs(tenantIds, [superAdmin.id]);
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
  clearPublicCache();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearPublicCache();
});

type Listing = { id: string; pageSlug?: string | null } & Record<string, unknown>;

// A vendor found by its own word, its page switched on and named.
const vendor = async (org = elevate, o: Parameters<typeof pageSpace>[2] = {}) => {
  const word = `Ps${randomUUID().slice(0, 8)}`;
  const slug = freshSlug('site');
  const space = await pageSpace(org.tenantId, org.admin.id, { name: `${word} Studio`, publicPageEnabled: true, pageSlug: slug, ...o });
  return { id: space.id, word, slug };
};

const list = async (word: string, query: Record<string, string | number> = {}) => {
  const res = await publicGet('/public/v1/vendors', key, { q: word, ...query });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as Listing[];
};
const profile = (id: string, query: Record<string, string | number> = {}) => publicGet(`/public/v1/vendors/${id}`, key, query);
const pageStatus = async (slug: string) => (await publicGet(`/public/v1/vendor-pages/${slug}`, key)).status;

// Both routes give this pageSlug (the key always there), and the page route
// agrees: the name given is a page, and with none given `slug` isn't one.
const expectPageSlug = async (v: { id: string; word: string }, expected: string | null, slug: string | null, label: string) => {
  const items = await list(v.word);
  expect(items.map((i) => i.id), label).toEqual([v.id]);
  expect(items[0], label).toHaveProperty('pageSlug', expected);
  const one = await profile(v.id);
  expect(one.status, label).toBe(200);
  expect(one.body.data, label).toHaveProperty('pageSlug', expected);
  if (slug) expect(await pageStatus(slug), `${label}: the page`).toBe(expected === null ? 404 : 200);
};

// The vendor is in neither answer, and its page isn't available.
const expectGone = async (v: { id: string; word: string; slug: string }, label: string) => {
  expect(await list(v.word), label).toEqual([]);
  const one = await profile(v.id);
  expect(one.status, label).toBe(404);
  expect(JSON.stringify(one.body), label).not.toContain(v.slug);
  expect(await pageStatus(v.slug), `${label}: the page`).toBe(404);
};

describe('a live page', () => {
  it('its name, on the listing and the profile, with a location and without', async () => {
    const v = await vendor();
    await expectPageSlug(v, v.slug, v.slug, 'live');
    const here = { latitude: -33.98, longitude: 18.46 };
    expect((await list(v.word, here))[0]).toMatchObject({ pageSlug: v.slug, distanceKm: 1, ringKm: 10 });
    expect((await profile(v.id, here)).body.data).toMatchObject({ pageSlug: v.slug, distanceKm: 1, ringKm: 10 });
  }, 60_000);

  it('a renamed page gives the new name, never the earlier one', async () => {
    const v = await vendor();
    const renamed = freshSlug('renamed');
    const res = await request(app).put(`/api/vendors/${v.id}/page`).set(headersFor(elevate.admin)).send({ slug: renamed });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await expectPageSlug(v, renamed, renamed, 'renamed');
    // The earlier name still leads to the page; the listing never says it.
    expect((await publicGet(`/public/v1/vendor-pages/${v.slug}`, key)).body.data).toEqual({ redirectTo: renamed });
  }, 60_000);
});

describe('null while the page is not live, the vendor still listed', () => {
  it('switched off; never named', async () => {
    const off = await vendor(elevate, { publicPageEnabled: false, pageSlug: null });
    await expectPageSlug(off, null, null, 'off, no name');
    const slug = freshSlug('off');
    const named = await vendor(elevate, { publicPageEnabled: false, pageSlug: slug });
    await expectPageSlug(named, null, slug, 'off, its name kept');
    const nameless = await vendor(elevate, { publicPageEnabled: true, pageSlug: null });
    await expectPageSlug(nameless, null, null, 'on, no name');
  }, 60_000);

  it('a plan without vendorPublicPage; one that lapses, and is restored', async () => {
    const offPlan = await vendor(await pageOrganisation(tenantIds, 'CELEBRATE'));
    await expectPageSlug(offPlan, null, offPlan.slug, 'off the plan');

    // A custom plan with the page, then ended: Free, which lists the vendor
    // here but has no page.
    const tier = await createCustomTier({ ...LISTED, vendorPublicPage: true } as never);
    customTierIds.push(tier.id);
    const org = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(org.tenantId, tier.id);
    const v = await vendor(org);
    await expectPageSlug(v, v.slug, v.slug, 'on a custom plan');
    await onCustomTier(org.tenantId, tier.id, new Date(Date.now() - 60_000));
    await expectPageSlug(v, null, v.slug, 'lapsed');
    await onCustomTier(org.tenantId, tier.id, null);
    await expectPageSlug(v, v.slug, v.slug, 'restored');
  }, 60_000);

  it('each vendor its own: live, off and off the plan in one listing', async () => {
    const word = `Mx${randomUUID().slice(0, 8)}`;
    const celebrate = await pageOrganisation(tenantIds, 'CELEBRATE');
    const live = await vendor(elevate, { name: `${word} A` });
    await vendor(elevate, { name: `${word} B`, publicPageEnabled: false });
    await vendor(celebrate, { name: `${word} C` });
    const second = await vendor(elevate, { name: `${word} D` });
    expect((await list(word)).map((i) => i.pageSlug)).toEqual([live.slug, null, null, second.slug]);
  }, 60_000);
});

describe('a vendor that may not be found is not in the answer at all, so its page name is never given', () => {
  it('hidden, archived, its organisation suspended or archived', async () => {
    const hidden = await vendor();
    await expectPageSlug(hidden, hidden.slug, hidden.slug, 'before hiding');
    await prisma.vendorSpace.update({ where: { id: hidden.id }, data: { isActive: false } });
    await expectGone(hidden, 'hidden');

    const archived = await vendor();
    await prisma.vendorSpace.update({ where: { id: archived.id }, data: { isArchived: true, archivedAt: new Date() } });
    await expectGone(archived, 'archived');

    const suspendedOrg = await pageOrganisation(tenantIds, 'ELEVATE');
    const suspended = await vendor(suspendedOrg);
    await prisma.tenant.update({ where: { id: suspendedOrg.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });
    await expectGone(suspended, 'organisation suspended');

    const archivedOrg = await pageOrganisation(tenantIds, 'ELEVATE');
    const inArchived = await vendor(archivedOrg);
    await prisma.tenant.update({ where: { id: archivedOrg.tenantId }, data: { isArchived: true } });
    await expectGone(inArchived, 'organisation archived');
  }, 90_000);

  it('the rule itself: null for a space the page audience would not find, whatever its switch', () => {
    const on = { publicPageEnabled: true, pageSlug: 'a-name' };
    expect(livePageSlug(on, true)).toBe('a-name');
    expect(livePageSlug(on, false)).toBeNull();
    expect(livePageSlug({ ...on, publicPageEnabled: false }, true)).toBeNull();
    expect(livePageSlug({ ...on, pageSlug: null }, true)).toBeNull();
  });
});

describe('the rest of the answer', () => {
  const FIELDS = ['id', 'name', 'description', 'area', 'latitude', 'longitude', 'isVerified', 'imageUrl', 'email', 'website', 'vendorServices'];

  it('exactly the app\'s listing and pageSlug, no other field; signed-in discovery has neither pageSlug nor the switch', async () => {
    const v = await vendor();
    const at = { latitude: -33.98, longitude: 18.46 };
    const signedIn = async (path: string, query: Record<string, string | number> = {}) => {
      const res = await request(app).get(path).query(query).set(headersFor(superAdmin));
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body.data;
    };
    const browse = (await signedIn('/api/vendors/browse', { q: v.word }))[0] as Listing;
    const nearby = (await signedIn('/api/vendors/nearby', { q: v.word, ...at }))[0] as Listing;
    const discover = (await signedIn(`/api/vendors/discover/${v.id}`)) as Listing;
    expect(Object.keys(browse).sort()).toEqual([...FIELDS].sort());
    expect(Object.keys(nearby).sort()).toEqual([...FIELDS, 'distanceKm', 'ringKm'].sort());
    expect(Object.keys(discover).sort()).toEqual([...FIELDS].sort());

    expect((await list(v.word))[0]).toEqual({ ...browse, pageSlug: v.slug });
    expect((await list(v.word, at))[0]).toEqual({ ...nearby, pageSlug: v.slug });
    expect((await profile(v.id)).body.data).toEqual({ ...discover, pageSlug: v.slug });
  }, 60_000);
});

describe('no query of its own', () => {
  it('the listing runs as many queries for 12 vendors with pages as for 1, and as many as the app\'s search; the profile the same', async () => {
    const org = await pageOrganisation(tenantIds, 'ELEVATE');
    const word = `Nq${randomUUID().slice(0, 8)}`;
    const first = await vendor(org, { name: `${word} 0` });
    const search = (audience: 'APP' | 'WEBSITE') => discoverVendors({ q: word, paging: { page: 1, pageSize: 100 } }, { audience });
    const one = (audience: 'APP' | 'WEBSITE') => discoverVendors({ spaceId: first.id }, { audience });
    const route = () => publicGet('/public/v1/vendors', key, { q: word, pageSize: 100 });
    await route(); // a warm-up, so connections are open

    const engineAt1 = await countQueries(() => search('WEBSITE'));
    const routeAt1 = await countQueries(route);
    for (let i = 1; i < 12; i++) await vendor(org, { name: `${word} ${i}` });
    const engineAt12 = await countQueries(() => search('WEBSITE'));
    const routeAt12 = await countQueries(route);
    const appAt12 = await countQueries(() => search('APP'));

    expect(engineAt1.result.items).toHaveLength(1);
    expect(engineAt12.result.items).toHaveLength(12);
    expect(engineAt12.result.items.every((i) => typeof i.pageSlug === 'string')).toBe(true);
    expect(routeAt12.result.body.data).toHaveLength(12);
    expect(engineAt1.queries).toBeGreaterThan(0);
    expect(engineAt12.queries).toBe(engineAt1.queries);
    expect(routeAt12.queries).toBe(routeAt1.queries);
    // The app's search loads no page name, so this is the count without it.
    expect(engineAt12.queries).toBe(appAt12.queries);
    expect((await countQueries(() => one('WEBSITE'))).queries).toBe((await countQueries(() => one('APP'))).queries);
  }, 60_000);
});

describe('the public cache', () => {
  it('a page switched off, or its plan lapsed, shows null once the 60 seconds are over; until then the cached answer', async () => {
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '60000');
    const org = await pageOrganisation(tenantIds, 'ELEVATE');
    const lapsing = await vendor(org);
    const off = await vendor();
    const slugs = async () => [
      (await list(off.word))[0]!.pageSlug,
      (await profile(off.id)).body.data.pageSlug,
      (await list(lapsing.word))[0]!.pageSlug,
      (await profile(lapsing.id)).body.data.pageSlug,
    ];
    const live = [off.slug, off.slug, lapsing.slug, lapsing.slug];
    expect(await slugs()).toEqual(live);

    await prisma.vendorSpace.update({ where: { id: off.id }, data: { publicPageEnabled: false } });
    await prisma.tenant.update({ where: { id: org.tenantId }, data: { subscriptionTier: 'CELEBRATE' } });
    const res = await profile(off.id);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(await slugs()).toEqual(live);

    // 61 seconds on.
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    expect(await slugs()).toEqual([null, null, null, null]);
  }, 60_000);
});
