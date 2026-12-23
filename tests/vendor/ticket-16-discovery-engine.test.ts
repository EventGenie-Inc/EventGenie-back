import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type VendorCategory } from '@prisma/client';
import app from '../../src/app.js';
import { discoverVendors, ringOf } from '../../src/modules/vendor/vendor-discovery.js';
import { createActor, createTenant, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 16, Round 6: THE VENDOR DISCOVERY ENGINE (vendor-discovery.ts).
//  One function and one query behind Browse, Nearby and one profile:
//  category through services, text, rings and distance, name order,
//  region, visibility (the space and its own organisation), paging, the
//  three routes agreeing, and the Event Pass exception. Every search here
//  carries its own test's word (q) so no other spaces mix in.
// ─────────────────────────────────────────

const run = `zq${randomUUID().slice(0, 8)}`;
const tenantIds: string[] = [];
const strayUserIds: string[] = [];
const platformSpaceIds: string[] = [];
const eventIds: string[] = [];

let restoreTiers: (() => Promise<void>) | null = null;
let searcherOrg: VendorOrg;
let searcher: Actor;
let owner: VendorOrg;

const get = (actor: Actor, path: string) => request(app).get(path).set(headersFor(actor));
const browse = (params: string, actor: Actor = searcher) => get(actor, `/api/vendors/browse?${params}`);
const ids = (res: request.Response): string[] => res.body.data.map((s: { id: string }) => s.id);

// A point in the Karoo, far from every other file's spaces.
const P = { latitude: -30.5, longitude: 24.0 };
const KM_PER_DEG = 111.19;
// A point d km due north of P.
const north = (km: number) => ({ latitude: P.latitude + km / KM_PER_DEG, longitude: P.longitude });

interface SpaceOpts {
  name?: string;
  description?: string;
  area?: string | null;
  at?: { latitude: number; longitude: number };
  isActive?: boolean;
  isArchived?: boolean;
  services?: { name?: string; category?: VendorCategory; isArchived?: boolean }[];
}

const makeSpace = async (tenantId: string | null, by: string, o: SpaceOpts = {}) => {
  const at = o.at ?? P;
  const space = await prisma.vendorSpace.create({
    data: {
      tenantId,
      name: o.name ?? `Vendor ${randomUUID().slice(0, 6)}`,
      description: o.description ?? `Listing ${run}`,
      area: o.area ?? null,
      email: `disc-${randomUUID()}@test.invalid`,
      latitude: at.latitude,
      longitude: at.longitude,
      isActive: o.isActive ?? true,
      isArchived: o.isArchived ?? false,
      archivedAt: o.isArchived ? new Date() : null,
      createdBy: by,
      updatedBy: by,
    },
  });
  for (const s of o.services ?? []) {
    await prisma.vendorService.create({
      data: {
        vendorSpaceId: space.id,
        name: s.name ?? `Service ${randomUUID().slice(0, 6)}`,
        category: s.category ?? 'OTHER',
        isArchived: s.isArchived ?? false,
        archivedAt: s.isArchived ? new Date() : null,
        createdBy: by,
        updatedBy: by,
      },
    });
  }
  if (tenantId === null) platformSpaceIds.push(space.id);
  return space;
};

// Each test's spaces under their own words, so tests don't see each other's.
const tag = () => `t${randomUUID().slice(0, 6)}`;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE', 'FREE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
  await writeTierConfig('FREE', { vendorMarketplace: false });
  searcherOrg = await createVendorOrg(tenantIds);
  searcher = await createActor('EVENT_ADMIN', searcherOrg.tenantId);
  owner = await createVendorOrg(tenantIds);
}, 60_000);
beforeEach(() => installFirebaseMock({}));
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await prisma.eventPass.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.vendorService.deleteMany({ where: { vendorSpaceId: { in: platformSpaceIds } } });
  await prisma.vendorSpace.deleteMany({ where: { id: { in: platformSpaceIds } } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: { in: strayUserIds } } });
  await deleteVendorOrgs(tenantIds, strayUserIds);
  if (restoreTiers) await restoreTiers();
}, 180_000);

