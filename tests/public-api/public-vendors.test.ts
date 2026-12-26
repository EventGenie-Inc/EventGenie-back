import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type VendorCategory } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, createTenant, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { vendorCategoryList } from '../../src/modules/vendor/vendor-categories.js';
import { ALLOWED, kmNorth, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 2: GET /public/v1/vendors, /vendors/:id, /categories
//
//  The in-app discovery engine unchanged ("so within, so without"), with
//  the website's two rules on top: the vendor's organisation's plan has
//  publicVendorListing, and never a platform-level vendor. So for the same
//  inputs the website's results are the app's, less the vendors the
//  website may not show, in the same order with the same listings, plus
//  pageSlug (Round 4a, public-vendors-page-slug.test.ts; null here, no
//  space has a page). This file's spaces carry its own word, searched as q.
// ─────────────────────────────────────────

const run = `Pubvn${randomUUID().slice(0, 6)}`;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
const platformSpaceIds: string[] = [];
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;
let elevate: string;
let celebrate: string;
let customFree: string;

const HERE = { latitude: -33.92, longitude: 18.42 };

const organisation = async (tier: 'FREE' | 'CELEBRATE' | 'ELEVATE') => {
  const tenant = await createTenant(`Public vendors ${run}`);
  tenantIds.push(tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: tier } });
  return tenant.id;
};

interface SpaceSpec {
  name?: string;
  at?: { latitude: number; longitude: number };
  isActive?: boolean;
  isArchived?: boolean;
  category?: VendorCategory;
  website?: string | null;
  showWebsite?: boolean;
  showEmail?: boolean;
  showPhone?: boolean;
}

const space = async (tenantId: string | null, o: SpaceSpec = {}) => {
  const at = o.at ?? HERE;
  const row = await prisma.vendorSpace.create({
    data: {
      tenantId,
      name: o.name ?? `${run} ${randomUUID().slice(0, 6)}`,
      description: 'Fine food',
      email: `pv-${randomUUID()}@test.invalid`,
      phoneNumber: '+27820000000',
      website: o.website === undefined ? 'https://vendor.example.co.za' : o.website,
      showWebsite: o.showWebsite ?? false,
      showEmail: o.showEmail ?? false,
      showPhone: o.showPhone ?? false,
      area: 'Claremont, Cape Town',
      address: '9 Hidden Rd, Claremont, Cape Town',
      latitude: at.latitude,
      longitude: at.longitude,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/space.jpg',
      isActive: o.isActive ?? true,
      isArchived: o.isArchived ?? false,
      archivedAt: o.isArchived ? new Date() : null,
      createdBy: superAdmin.id,
      updatedBy: superAdmin.id,
    },
  });
  if (tenantId === null) platformSpaceIds.push(row.id);
  const service = await prisma.vendorService.create({
    data: { vendorSpaceId: row.id, name: `Menu ${run}`, category: o.category ?? 'CATERING', createdBy: superAdmin.id, updatedBy: superAdmin.id },
  });
  await prisma.product.create({
    data: { vendorServiceId: service.id, name: 'Platter', price: 250, createdBy: superAdmin.id, updatedBy: superAdmin.id },
  });
  return row.id;
};

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { vendorMarketplace: false, publicVendorListing: false });
  await writeTierConfig('CELEBRATE', { vendorMarketplace: true, publicVendorListing: false });
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  elevate = await organisation('ELEVATE');
  celebrate = await organisation('CELEBRATE');
  // Free, on a custom plan with the marketplace and the listing (no Elevate).
  customFree = await organisation('FREE');
  const tier = await createCustomTier({ vendorMarketplace: true, publicVendorListing: true } as never);
  customTierIds.push(tier.id);
  await onCustomTier(customFree, tier.id);
}, 60_000);

