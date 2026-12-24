import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { ALLOWED, makePublicKey, publicGet } from '../public-api/helpers.js';
import { freshSlug, PAGE_TIERS, pageOrganisation, pageSpace, SCHEDULE } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 21, Round 1: GET /public/v1/vendor-pages/:slug
//
//  Behind the key guard, publicWebsite and vendors. Checked on every read:
//  the page switched on, the organisation's own plan with vendorPublicPage,
//  and Ticket 16's discovery rules (listed, not archived, organisation
//  active and not suspended, its plan with the marketplace; never a
//  platform-level space). Available: { slug, url, vendor } with the public
//  profile, its area and no coordinates. An earlier name: { redirectTo }.
//  Anything else: one 404 VENDOR_PAGE_UNAVAILABLE, the same for every
//  reason, with nothing about the vendor. Cached like Ticket 18's reads.
// ─────────────────────────────────────────

const SHARE = 'https://go.example.test';
const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;
let elevate: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  for (const [tier, values] of Object.entries(PAGE_TIERS)) await writeTierConfig(tier as 'FREE', values);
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
  vi.stubEnv('SHARE_BASE_URL', SHARE);
  clearPublicCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  clearPublicCache();
});

const page = (slug: string) => publicGet(`/public/v1/vendor-pages/${encodeURIComponent(slug)}`, key);

// A live page: Elevate, switched on and named.
const livePage = async (org = elevate, o: Parameters<typeof pageSpace>[2] = {}) => {
  const slug = freshSlug('live');
  const space = await pageSpace(org.tenantId, org.admin.id, { publicPageEnabled: true, pageSlug: slug, ...o });
  return { space, slug };
};

const UNAVAILABLE_BODY = { status: 'error', message: 'This site is currently unavailable.', code: 'VENDOR_PAGE_UNAVAILABLE' };

const expectUnavailable = async (slug: string, label: string) => {
  const res = await page(slug);
  expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(404);
  // Exactly this body, whatever the reason: nothing about the vendor.
  expect(res.body, label).toEqual(UNAVAILABLE_BODY);
  expect(res.headers['cache-control'] ?? '', label).not.toContain('public');
};

describe('an available page', () => {
  it('the public profile: services with hours, product galleries, opt-in contact, the website when shown, the area only', async () => {
    const { space, slug } = await livePage(elevate, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/cover.jpg' });
    const res = await page(slug);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['vary']).toMatch(/X-Api-Key/i);
    const data = res.body.data;
    expect(data.slug).toBe(slug);
    expect(data.url).toBe(`${SHARE}/v/${slug}`);
    const v = data.vendor;
    expect(v).toMatchObject({
      id: space.id,
      name: space.name,
      description: space.description,
      area: 'Claremont, Cape Town',
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/cover.jpg',
      email: space.email,
      website: 'https://platinum.example.co.za',
    });
    // Opt-in: the phone is switched off.
    expect(v).not.toHaveProperty('phoneNumber');
    // Area only: no address, no coordinates, no distance.
    for (const k of ['address', 'latitude', 'longitude', 'distanceKm', 'ringKm', 'tenantId', 'showEmail', 'publicPageEnabled', 'pageSlug']) {
      expect(v, k).not.toHaveProperty(k);
    }
    expect(JSON.stringify(res.body)).not.toContain('Secret Street');
    expect(JSON.stringify(res.body)).not.toContain('-33.98');
    expect(v.vendorServices).toHaveLength(1);
    expect(v.vendorServices[0]).toMatchObject({ name: 'Wedding photography', category: 'PHOTOGRAPHY', operatingSchedule: SCHEDULE });
    const product = v.vendorServices[0].products[0];
    expect(product).toMatchObject({ name: 'Full day', price: 15000, coverImageUrl: 'https://res.cloudinary.com/demo/image/upload/p1.jpg' });
    expect(product.images).toEqual([
      { url: 'https://res.cloudinary.com/demo/image/upload/p1.jpg', position: 0 },
      { url: 'https://res.cloudinary.com/demo/image/upload/p2.jpg', position: 1 },
    ]);
  }, 60_000);

  it('the same vendor data as the app\'s profile, less the coordinates', async () => {
    const { space, slug } = await livePage();
    const pub = (await page(slug)).body.data.vendor;
    const inApp = await request(app).get(`/api/vendors/discover/${space.id}`).set(headersFor(superAdmin));
    expect(inApp.status).toBe(200);
    const { latitude: _a, longitude: _b, ...appProfile } = inApp.body.data;
    expect(pub).toEqual(appProfile);
  }, 60_000);

  it('a page needs its own plan setting, not the website listing: a custom tier with the page and no listing', async () => {
    const tier = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: true, publicVendorListing: false } as never);
    customTierIds.push(tier.id);
    const org = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(org.tenantId, tier.id);
    const { slug } = await livePage(org);
    expect((await page(slug)).status).toBe(200);
  }, 60_000);
});

