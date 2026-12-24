import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createTenant, headersFor, installFirebaseMock, assign, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';

// ─────────────────────────────────────────
//  Ticket 23, Round 1: AN EVENT ADMIN ONLY DISCOVERS VENDORS (Levy, 24 Dec)
//
//  Every vendor management route (the organisation's own vendor list, a
//  space, its services, products, pictures, page and vendor admins; reads
//  and writes) refuses an event admin with the standard 403, before any
//  space is looked up, and changes nothing. Discovery (categories, browse,
//  nearby, nearby by event with the Event Pass exception, a discover
//  profile) stays open to them. Tenant admins, vendor admins and super
//  admins keep exactly the answers they had.
// ─────────────────────────────────────────

const STANDARD_403 = 'You do not have permission to access this resource';
const tenantIds: string[] = [];
const eventIds: string[] = [];
const strayUserIds: string[] = [];
let restoreTiers: (() => Promise<void>) | null = null;

let org: VendorOrg;
let vendorAdmin: Actor;
let eventAdmin: Actor;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE', 'FREE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
  await writeTierConfig('FREE', { vendorMarketplace: false });
  org = await createVendorOrg(tenantIds);
  vendorAdmin = await createVendor(org.tenantId, [], org.admin.id);
  eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
}, 60_000);
beforeEach(() => installFirebaseMock({}));
afterAll(async () => {
  await prisma.eventPass.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: { in: strayUserIds } } });
  await deleteVendorOrgs(tenantIds, strayUserIds);
  if (restoreTiers) await restoreTiers();
}, 180_000);

// One space with a service and a product, its own vendor admin linked
// (when given), and a second vendor account a tenant admin may link.
interface Fixture {
  spaceId: string;
  serviceId: string;
  productId: string;
  linkUserId: string;
}

const makeFixture = async (linkedVendor?: Actor): Promise<Fixture> => {
  const space = await createSpace(org.tenantId, org.admin.id, { name: `T23 ${randomUUID().slice(0, 6)}` });
  if (linkedVendor) await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: space.id, userId: linkedVendor.id, createdBy: org.admin.id } });
  const service = await createService(space.id, org.admin.id);
  const product = await prisma.product.create({
    data: { vendorServiceId: service.id, name: `Product ${randomUUID().slice(0, 6)}`, createdBy: org.admin.id, updatedBy: org.admin.id },
  });
  const link = await createVendor(org.tenantId, [], org.admin.id);
  return { spaceId: space.id, serviceId: service.id, productId: product.id, linkUserId: link.id };
};

type Method = 'get' | 'post' | 'put' | 'delete';
interface RouteCase {
  name: string;
  method: Method;
  path: (f: Fixture) => string;
  body?: (f: Fixture) => Record<string, unknown>;
  // The answer each role had before Ticket 23 and keeps (eventAdmin: 403).
  tenantAdmin: number;
  vendorAdmin: number;
}