afterAll(async () => {
  await prisma.product.deleteMany({ where: { vendorService: { vendorSpaceId: { in: platformSpaceIds } } } });
  await prisma.vendorService.deleteMany({ where: { vendorSpaceId: { in: platformSpaceIds } } });
  await prisma.vendorSpace.deleteMany({ where: { id: { in: platformSpaceIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteVendorOrgs(tenantIds);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
});
afterEach(() => vi.unstubAllEnvs());

type Listing = { id: string } & Record<string, unknown>;

const website = async (query: Record<string, string | number>) => {
  const res = await publicGet('/public/v1/vendors', key, { pageSize: 100, ...query });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { data: Listing[]; page: { page: number; pageSize: number; total: number } };
};

// The app's listing as the website gives it: pageSlug on top, nothing else.
const onWebsite = (listing: Listing) => ({ ...listing, pageSlug: null });

const inApp = async (query: Record<string, string | number>) => {
  const res = await request(app).get('/api/vendors/browse').query({ pageSize: 100, ...query }).set(headersFor(superAdmin));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { data: Listing[]; page: { page: number; pageSize: number; total: number } };
};

describe('GET /public/v1/vendors: the engine, plus the website\'s two rules', () => {
  it('only vendors whose organisation\'s plan has publicVendorListing, never platform-level ones; a custom plan can give it without Elevate', async () => {
    const onElevate = await space(elevate);
    const onCustom = await space(customFree);
    const marketplaceOnly = await space(celebrate);
    const platform = await space(null);
    const ids = [onElevate, onCustom, marketplaceOnly, platform];

    const appIds = (await inApp({ q: run })).data.map((v) => v.id).filter((id) => ids.includes(id));
    expect(appIds.sort()).toEqual([...ids].sort());
    const webIds = (await website({ q: run })).data.map((v) => v.id).filter((id) => ids.includes(id));
    expect(webIds.sort()).toEqual([onElevate, onCustom].sort());

    // Read live: the listing switched off for Elevate, its vendors leave.
    await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: false });
    try {
      expect((await website({ q: run })).data.map((v) => v.id).filter((id) => ids.includes(id))).toEqual([onCustom]);
    } finally {
      await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true });
    }
  }, 120_000);

  it('the same results as in-app for the same inputs, once the vendors the website may not show are removed: order, listings, distances, rings', async () => {
    const word = `Zv${randomUUID().slice(0, 5)}`;
    const mk = (tenantId: string | null, km: number, category: VendorCategory = 'CATERING') =>
      space(tenantId, { name: `${run} ${word} ${km}`, at: kmNorth(HERE, km), category });
    const eligible = [await mk(elevate, 40), await mk(customFree, 3), await mk(elevate, 12, 'DECOR'), await mk(elevate, 150)];
    const ineligible = [await mk(celebrate, 1), await mk(null, 20), await mk(celebrate, 60, 'DECOR')];
    // Round 6's rules still apply: hidden and archived spaces are in neither.
    await space(elevate, { name: `${run} ${word} hidden`, isActive: false });
    await space(elevate, { name: `${run} ${word} archived`, isArchived: true });

    for (const query of [
      { q: word },
      { q: word, ...HERE },
      { q: word, ...HERE, radius: 50 },
      { q: word, category: 'DECOR' },
      { q: word, category: 'CATERING,DECOR', ...HERE },
      { q: word, region: 'claremont' },
      { q: word, ...HERE, pageSize: 2, page: 2 },
    ] as Record<string, string | number>[]) {
      // The app with paging wide open, then the website's page of what's left.
      const app = (await inApp({ ...query, pageSize: 100, page: 1 })).data.filter((v) => !ineligible.includes(v.id));
      const size = Number(query['pageSize'] ?? 100);
      const pageNo = Number(query['page'] ?? 1);
      const web = await website(query);
      expect(web.data, JSON.stringify(query)).toEqual(app.slice((pageNo - 1) * size, pageNo * size).map(onWebsite));
      expect(web.page, JSON.stringify(query)).toEqual({ page: pageNo, pageSize: size, total: app.length });
      expect(web.data.every((v) => eligible.includes(v.id))).toBe(true);
    }
    const ordered = (await website({ q: word, ...HERE })).data.map((v) => [v['distanceKm'], v['ringKm']]);
    expect(ordered).toEqual([[3, 10], [12, 30], [40, 50], [150, null]]);
  }, 180_000);

  it('coordinates are rounded to 2 decimal places before the search: the answer is the app\'s for the rounded point', async () => {
    const word = `Zr${randomUUID().slice(0, 5)}`;
    await space(elevate, { name: `${run} ${word} a`, at: kmNorth(HERE, 7) });
    await space(elevate, { name: `${run} ${word} b`, at: kmNorth(HERE, 31) });
    const web = await website({ q: word, latitude: -33.9249, longitude: 18.4151 });
    const app = await inApp({ q: word, latitude: -33.92, longitude: 18.42 });
    expect(web.data).toEqual(app.data.map(onWebsite));
  }, 60_000);

  it('always paged: 25 by default, at most 100; bad parameters are the app\'s 400s', async () => {
    const res = await publicGet('/public/v1/vendors', key);
    expect(res.status).toBe(200);
    expect(res.body.page).toMatchObject({ page: 1, pageSize: 25 });
    for (const query of [{ pageSize: 101 }, { category: 'PIZZA' }, { region: 'x', ...HERE }, { radius: 10 }, { latitude: 1 }]) {
      expect((await publicGet('/public/v1/vendors', key, query as Record<string, string | number>)).status, JSON.stringify(query)).toBe(400);
    }
  }, 60_000);

  it('off with the vendors feature: the vendor routes and the categories are 404 for everyone', async () => {
    const id = await space(elevate);
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    for (const path of ['/public/v1/vendors', `/public/v1/vendors/${id}`, '/public/v1/categories']) {
      const res = await publicGet(path, key);
      expect(res.status, path).toBe(404);
      expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
    }
  }, 60_000);
});

