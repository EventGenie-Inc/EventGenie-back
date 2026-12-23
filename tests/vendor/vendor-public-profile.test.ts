import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { parseVendorWebsite, publicVendorWebsite, VENDOR_WEBSITE_MAX_LENGTH } from '../../src/modules/vendor/vendor-area.util.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs } from './helpers.js';

// ─────────────────────────────────────────
//  A vendor's public profile (2026-12-15): GET /api/vendors/discover/:id,
//  one space's public listing, opened by direct link. The same fields,
//  roles and plan gate as marketplace search; archived or inactive 404.
//  And the space's website: validated when sent, returned on its own reads.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const strayUserIds: string[] = [];

const get = (actor: Actor, path: string) => request(app).get(path).set(headersFor(actor));
const profile = (actor: Actor, id: string) => get(actor, `/api/vendors/discover/${id}`);

// The search listing's keys (vendor-admins.test.ts), without distanceKm.
const SPACE_KEYS = ['id', 'name', 'description', 'area', 'latitude', 'longitude', 'isVerified', 'imageUrl', 'vendorServices']; // no isPriority (Ticket 16)
const CONTACT_KEYS = ['email', 'phoneNumber', 'website'];

let restoreTiers: (() => Promise<void>) | null = null;
beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
});
beforeEach(() => installFirebaseMock({}));
afterAll(async () => {
  if (restoreTiers) await restoreTiers();
  await deleteVendorOrgs(tenantIds, strayUserIds);
}, 180_000);