describe('category, through services', () => {
  it("finds spaces with a non-archived service in the category; an archived service, a hidden or archived space doesn't count", async () => {
    const t = tag();
    const by = owner.admin.id;
    const caterer = await makeSpace(owner.tenantId, by, { name: `Caterer ${t}`, services: [{ category: 'CATERING' }] });
    const decorator = await makeSpace(owner.tenantId, by, {
      name: `Decorator ${t}`,
      services: [{ category: 'CATERING', isArchived: true }, { category: 'DECOR' }],
    });
    await makeSpace(owner.tenantId, by, { name: `Hidden ${t}`, isActive: false, services: [{ category: 'CATERING' }] });
    await makeSpace(owner.tenantId, by, { name: `Archived ${t}`, isArchived: true, services: [{ category: 'CATERING' }] });
    await makeSpace(owner.tenantId, by, { name: `No services ${t}` });

    const catering = await browse(`q=${t}&category=CATERING`);
    expect(catering.status, JSON.stringify(catering.body)).toBe(200);
    expect(ids(catering)).toEqual([caterer.id]);
    expect(catering.body.page.total).toBe(1);
    expect(ids(await browse(`q=${t}&category=decor`))).toEqual([decorator.id]);
    // Several: any of them (comma-separated or repeated).
    expect(ids(await browse(`q=${t}&category=CATERING,DECOR`))).toEqual([caterer.id, decorator.id]);
    expect(ids(await browse(`q=${t}&category=CATERING&category=DECOR`))).toEqual([caterer.id, decorator.id]);
    // No category: every listed space of the test.
    expect(ids(await browse(`q=${t}`))).toHaveLength(3);

    const bad = await browse('category=BALLOONS');
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('CATERING');
  }, 60_000);
});

describe('text (q)', () => {
  it("matches the name, the description and a live service's name, ignoring case and accents; every word must match", async () => {
    const t = tag();
    const by = owner.admin.id;
    const byName = await makeSpace(owner.tenantId, by, { name: `Crème Brûlée ${t}` });
    const byDescription = await makeSpace(owner.tenantId, by, { name: `Desc ${t}`, description: `Listing ${run} with Ünique drinks` });
    const byService = await makeSpace(owner.tenantId, by, { name: `Svc ${t}`, services: [{ name: 'Jumping CASTLES' }] });
    await makeSpace(owner.tenantId, by, { name: `Old svc ${t}`, services: [{ name: 'Retired zorbing', isArchived: true }] });

    expect(ids(await browse(`q=${t}%20creme%20BRULEE`))).toEqual([byName.id]);
    expect(ids(await browse(`q=${t}%20unique`))).toEqual([byDescription.id]);
    expect(ids(await browse(`q=${t}%20castles`))).toEqual([byService.id]);
    // An archived service's name isn't searched.
    expect(ids(await browse(`q=${t}%20zorbing`))).toEqual([]);
    // Every word: one that matches nothing leaves nothing.
    expect(ids(await browse(`q=${t}%20creme%20castles`))).toEqual([]);
    // LIKE's wildcards are literal.
    expect(ids(await browse(`q=${t}%20%25`))).toEqual([]);
    expect(ids(await browse(`q=${t}%20_`))).toEqual([]);
  }, 60_000);
});