describe('every unavailable case answers the same, leaking nothing', () => {
  it('unknown, malformed, switched off, never named, hidden, archived, organisation suspended or archived, off the plan, no marketplace, platform-level', async () => {
    await expectUnavailable(freshSlug('nobody'), 'unknown');
    await expectUnavailable('x', 'malformed (short)');
    await expectUnavailable('Not A Slug!', 'malformed');

    const off = await livePage(elevate, { publicPageEnabled: false });
    await expectUnavailable(off.slug, 'switched off');

    const hidden = await livePage();
    await prisma.vendorSpace.update({ where: { id: hidden.space.id }, data: { isActive: false } });
    await expectUnavailable(hidden.slug, 'hidden');

    const archived = await livePage();
    await prisma.vendorSpace.update({ where: { id: archived.space.id }, data: { isArchived: true, archivedAt: new Date() } });
    await expectUnavailable(archived.slug, 'archived');

    const suspendedOrg = await pageOrganisation(tenantIds, 'ELEVATE');
    const suspended = await livePage(suspendedOrg);
    await prisma.tenant.update({ where: { id: suspendedOrg.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });
    await expectUnavailable(suspended.slug, 'organisation suspended');

    const archivedOrg = await pageOrganisation(tenantIds, 'ELEVATE');
    const inArchived = await livePage(archivedOrg);
    await prisma.tenant.update({ where: { id: archivedOrg.tenantId }, data: { isArchived: true } });
    await expectUnavailable(inArchived.slug, 'organisation archived');

    const celebrateOrg = await pageOrganisation(tenantIds, 'CELEBRATE');
    const offPlan = await livePage(celebrateOrg);
    await expectUnavailable(offPlan.slug, 'off the plan (Celebrate)');

    const noMarket = await createCustomTier({ vendorMarketplace: false, vendorPublicPage: true } as never);
    customTierIds.push(noMarket.id);
    const noMarketOrg = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(noMarketOrg.tenantId, noMarket.id);
    const withoutMarket = await livePage(noMarketOrg);
    await expectUnavailable(withoutMarket.slug, 'no marketplace');

    const platformSlug = freshSlug('platform');
    const platform = await pageSpace(null, superAdmin.id, { publicPageEnabled: true, pageSlug: platformSlug });
    try {
      await expectUnavailable(platformSlug, 'platform-level');
    } finally {
      await prisma.product.deleteMany({ where: { vendorService: { vendorSpaceId: platform.id } } });
      await prisma.vendorService.deleteMany({ where: { vendorSpaceId: platform.id } });
      await prisma.vendorSpace.delete({ where: { id: platform.id } });
    }
  }, 120_000);

  it('a plan that lapses after the page was on: unavailable, nothing deleted, and back as it was once restored', async () => {
    const tier = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: true } as never);
    customTierIds.push(tier.id);
    const org = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(org.tenantId, tier.id);
    const { space, slug } = await livePage(org);
    const before = await page(slug);
    expect(before.status).toBe(200);

    // The custom plan ends (unpaid, past its grace): Free.
    await onCustomTier(org.tenantId, tier.id, new Date(Date.now() - 60_000));
    await expectUnavailable(slug, 'lapsed');
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id }, select: { publicPageEnabled: true, pageSlug: true } })).toEqual({
      publicPageEnabled: true,
      pageSlug: slug,
    });

    await onCustomTier(org.tenantId, tier.id, null);
    const after = await page(slug);
    expect(after.status).toBe(200);
    expect(after.body).toEqual(before.body);
  }, 60_000);

  it('the vendors or publicWebsite feature off: the route is gone (404)', async () => {
    const { slug } = await livePage();
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    expect((await page(slug)).status).toBe(404);
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    expect((await page(slug)).status).toBe(404);
  }, 60_000);
});