describe('GET /public/v1/vendors/:id: the public profile', () => {
  it('a visible vendor: the app\'s listing, its services and products, the website and contact only when switched on', async () => {
    const plain = await space(elevate);
    const open = await space(elevate, { showWebsite: true, showEmail: true, showPhone: true });
    const res = await publicGet(`/public/v1/vendors/${plain}`, key);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const appProfile = await request(app).get(`/api/vendors/discover/${plain}`).set(headersFor(superAdmin));
    expect(res.body.data).toEqual(onWebsite(appProfile.body.data));
    expect(res.body.data).toMatchObject({ id: plain, area: 'Claremont, Cape Town', imageUrl: 'https://res.cloudinary.com/demo/image/upload/space.jpg' });
    expect(res.body.data.vendorServices[0]).toMatchObject({ name: `Menu ${run}`, category: 'CATERING' });
    expect(res.body.data.vendorServices[0].products[0]).toMatchObject({ name: 'Platter', price: 250 });
    for (const field of ['website', 'email', 'phoneNumber', 'address', 'tenantId', 'showWebsite']) {
      expect(res.body.data, field).not.toHaveProperty(field);
    }
    expect(JSON.stringify(res.body)).not.toContain('Hidden Rd');

    const shown = (await publicGet(`/public/v1/vendors/${open}`, key)).body.data;
    expect(shown).toMatchObject({ website: 'https://vendor.example.co.za', phoneNumber: '+27820000000' });
    expect(shown.email).toMatch(/@test\.invalid$/);

    // With a location: the distance, as the search shows it.
    const near = await publicGet(`/public/v1/vendors/${plain}`, key, HERE);
    expect(near.body.data).toMatchObject({ distanceKm: 0, ringKm: 10 });
  }, 60_000);

  it('404 for whatever the website may not show: off the listing plan, platform-level, hidden, archived, unknown; the app still finds the first two', async () => {
    const cases = {
      marketplaceOnly: await space(celebrate),
      platform: await space(null),
      hidden: await space(elevate, { isActive: false }),
      archived: await space(elevate, { isArchived: true }),
      unknown: 'no-such-vendor',
    };
    for (const [name, id] of Object.entries(cases)) {
      const res = await publicGet(`/public/v1/vendors/${id}`, key);
      expect(res.status, name).toBe(404);
      expect(res.body).toEqual({ status: 'error', message: 'Vendor not found', code: 'PUBLIC_VENDOR_NOT_FOUND' });
      expect(res.headers['cache-control'] ?? '', name).not.toMatch(/public/);
    }
    for (const id of [cases.marketplaceOnly, cases.platform]) {
      expect((await request(app).get(`/api/vendors/discover/${id}`).set(headersFor(superAdmin))).status).toBe(200);
    }
  }, 60_000);
});

describe('GET /public/v1/categories', () => {
  it('the category list with labels, as the app\'s', async () => {
    const res = await publicGet('/public/v1/categories', key);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(vendorCategoryList());
    expect(res.body.data[0]).toEqual({ value: 'CATERING', label: 'Catering' });
    const appList = await request(app).get('/api/vendors/categories').set(headersFor(superAdmin));
    expect(res.body.data).toEqual(appList.body.data);
  }, 60_000);
});