// Every vendor management route, in an order that never needs what an
// earlier one removed (archives and the unlink last, the space's archive
// at the very end).
const MANAGEMENT_ROUTES: RouteCase[] = [
  { name: "GET /api/vendors (the organisation's own vendors)", method: 'get', path: () => '/api/vendors', tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET /api/vendors?state=ALL', method: 'get', path: () => '/api/vendors?state=ALL', tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET /api/vendors/mine', method: 'get', path: () => '/api/vendors/mine', tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET /api/vendors/:id', method: 'get', path: (f) => `/api/vendors/${f.spaceId}`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET services', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/services`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET a service', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET products', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET a product', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products/${f.productId}`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET the page', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/page`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET the page slug check', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/page/slug-check?slug=t23-${randomUUID().slice(0, 8)}`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'GET vendor admins', method: 'get', path: (f) => `/api/vendors/${f.spaceId}/users`, tenantAdmin: 200, vendorAdmin: 403 },
  {
    name: 'POST /api/vendors (create a space)',
    method: 'post',
    path: () => '/api/vendors',
    body: () => ({ name: `T23 new ${randomUUID().slice(0, 6)}`, email: `t23-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4 }),
    tenantAdmin: 201,
    vendorAdmin: 403,
  },
  { name: 'PUT /api/vendors/:id', method: 'put', path: (f) => `/api/vendors/${f.spaceId}`, body: () => ({ description: 'Edited by the test' }), tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'PUT the page', method: 'put', path: (f) => `/api/vendors/${f.spaceId}/page`, body: () => ({ enabled: false }), tenantAdmin: 200, vendorAdmin: 200 },
  {
    name: 'POST a service',
    method: 'post',
    path: (f) => `/api/vendors/${f.spaceId}/services`,
    body: () => ({ name: `T23 service ${randomUUID().slice(0, 6)}`, category: 'DECOR' }),
    tenantAdmin: 201,
    vendorAdmin: 201,
  },
  { name: 'PUT a service', method: 'put', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}`, body: () => ({ description: 'Edited' }), tenantAdmin: 200, vendorAdmin: 200 },
  {
    name: 'POST a product',
    method: 'post',
    path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products`,
    body: () => ({ name: `T23 product ${randomUUID().slice(0, 6)}` }),
    tenantAdmin: 201,
    vendorAdmin: 201,
  },
  {
    name: 'PUT a product',
    method: 'put',
    path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products/${f.productId}`,
    body: () => ({ description: 'Edited' }),
    tenantAdmin: 200,
    vendorAdmin: 200,
  },
  {
    name: "POST /api/uploads/signature (a space's picture)",
    method: 'post',
    path: () => '/api/uploads/signature',
    body: (f) => ({ purpose: 'VENDOR_SPACE', vendorSpaceId: f.spaceId }),
    tenantAdmin: 200,
    vendorAdmin: 200,
  },
  {
    name: "POST /api/uploads/signature (a product's picture)",
    method: 'post',
    path: () => '/api/uploads/signature',
    body: (f) => ({ purpose: 'VENDOR_PRODUCT', vendorSpaceId: f.spaceId, vendorServiceId: f.serviceId }),
    tenantAdmin: 200,
    vendorAdmin: 200,
  },
  { name: 'POST link a vendor admin', method: 'post', path: (f) => `/api/vendors/${f.spaceId}/users`, body: (f) => ({ userId: f.linkUserId }), tenantAdmin: 201, vendorAdmin: 403 },
  { name: 'DELETE unlink a vendor admin', method: 'delete', path: (f) => `/api/vendors/${f.spaceId}/users/${f.linkUserId}`, tenantAdmin: 200, vendorAdmin: 403 },
  { name: 'DELETE a product (archive)', method: 'delete', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products/${f.productId}`, tenantAdmin: 200, vendorAdmin: 200 },
  {
    name: 'POST restore a product',
    method: 'post',
    path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/products/${f.productId}/reactivate`,
    tenantAdmin: 200,
    vendorAdmin: 200,
  },
  { name: 'DELETE a service (archive)', method: 'delete', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'POST restore a service', method: 'post', path: (f) => `/api/vendors/${f.spaceId}/services/${f.serviceId}/reactivate`, tenantAdmin: 200, vendorAdmin: 200 },
  { name: 'DELETE /api/vendors/:id (archive the space)', method: 'delete', path: (f) => `/api/vendors/${f.spaceId}`, tenantAdmin: 200, vendorAdmin: 200 },
];

const send = (actor: Actor, route: RouteCase, f: Fixture) => {
  const req = request(app)[route.method](route.path(f)).set(headersFor(actor));
  return route.body ? req.send(route.body(f)) : req;
};

// What an event admin's requests could have changed.
const snapshot = async (f: Fixture) => ({
  space: await prisma.vendorSpace.findUniqueOrThrow({ where: { id: f.spaceId }, select: { name: true, description: true, isArchived: true, publicPageEnabled: true, pageSlug: true, updatedAt: true } }),
  services: await prisma.vendorService.findMany({ where: { vendorSpaceId: f.spaceId }, select: { id: true, description: true, isArchived: true, updatedAt: true }, orderBy: { id: 'asc' } }),
  products: await prisma.product.findMany({ where: { vendorService: { vendorSpaceId: f.spaceId } }, select: { id: true, description: true, isArchived: true, updatedAt: true }, orderBy: { id: 'asc' } }),
  links: await prisma.vendorSpaceUser.findMany({ where: { vendorSpaceId: f.spaceId }, select: { userId: true }, orderBy: { userId: 'asc' } }),
  spacesInOrg: await prisma.vendorSpace.count({ where: { tenantId: org.tenantId } }),
});

describe('an event admin is refused every vendor management route', () => {
  it('the standard 403 on each one, and nothing changes', async () => {
    const f = await makeFixture();
    const before = await snapshot(f);
    for (const route of MANAGEMENT_ROUTES) {
      const res = await send(eventAdmin, route, f);
      expect(res.status, `${route.name}: ${JSON.stringify(res.body)}`).toBe(403);
      expect(res.body, route.name).toEqual({ status: 'error', message: STANDARD_403 });
    }
    expect(await snapshot(f)).toEqual(before);
    expect(await prisma.storedFile.count({ where: { uploadedByUserId: eventAdmin.id } })).toBe(0);
    expect(await prisma.adminAuditEntry.count({ where: { actorUserId: eventAdmin.id } })).toBe(0);
  }, 120_000);

  it("is refused before any space is looked up: a space that doesn't exist, or another organisation's, is the same 403", async () => {
    const other = await createVendorOrg(tenantIds);
    const foreign = await createSpace(other.tenantId, other.admin.id);
    const foreignService = await createService(foreign.id, other.admin.id);
    for (const spaceId of [randomUUID(), foreign.id]) {
      for (const path of [`/api/vendors/${spaceId}`, `/api/vendors/${spaceId}/services`, `/api/vendors/${spaceId}/services/${foreignService.id}/products`, `/api/vendors/${spaceId}/page`]) {
        const res = await request(app).get(path).set(headersFor(eventAdmin));
        expect(res.status, path).toBe(403);
        expect(res.body.message).toBe(STANDARD_403);
      }
    }
  }, 60_000);

  it('a locked event admin (assigned to an event) is refused the same', async () => {
    const f = await makeFixture();
    const locked = await createActor('EVENT_ADMIN', org.tenantId);
    const event = await prisma.event.create({ data: { tenantId: org.tenantId, createdByUserId: org.admin.id, name: 'T23 locked', status: 'PUBLISHED', createdBy: org.admin.id, updatedBy: org.admin.id } });
    eventIds.push(event.id);
    await assign(org.tenantId, locked.id, event.id, org.admin.id);
    for (const path of ['/api/vendors', '/api/vendors/mine', `/api/vendors/${f.spaceId}`, `/api/vendors/${f.spaceId}/services`]) {
      expect((await request(app).get(path).set(headersFor(locked))).status, path).toBe(403);
    }
  }, 60_000);

  it('with the vendors feature off, the global 404 still comes first, as for every role', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    try {
      for (const path of ['/api/vendors', '/api/vendors/browse']) {
        expect((await request(app).get(path).set(headersFor(eventAdmin))).status, path).toBe(404);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);
});

describe('tenant admins, vendor admins and super admins are unchanged', () => {
  it('a tenant admin: every management route answers as before', async () => {
    const f = await makeFixture();
    for (const route of MANAGEMENT_ROUTES) {
      const res = await send(org.admin, route, f);
      expect(res.status, `${route.name}: ${JSON.stringify(res.body)}`).toBe(route.tenantAdmin);
    }
  }, 120_000);

  it("a vendor admin, on their own space: every management route answers as before", async () => {
    const f = await makeFixture(vendorAdmin);
    for (const route of MANAGEMENT_ROUTES) {
      const res = await send(vendorAdmin, route, f);
      expect(res.status, `${route.name}: ${JSON.stringify(res.body)}`).toBe(route.vendorAdmin);
    }
  }, 120_000);

  it("a vendor admin, on a space they aren't linked to: still 404 (the vendor admin rule)", async () => {
    const f = await makeFixture();
    for (const path of [`/api/vendors/${f.spaceId}`, `/api/vendors/${f.spaceId}/services`]) {
      expect((await request(app).get(path).set(headersFor(vendorAdmin))).status, path).toBe(404);
    }
    expect((await request(app).put(`/api/vendors/${f.spaceId}`).set(headersFor(vendorAdmin)).send({ description: 'x' })).status).toBe(404);
  }, 60_000);

  it('a super admin reads and edits any space', async () => {
    const f = await makeFixture();
    const superAdmin = await createActor('SUPER_ADMIN', null);
    strayUserIds.push(superAdmin.id);
    expect((await request(app).get('/api/vendors').set(headersFor(superAdmin))).status).toBe(200);
    expect((await request(app).get(`/api/vendors/${f.spaceId}`).set(headersFor(superAdmin))).status).toBe(200);
    expect((await request(app).get(`/api/vendors/${f.spaceId}/services`).set(headersFor(superAdmin))).status).toBe(200);
    expect((await request(app).put(`/api/vendors/${f.spaceId}`).set(headersFor(superAdmin)).send({ description: 'By the super admin' })).status).toBe(200);
  }, 60_000);
});

describe('discovery stays open to an event admin', () => {
  // A findable vendor in another organisation, near a point of its own.
  const P = { latitude: -29.1, longitude: 26.2 };

  it('categories, browse, nearby by coordinates, nearby by event and a discover profile', async () => {
    const t = `t23${randomUUID().slice(0, 6)}`;
    const owner = await createVendorOrg(tenantIds);
    const listed = await createSpace(owner.tenantId, owner.admin.id, { name: `Listed ${t}`, latitude: P.latitude, longitude: P.longitude });
    await createService(listed.id, owner.admin.id);

    const get = (path: string, actor: Actor = eventAdmin) => request(app).get(path).set(headersFor(actor));

    const categories = await get('/api/vendors/categories');
    expect(categories.status).toBe(200);
    expect(categories.body.data.length).toBeGreaterThan(0);

    const browse = await get(`/api/vendors/browse?q=${t}`);
    expect(browse.status, JSON.stringify(browse.body)).toBe(200);
    expect(browse.body.data.map((s: { id: string }) => s.id)).toEqual([listed.id]);

    const nearby = await get(`/api/vendors/nearby?latitude=${P.latitude}&longitude=${P.longitude}&q=${t}`);
    expect(nearby.status, JSON.stringify(nearby.body)).toBe(200);
    expect(nearby.body.data.map((s: { id: string }) => s.id)).toEqual([listed.id]);

    const event = await prisma.event.create({ data: { tenantId: org.tenantId, createdByUserId: org.admin.id, name: `Near ${t}`, status: 'PUBLISHED', createdBy: org.admin.id, updatedBy: org.admin.id } });
    eventIds.push(event.id);
    await prisma.eventDay.create({ data: { eventId: event.id, label: 'Day 1', date: new Date('2027-09-01'), latitude: P.latitude, longitude: P.longitude, createdBy: org.admin.id, updatedBy: org.admin.id } });
    const byEvent = await get(`/api/vendors/nearby?eventId=${event.id}&q=${t}`);
    expect(byEvent.status, JSON.stringify(byEvent.body)).toBe(200);
    expect(byEvent.body.data.map((s: { id: string }) => s.id)).toEqual([listed.id]);

    const profile = await get(`/api/vendors/discover/${listed.id}`);
    expect(profile.status, JSON.stringify(profile.body)).toBe(200);
    expect(profile.body.data.id).toBe(listed.id);
  }, 60_000);

  it("the Event Pass exception: an event admin of an organisation without the marketplace searches near a pass event", async () => {
    const t = `t23${randomUUID().slice(0, 6)}`;
    const owner = await createVendorOrg(tenantIds);
    const listed = await createSpace(owner.tenantId, owner.admin.id, { name: `Pass ${t}`, latitude: P.latitude, longitude: P.longitude });

    const freeTenant = await createTenant(`T23 pass ${t}`);
    tenantIds.push(freeTenant.id);
    await prisma.tenant.update({ where: { id: freeTenant.id }, data: { subscriptionTier: 'FREE' } });
    const freeAdmin = await createActor('TENANT_ADMIN', freeTenant.id);
    const member = await createActor('EVENT_ADMIN', freeTenant.id);
    const event = await prisma.event.create({ data: { tenantId: freeTenant.id, createdByUserId: freeAdmin.id, name: `Pass ${t}`, status: 'PUBLISHED', createdBy: freeAdmin.id, updatedBy: freeAdmin.id } });
    eventIds.push(event.id);
    await prisma.eventDay.create({ data: { eventId: event.id, label: 'Day 1', date: new Date('2027-09-01'), latitude: P.latitude, longitude: P.longitude, createdBy: freeAdmin.id, updatedBy: freeAdmin.id } });

    const get = (path: string) => request(app).get(path).set(headersFor(member));
    expect((await get(`/api/vendors/nearby?eventId=${event.id}&q=${t}`)).status).toBe(403);
    expect((await get(`/api/vendors/browse?q=${t}`)).status).toBe(403);

    await prisma.eventPass.create({ data: { eventId: event.id, tenantId: freeTenant.id, passTier: 'LARGE' } });
    const res = await get(`/api/vendors/nearby?eventId=${event.id}&q=${t}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.map((s: { id: string }) => s.id)).toEqual([listed.id]);
    // Only the event's search: the organisation's own plan still has no marketplace.
    expect((await get(`/api/vendors/browse?q=${t}`)).status).toBe(403);
  }, 60_000);

  it('tenant admins and vendor admins still discover too', async () => {
    for (const actor of [org.admin, vendorAdmin]) {
      expect((await request(app).get('/api/vendors/categories').set(headersFor(actor))).status).toBe(200);
      expect((await request(app).get('/api/vendors/browse').set(headersFor(actor))).status).toBe(200);
    }
  }, 30_000);
});