describe('order', () => {
  it('with a location: nearest first through the rings, whole-km distance and ringKm; q never reorders; a radius is a hard cap', async () => {
    const t = tag();
    const by = owner.admin.id;
    const kms = [150, 5, 80, 400, 20, 40, 10.4];
    const spaces = [];
    for (const km of kms) spaces.push({ km, space: await makeSpace(owner.tenantId, by, { name: `Ring ${km} ${t}`, at: north(km), services: [{ name: km % 2 === 0 ? 'Even' : 'Odd' }] }) });
    const nearest = [...spaces].sort((a, b) => a.km - b.km);

    const res = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&q=${run}%20${t}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(ids(res)).toEqual(nearest.map((s) => s.space.id));
    expect(res.body.data.map((s: { distanceKm: number }) => s.distanceKm)).toEqual([5, 10, 20, 40, 80, 150, 400]);
    expect(res.body.data.map((s: { ringKm: number | null }) => s.ringKm)).toEqual([10, 10, 30, 50, 100, null, null]);
    expect(res.body.page).toEqual({ page: 1, pageSize: null, total: 7 });

    // q filters, keeping the ring order of what is left.
    const even = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&q=${run}%20${t}%20even`);
    expect(ids(even)).toEqual(nearest.filter((s) => s.km % 2 === 0).map((s) => s.space.id));

    // A radius: a cap (100 km), and at most 200 km.
    const capped = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&radius=100&q=${run}%20${t}`);
    expect(ids(capped)).toEqual(nearest.filter((s) => s.km <= 100).map((s) => s.space.id));
    const huge = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&radius=99999&q=${run}%20${t}`);
    expect(ids(huge)).toEqual(nearest.filter((s) => s.km <= 200).map((s) => s.space.id));

    // Never the exact distance: rings follow the whole km shown.
    expect([ringOf(10), ringOf(11), ringOf(100), ringOf(101)]).toEqual([10, 30, 100, null]);
  }, 60_000);

  it("a radius is a circle: a space in the search box's corner but beyond the radius is left out", async () => {
    const t = tag();
    // 90 km north and 90 km east: inside a 100 km box, about 128 km away.
    const corner = {
      latitude: P.latitude + 90 / KM_PER_DEG,
      longitude: P.longitude + 90 / (KM_PER_DEG * Math.cos((P.latitude * Math.PI) / 180)),
    };
    const inCorner = await makeSpace(owner.tenantId, owner.admin.id, { name: `Corner ${t}`, at: corner });
    const inside = await makeSpace(owner.tenantId, owner.admin.id, { name: `Inside ${t}`, at: north(60) });
    const at = `latitude=${P.latitude}&longitude=${P.longitude}&q=${t}`;
    expect(ids(await get(searcher, `/api/vendors/nearby?${at}&radius=100`))).toEqual([inside.id]);
    const all = await get(searcher, `/api/vendors/nearby?${at}`);
    expect(ids(all)).toEqual([inside.id, inCorner.id]);
    expect(all.body.data[1].distanceKm).toBe(128);
  }, 30_000);

  it('a tie in distance is broken by name', async () => {
    const t = tag();
    const at = north(3);
    const b = await makeSpace(owner.tenantId, owner.admin.id, { name: `Bravo ${t}`, at });
    const a = await makeSpace(owner.tenantId, owner.admin.id, { name: `Alpha ${t}`, at });
    const res = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&q=${t}`);
    expect(ids(res)).toEqual([a.id, b.id]);
  }, 30_000);

  it('without a location: by name (case aside), with no distance', async () => {
    const t = tag();
    const c = await makeSpace(owner.tenantId, owner.admin.id, { name: `charlie ${t}`, at: north(1) });
    const a = await makeSpace(owner.tenantId, owner.admin.id, { name: `Alpha ${t}`, at: north(300) });
    const b = await makeSpace(owner.tenantId, owner.admin.id, { name: `bravo ${t}`, at: north(50) });
    const res = await browse(`q=${t}`);
    expect(ids(res)).toEqual([a.id, b.id, c.id]);
    for (const s of res.body.data) {
      expect(s).not.toHaveProperty('distanceKm');
      expect(s).not.toHaveProperty('ringKm');
    }
  }, 30_000);
});

describe('region', () => {
  it("matches the area's words (case and accents aside), by name; not with coordinates", async () => {
    const t = tag();
    const gardens = await makeSpace(owner.tenantId, owner.admin.id, { name: `G ${t}`, area: 'Gardens, Cape Town' });
    const sandton = await makeSpace(owner.tenantId, owner.admin.id, { name: `S ${t}`, area: 'Sandton, Johannesburg' });
    const accents = await makeSpace(owner.tenantId, owner.admin.id, { name: `A ${t}`, area: 'Bömelfontein, Free State' });
    await makeSpace(owner.tenantId, owner.admin.id, { name: `N ${t}`, area: null });

    expect(ids(await browse(`q=${t}&region=cape%20TOWN`))).toEqual([gardens.id]);
    expect(ids(await browse(`q=${t}&region=johannes`))).toEqual([sandton.id]);
    expect(ids(await browse(`q=${t}&region=bomelfontein`))).toEqual([accents.id]);
    expect(ids(await browse(`q=${t}&region=durban`))).toEqual([]);

    const both = await browse(`q=${t}&region=cape&latitude=${P.latitude}&longitude=${P.longitude}`);
    expect(both.status).toBe(400);
    expect((await browse(`q=${t}&region=cape&radius=10`)).status).toBe(400);
  }, 30_000);
});