// A listed space made through the API (area derived), with contact details,
// listing and service images (public ids), a service with an active and an
// archived product; a vendor admin of it; and a searcher of another
// organisation (an event admin).
const listing = async () => {
  const searcherOrg = await createVendorOrg(tenantIds);
  const searcher = await createActor('EVENT_ADMIN', searcherOrg.tenantId);

  const listed = await createVendorOrg(tenantIds);
  const email = `profile-${randomUUID()}@test.invalid`;
  const created = await request(app).post('/api/vendors').set(headersFor(listed.admin)).send({
    name: `Profile ${randomUUID().slice(0, 8)}`,
    description: 'Flowers for weddings',
    email,
    phoneNumber: '+27 21 555 0123',
    website: 'https://flowers.example.test',
    address: '8 Kloof St, Gardens, Cape Town, 8001, South Africa',
    latitude: -33.931234,
    longitude: 18.411678,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const space = await prisma.vendorSpace.update({
    where: { id: created.body.data.id },
    data: {
        imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/test/profile.jpg',
        imagePublicId: 'test/t/secret-public-id',
        // The old lists (unused since Ticket 16, Round 4) never reach a response.
        imageUrls: ['https://res.cloudinary.com/x/image/upload/v1/test/old-list.jpg'],
        imagePublicIds: ['test/t/old-list-public-id'],
      },
  });
  const owner = await createVendor(listed.tenantId, [space.id], listed.admin.id);
  const service = await createService(space.id, listed.admin.id);
  await prisma.vendorService.update({ where: { id: service.id }, data: { imagePublicId: 'test/t/service-public-id', imagePublicIds: ['test/t/old-service-list'] } });
  const product = await prisma.product.create({
    data: { vendorServiceId: service.id, name: 'Bouquet', price: 450, imagePublicId: 'test/t/product-public-id', imagePublicIds: ['test/t/old-product-list'], createdBy: listed.admin.id, updatedBy: listed.admin.id },
  });
  await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Old bouquet', isArchived: true, createdBy: listed.admin.id, updatedBy: listed.admin.id } });
  await prisma.vendorService.create({
    data: { vendorSpaceId: space.id, name: 'Retired service', category: 'DECOR', isArchived: true, createdBy: listed.admin.id, updatedBy: listed.admin.id },
  });
  return { searcher, searcherOrg, listed, space, owner, product, email };
};

describe('GET /api/vendors/discover/:id: one public profile', () => {
  it('the same public listing as search: area, rounded coordinates, services with products, images; no address, exact coordinates, contact details, users or internal fields', async () => {
    const { searcher, listed, space, owner, product, email } = await listing();
    const res = await profile(searcher, space.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const found = res.body.data;

    expect(Object.keys(found).sort()).toEqual([...SPACE_KEYS].sort());
    expect(found).toMatchObject({
      id: space.id, name: space.name, description: 'Flowers for weddings', area: 'Gardens, Cape Town',
      latitude: -33.93, longitude: 18.41, isVerified: false,
      imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/test/profile.jpg',
    });
    expect(found.vendorServices).toHaveLength(1);
    expect(Object.keys(found.vendorServices[0]).sort()).toEqual(
      ['id', 'name', 'category', 'description', 'operatingDays', 'operatingHours', 'imageUrl', 'products'].sort()
    );
    expect(found.vendorServices[0].products).toEqual([
      { id: product.id, name: 'Bouquet', description: null, price: 450, currency: 'ZAR', isAvailable: true, imageUrl: null },
    ]);

    // Exactly what browse returns for the same space.
    const browse = await get(searcher, '/api/vendors/browse');
    expect(browse.status).toBe(200);
    expect(found).toEqual(browse.body.data.find((s: { id: string }) => s.id === space.id));

    const text = JSON.stringify(found);
    for (const secret of [
      'Kloof St', '8001', '931234', '411678', email, '555 0123', 'flowers.example.test', 'public-id', 'old-list', 'imageUrls', 'imagePublicId',
      listed.tenantId, listed.admin.id, listed.admin.email, owner.id, owner.email, owner.firebaseUid,
      'firebaseUid', 'vendorSpaceUsers', 'createdBy', 'updatedBy', 'tenant', 'show', 'isActive', 'isArchived', 'archivedAt',
      'Old bouquet', 'Retired service',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  }, 60_000);

  it('each contact field only when its switch is on', async () => {
    const { searcher, space, owner, email } = await listing();
    const expected: Record<string, string> = { email, phoneNumber: '+27 21 555 0123', website: 'https://flowers.example.test' };
    for (const [flag, field] of [['showEmail', 'email'], ['showPhone', 'phoneNumber'], ['showWebsite', 'website']] as const) {
      const on = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner))
        .send({ showEmail: false, showPhone: false, showWebsite: false, [flag]: true });
      expect(on.status, JSON.stringify(on.body)).toBe(200);
      const found = (await profile(searcher, space.id)).body.data;
      expect(CONTACT_KEYS.filter((k) => k in found), flag).toEqual([field]);
      expect(found[field]).toBe(expected[field]);
    }
    // A switch on with nothing to show: no key.
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { website: null, phoneNumber: null, showPhone: true, showWebsite: true } });
    const none = (await profile(searcher, space.id)).body.data;
    expect(CONTACT_KEYS.filter((k) => k in none)).toEqual([]);
  }, 60_000);

  it('archived, inactive or unknown: the same 404, for every role, the owner included', async () => {
    const { searcher, listed, space, owner } = await listing();
    const superAdmin = await createActor('SUPER_ADMIN', null);
    strayUserIds.push(superAdmin.id);
    const callers = [searcher, listed.admin, owner, superAdmin];

    for (const actor of callers) expect((await profile(actor, space.id)).status).toBe(200);

    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isActive: false } });
    for (const actor of callers) {
      const res = await profile(actor, space.id);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Vendor space not found');
    }

    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isActive: true, isArchived: true, archivedAt: new Date() } });
    for (const actor of callers) expect((await profile(actor, space.id)).status).toBe(404);

    expect((await profile(searcher, `missing-${randomUUID()}`)).status).toBe(404);
  }, 60_000);

  it('who may call it is as for search: the plan gate (403 with the same message), the roles, and vendors off', async () => {
    const { searcher, searcherOrg, space } = await listing();
    const browseRefusal = async () => (await get(searcher, '/api/vendors/browse')).body;

    await writeTierConfig('ELEVATE', { vendorMarketplace: false, maxVendorSpaces: null });
    try {
      const res = await profile(searcher, space.id);
      expect(res.status).toBe(403);
      expect(res.body.message).toBe((await browseRefusal()).message);
      // Refused before the lookup: an unknown id is the same 403, not a 404.
      expect((await profile(searcher, `missing-${randomUUID()}`)).status).toBe(403);
    } finally {
      await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
    }

    // Every platform role may search (requireEventAdminOrVendor), so every
    // one may open a profile: the tenant admin and a vendor admin of the
    // searching organisation as well as its event admin.
    const searchingVendor = await createVendor(searcherOrg.tenantId, [], searcherOrg.admin.id);
    for (const actor of [searcherOrg.admin, searchingVendor]) expect((await profile(actor, space.id)).status).toBe(200);

    // No sign-in.
    expect((await request(app).get(`/api/vendors/discover/${space.id}`)).status).toBe(401);
  }, 60_000);
});