describe('earlier names', () => {
  it('an earlier name answers { redirectTo: current }; so does the name in capitals', async () => {
    const { space, slug } = await livePage();
    const renamed = freshSlug('renamed');
    const res = await request(app).put(`/api/vendors/${space.id}/page`).set(headersFor(elevate.admin)).send({ slug: renamed });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const old = await page(slug);
    expect(old.status).toBe(200);
    expect(old.body.data).toEqual({ redirectTo: renamed });
    expect(old.headers['cache-control']).toBe('public, max-age=60');
    expect((await page(renamed.toUpperCase())).body.data).toEqual({ redirectTo: renamed });
    expect((await page(renamed)).body.data.slug).toBe(renamed);

    // The page unavailable: its earlier name says nothing either (not even
    // the current name).
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { publicPageEnabled: false } });
    await expectUnavailable(slug, 'earlier name of a page switched off');

    // Still switched on, but hidden, or its plan lapsed: the same.
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { publicPageEnabled: true, isActive: false } });
    await expectUnavailable(slug, 'earlier name of a hidden page');
    await expectUnavailable(renamed.toUpperCase(), 'other case of a hidden page');
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isActive: true } });
    await prisma.tenant.update({ where: { id: elevate.tenantId }, data: { subscriptionTier: 'CELEBRATE' } });
    try {
      await expectUnavailable(slug, 'earlier name, off the plan');
    } finally {
      await prisma.tenant.update({ where: { id: elevate.tenantId }, data: { subscriptionTier: 'ELEVATE' } });
    }
    expect((await page(slug)).body.data).toEqual({ redirectTo: renamed });
  }, 60_000);
});

describe('the key guard and caching', () => {
  it('no key, a wrong key or another origin is refused before any lookup', async () => {
    const { slug } = await livePage();
    expect((await publicGet(`/public/v1/vendor-pages/${slug}`, null)).status).toBe(401);
    expect((await publicGet(`/public/v1/vendor-pages/${slug}`, 'evl_pk_wrong')).status).toBe(401);
    expect((await publicGet(`/public/v1/vendor-pages/${slug}`, key, {}, 'https://evil.example')).status).toBe(403);
    expect((await publicGet(`/public/v1/vendor-pages/${slug}`, key, {}, null)).status).toBe(403);
  }, 60_000);

  it('the server cache: a page switched off shows until the cached answer expires, then is unavailable', async () => {
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '60000');
    const { space, slug } = await livePage();
    expect((await page(slug)).status).toBe(200);
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { publicPageEnabled: false } });
    // Within the 60 seconds: the cached answer.
    expect((await page(slug)).status).toBe(200);
    clearPublicCache();
    await expectUnavailable(slug, 'after expiry');
    // And an unavailable answer is cached the same way (Ticket 18's rule).
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { publicPageEnabled: true } });
    expect((await page(slug)).status).toBe(404);
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
    expect((await page(slug)).status).toBe(200);
  }, 60_000);
});