describe('visibility: the one rule', () => {
  it("hides a space whose own organisation's plan lacks the marketplace, or that is suspended or archived; shows a platform-level space", async () => {
    const t = tag();
    const listed = await makeSpace(owner.tenantId, owner.admin.id, { name: `Listed ${t}` });
    const platform = await makeSpace(null, owner.admin.id, { name: `Platform ${t}` });

    const freeOrg = await createVendorOrg(tenantIds);
    await prisma.tenant.update({ where: { id: freeOrg.tenantId }, data: { subscriptionTier: 'FREE' } });
    const onFree = await makeSpace(freeOrg.tenantId, freeOrg.admin.id, { name: `Free ${t}` });

    const suspendedOrg = await createVendorOrg(tenantIds);
    await makeSpace(suspendedOrg.tenantId, suspendedOrg.admin.id, { name: `Suspended ${t}` });
    await prisma.tenant.update({ where: { id: suspendedOrg.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });

    const archivedOrg = await createVendorOrg(tenantIds);
    await makeSpace(archivedOrg.tenantId, archivedOrg.admin.id, { name: `Archived org ${t}` });
    await prisma.tenant.update({ where: { id: archivedOrg.tenantId }, data: { isArchived: true } });

    await makeSpace(owner.tenantId, owner.admin.id, { name: `Hidden ${t}`, isActive: false });
    await makeSpace(owner.tenantId, owner.admin.id, { name: `Archived ${t}`, isArchived: true });

    const found = await browse(`q=${t}`);
    expect(ids(found)).toEqual([listed.id, platform.id]);
    // Counted by the same rule, not just left off the page.
    expect(found.body.page.total).toBe(2);

    // The plan decides, read now: the free org's space appears once FREE has the marketplace.
    await writeTierConfig('FREE', { vendorMarketplace: true });
    try {
      expect(ids(await browse(`q=${t}`))).toEqual([onFree.id, listed.id, platform.id]);
    } finally {
      await writeTierConfig('FREE', { vendorMarketplace: false });
    }

    // The same rule for one profile: 404.
    expect((await get(searcher, `/api/vendors/discover/${onFree.id}`)).status).toBe(404);
    expect((await get(searcher, `/api/vendors/discover/${platform.id}`)).status).toBe(200);
  }, 90_000);

  it('the vendors feature off: the engine finds nothing; the routes 404, except for a super admin', async () => {
    const t = tag();
    const space = await makeSpace(owner.tenantId, owner.admin.id, { name: `Feature ${t}` });
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    expect((await discoverVendors({ q: t })).items).toEqual([]);
    expect((await discoverVendors({ q: t }, { ignoreFeatureFlag: true })).items.map((s) => s.id)).toEqual([space.id]);
    expect((await browse(`q=${t}`)).status).toBe(404);
    const superAdmin = await createActor('SUPER_ADMIN', null);
    strayUserIds.push(superAdmin.id);
    const res = await browse(`q=${t}`, superAdmin);
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([space.id]);
  }, 30_000);
});

describe('paging', () => {
  it('pages in order with the total; no paging parameters is every result; bad values are a 400', async () => {
    const t = tag();
    const made = [];
    for (const n of ['A', 'B', 'C', 'D', 'E']) made.push(await makeSpace(owner.tenantId, owner.admin.id, { name: `${n} ${t}` }));
    const all = made.map((s) => s.id);

    const pages = [];
    for (const page of [1, 2, 3]) {
      const res = await browse(`q=${t}&page=${page}&pageSize=2`);
      expect(res.status).toBe(200);
      expect(res.body.page).toEqual({ page, pageSize: 2, total: 5 });
      pages.push(...ids(res));
    }
    expect(pages).toEqual(all);
    expect(ids(await browse(`q=${t}&page=4&pageSize=2`))).toEqual([]);

    const unpaged = await browse(`q=${t}`);
    expect(ids(unpaged)).toEqual(all);
    expect(unpaged.body.page).toEqual({ page: 1, pageSize: null, total: 5 });
    expect((await browse(`q=${t}&page=2`)).body.page).toEqual({ page: 2, pageSize: 25, total: 5 });

    // Paging a location search too.
    const near = await get(searcher, `/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&q=${t}&pageSize=3`);
    expect(near.body.page).toEqual({ page: 1, pageSize: 3, total: 5 });
    expect(near.body.data).toHaveLength(3);

    for (const bad of ['page=0', 'pageSize=101', 'page=1.5', 'pageSize=abc']) expect((await browse(`q=${t}&${bad}`)).status, bad).toBe(400);
  }, 60_000);
});

describe('one engine: Browse, Nearby and Discover agree', () => {
  it('the same inputs give the same results on each route', async () => {
    const t = tag();
    const s1 = await makeSpace(owner.tenantId, owner.admin.id, { name: `One ${t}`, at: north(12), services: [{ category: 'FLORISTRY', name: 'Bouquets' }] });
    const s2 = await makeSpace(owner.tenantId, owner.admin.id, { name: `Two ${t}`, at: north(2), services: [{ category: 'FLORISTRY' }] });
    await makeSpace(owner.tenantId, owner.admin.id, { name: `Three ${t}`, at: north(1), services: [{ category: 'DECOR' }] });

    const params = `latitude=${P.latitude}&longitude=${P.longitude}&q=${t}&category=FLORISTRY&pageSize=10`;
    const viaBrowse = await get(searcher, `/api/vendors/browse?${params}`);
    const viaNearby = await get(searcher, `/api/vendors/nearby?${params}`);
    expect(viaBrowse.status).toBe(200);
    expect(viaNearby.body).toEqual(viaBrowse.body);
    expect(ids(viaBrowse)).toEqual([s2.id, s1.id]);

    // One profile: the same listing as its search result, with the location or without.
    for (const item of viaBrowse.body.data) {
      const profile = await get(searcher, `/api/vendors/discover/${item.id}?latitude=${P.latitude}&longitude=${P.longitude}`);
      expect(profile.body.data).toEqual(item);
    }
    const plain = (await browse(`q=${t}&category=FLORISTRY`)).body.data;
    for (const item of plain) expect((await get(searcher, `/api/vendors/discover/${item.id}`)).body.data).toEqual(item);

    // And the engine itself, as ticket 18 will call it.
    const direct = await discoverVendors({ q: t, categories: ['FLORISTRY'], location: P, paging: { page: 1, pageSize: 10 } });
    expect(JSON.parse(JSON.stringify(direct))).toEqual({ items: viaBrowse.body.data, page: viaBrowse.body.page });
  }, 60_000);
});

describe('the Event Pass exception (nearby?eventId)', () => {
  it("searches from the event's venue on the event's plan, for an organisation whose own plan has no marketplace", async () => {
    const t = tag();
    const freeTenant = await createTenant(`Pass org ${run}`);
    tenantIds.push(freeTenant.id);
    await prisma.tenant.update({ where: { id: freeTenant.id }, data: { subscriptionTier: 'FREE' } });
    const organiser = await createActor('TENANT_ADMIN', freeTenant.id);
    const by = organiser.id;
    const venue = north(500);
    const event = await prisma.event.create({ data: { tenantId: freeTenant.id, createdByUserId: by, name: `Pass ${t}`, status: 'PUBLISHED', createdBy: by, updatedBy: by } });
    eventIds.push(event.id);
    await prisma.eventDay.create({
      data: { eventId: event.id, label: 'Day 1', date: new Date('2027-09-01'), latitude: venue.latitude, longitude: venue.longitude, createdBy: by, updatedBy: by },
    });

    const near = await makeSpace(owner.tenantId, owner.admin.id, { name: `Near venue ${t}`, at: { latitude: venue.latitude + 0.05, longitude: venue.longitude } });
    const far = await makeSpace(owner.tenantId, owner.admin.id, { name: `Far ${t}`, at: P });

    // Without a pass: the FREE plan has no marketplace.
    const refused = await get(organiser, `/api/vendors/nearby?eventId=${event.id}&q=${t}`);
    expect(refused.status).toBe(403);
    expect((await get(organiser, `/api/vendors/browse?q=${t}`)).status).toBe(403);

    // A Large pass (Elevate's settings) opens the event's search, and only it.
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId: freeTenant.id, passTier: 'LARGE' } });
    const res = await get(organiser, `/api/vendors/nearby?eventId=${event.id}&q=${t}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(ids(res)).toEqual([near.id, far.id]);
    expect(res.body.data.map((s: { distanceKm: number }) => s.distanceKm)).toEqual([6, 500]);
    expect(res.body.data.map((s: { ringKm: number | null }) => s.ringKm)).toEqual([10, null]);
    // The same as a coordinate search from the venue, by someone who may search.
    const same = await get(searcher, `/api/vendors/nearby?latitude=${venue.latitude}&longitude=${venue.longitude}&q=${t}`);
    expect(res.body).toEqual(same.body);
    // The radius caps it; a location of its own is refused.
    expect(ids(await get(organiser, `/api/vendors/nearby?eventId=${event.id}&q=${t}&radius=50`))).toEqual([near.id]);
    expect((await get(organiser, `/api/vendors/nearby?eventId=${event.id}&latitude=1&longitude=1`)).status).toBe(400);
    expect((await get(organiser, `/api/vendors/browse?q=${t}`)).status).toBe(403);
  }, 60_000);
});

describe('GET /api/vendors/categories', () => {
  it('lists every service category with its label', async () => {
    const res = await get(searcher, '/api/vendors/categories');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { value: 'CATERING', label: 'Catering' },
      { value: 'DECOR', label: 'Decor' },
      { value: 'FURNITURE', label: 'Furniture' },
      { value: 'PHOTOGRAPHY', label: 'Photography' },
      { value: 'ENTERTAINMENT', label: 'Entertainment' },
      { value: 'FLORISTRY', label: 'Floristry' },
      { value: 'OTHER', label: 'Other' },
    ]);
  });
});

describe('service category: checked on create and edit', () => {
  it('a missing or unknown category is a 422, not a 500; a known one saves', async () => {
    const space = await makeSpace(owner.tenantId, owner.admin.id, { name: `Cat ${tag()}` });
    const post = (body: Record<string, unknown>) => request(app).post(`/api/vendors/${space.id}/services`).set(headersFor(owner.admin)).send(body);

    for (const category of [undefined, 'BALLOONS', 'catering', 7, null]) {
      const res = await post({ name: 'Svc', ...(category !== undefined && { category }) });
      expect(res.status, `${String(category)}: ${JSON.stringify(res.body)}`).toBe(422);
      expect(res.body.message).toContain('CATERING');
    }
    const ok = await post({ name: 'Svc', category: 'PHOTOGRAPHY' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);

    const put = (body: Record<string, unknown>) =>
      request(app).put(`/api/vendors/${space.id}/services/${ok.body.data.id}`).set(headersFor(owner.admin)).send(body);
    for (const category of ['BALLOONS', null, 3]) expect((await put({ category })).status, String(category)).toBe(422);
    expect((await put({ name: 'Renamed' })).status).toBe(200);
    const saved = await put({ category: 'DECOR' });
    expect(saved.status).toBe(200);
    expect(saved.body.data.category).toBe('DECOR');
  }, 30_000);

  it('a category sent for a space is ignored, like any unknown key', async () => {
    const res = await request(app).post('/api/vendors').set(headersFor(owner.admin)).send({
      name: `Spaced ${tag()}`, email: `sp-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, category: 'CATERING',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).not.toHaveProperty('category');
  }, 30_000);
});