describe("a vendor space's website", () => {
  it('validated on update: a web address, at most 2,000 characters; refused leaves it unchanged', async () => {
    const { space, owner } = await listing();
    const put = (website: unknown) => request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ website });

    for (const bad of [
      'javascript:alert(1)', 'mailto:hi@example.test', 'ftp://files.example.test', 'https://user:pw@example.test',
      'not a website', 'localhost', 'https://localhost:3000', 42, true, ['https://example.test'],
      `https://example.test/${'a'.repeat(VENDOR_WEBSITE_MAX_LENGTH)}`,
    ]) {
      const res = await put(bad);
      expect(res.status, String(bad)).toBe(422);
      expect(res.body.message, String(bad)).toMatch(/website/i);
    }
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).website).toBe('https://flowers.example.test');

    // A bare domain gets https:// in front; http and https are kept as typed.
    expect((await put('www.flowers.example.test')).body.data.website).toBe('https://www.flowers.example.test');
    expect((await put('  http://flowers.example.test/shop?x=1  ')).body.data.website).toBe('http://flowers.example.test/shop?x=1');
    const longest = `https://example.test/${'a'.repeat(VENDOR_WEBSITE_MAX_LENGTH - 'https://example.test/'.length)}`;
    expect((await put(longest)).status).toBe(200);

    // Blank or null clears it.
    expect((await put('  ')).body.data.website).toBeNull();
    await put('https://flowers.example.test');
    expect((await put(null)).body.data.website).toBeNull();

    // Not sent: unchanged.
    await put('https://flowers.example.test');
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ name: 'Renamed' })).body.data.website)
      .toBe('https://flowers.example.test');
  }, 60_000);

  it('validated on create too; returned on the space\'s own reads (by id, the list, /mine)', async () => {
    const { listed, space, owner } = await listing();
    const create = (website: unknown) => request(app).post('/api/vendors').set(headersFor(listed.admin)).send({
      name: `Site ${randomUUID().slice(0, 8)}`, email: `site-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, website,
    });
    const before = await prisma.vendorSpace.count({ where: { tenantId: listed.tenantId } });
    expect((await create('javascript:alert(1)')).status).toBe(422);
    expect(await prisma.vendorSpace.count({ where: { tenantId: listed.tenantId } })).toBe(before);
    const made = await create('shop.example.test');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.data.website).toBe('https://shop.example.test');

    for (const actor of [listed.admin, owner]) {
      expect((await get(actor, `/api/vendors/${space.id}`)).body.data.website).toBe('https://flowers.example.test');
      const list = (await get(actor, '/api/vendors')).body.data as { id: string; website: string | null }[];
      expect(list.find((s) => s.id === space.id)?.website).toBe('https://flowers.example.test');
    }
    const mine = (await get(owner, '/api/vendors/mine')).body.data as { id: string; website?: string | null }[];
    expect(mine.find((s) => s.id === space.id)?.website).toBe('https://flowers.example.test');
  }, 60_000);

  it('a saved website reaches search and the profile only when it passes the rule (Levy, 15 Dec); the space\'s own read keeps it', async () => {
    const { searcher, listed, space } = await listing();
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { showWebsite: true } });
    // Search's every surface and the profile, for this space.
    const publicWebsites = async () => {
      const browse = (await get(searcher, '/api/vendors/browse')).body.data.find((s: { id: string }) => s.id === space.id);
      const nearby = (await get(searcher, '/api/vendors/nearby?latitude=-33.93&longitude=18.41&radius=5')).body.data
        .find((s: { id: string }) => s.id === space.id);
      const one = (await profile(searcher, space.id)).body.data;
      return [browse, nearby, one].map((found: Record<string, unknown>) => {
        expect(found).toBeTruthy();
        return 'website' in found ? found.website : 'absent';
      });
    };

    // Saved before the rule existed, written straight to the table.
    for (const bad of ['javascript:alert(1)', 'mailto:hi@example.test', 'https://user:pw@example.test', 'not a website', 'http://nodot', 'x'.repeat(2001)]) {
      await prisma.vendorSpace.update({ where: { id: space.id }, data: { website: bad } });
      expect(await publicWebsites(), bad).toEqual(['absent', 'absent', 'absent']);
      expect((await get(listed.admin, `/api/vendors/${space.id}`)).body.data.website, bad).toBe(bad);
    }

    // Passing values: sent as the rule saves them.
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { website: 'http://flowers.example.test/shop' } });
    expect(await publicWebsites()).toEqual(Array(3).fill('http://flowers.example.test/shop'));
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { website: 'www.flowers.example.test' } });
    expect(await publicWebsites()).toEqual(Array(3).fill('https://www.flowers.example.test'));

    // Its switch still rules: off, none.
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { showWebsite: false } });
    expect(await publicWebsites()).toEqual(['absent', 'absent', 'absent']);
  }, 60_000);

  it('the rule on its own', () => {
    expect(parseVendorWebsite(undefined)).toBeUndefined();
    expect(parseVendorWebsite(null)).toBeNull();
    expect(parseVendorWebsite('')).toBeNull();
    expect(parseVendorWebsite('example.co.za')).toBe('https://example.co.za');
    expect(parseVendorWebsite('example.co.za:8080/menu')).toBe('https://example.co.za:8080/menu');
    expect(parseVendorWebsite('HTTPS://Example.co.za')).toBe('HTTPS://Example.co.za');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'https://exa mple.co.za', 'https://a@example.co.za', 'http://nodot']) {
      expect(() => parseVendorWebsite(bad), bad).toThrow(/website/i);
      expect(publicVendorWebsite(bad), bad).toBeNull();
    }
    expect(publicVendorWebsite(null)).toBeNull();
    expect(publicVendorWebsite('  ')).toBeNull();
    expect(publicVendorWebsite('example.co.za')).toBe('https://example.co.za');
  });
});
