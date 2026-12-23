import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

// ─────────────────────────────────────────
//  TICKET 16, ROUND 1: VENDOR SPACES BEHAVE LIKE EVENTS (Levy, 22 Dec)
//
//  - Archiving or restoring a space sends no email and makes no
//    notification; there is no restore request (its routes, email, pending
//    count and admin request pages are gone). An organisation asks support,
//    and a super admin restores the space: held to the plan under the
//    vendor-space lock, one audit entry (VENDOR_SPACE_RESTORED).
//  - The super admin lists every space, archived ones included, by state,
//    and reads each space's services and each service's products (archived
//    ones included); nobody else reaches those routes (the global 404).
//  - Vendor priority placement is gone: no isPriority in any response, no
//    plan ranks a space higher (nearest first; browse by name), and the
//    setting is neither accepted nor returned (its column stays).
//  - The organisation's own list is filtered by state (ACTIVE by default)
//    and each space carries its state and its card's picture.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { clearSentEmails, sentEmails } from '../helpers/sent-emails.js';
import { vendorRepository } from '../../src/modules/vendor/vendor.repository.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, OTHER_PLAN_NAMES, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

const tenantIds: string[] = [];
const extraUserIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void> = async () => undefined;

const LIMIT = 2;
const plan = (values: { vendorMarketplace?: boolean; maxVendorSpaces?: number | null } = {}) =>
  writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: LIMIT, ...values });

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE', 'CELEBRATE']);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  clearSentEmails();
  await plan();
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.customTier.deleteMany({ where: { id: { in: customTierIds } } });
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

const ADMIN_LIMIT_MESSAGE = `This organisation's Elevate plan allows a maximum of ${LIMIT} active vendor space(s). Archive another of its spaces, then restore this one.`;
const CREATE_LIMIT_MESSAGE = `The Elevate plan allows a maximum of ${LIMIT} active vendor space(s). Archive an existing space or upgrade your plan to add another.`;

const expectNoOtherPlan = (message: string) => expect(message.replace(/\bElevate plan\b/, '')).not.toMatch(OTHER_PLAN_NAMES);

// An organisation with `active` active spaces and one archived space.
const orgWith = async (active: number) => {
  const org = await createVendorOrg(tenantIds);
  for (let i = 0; i < active; i++) await createSpace(org.tenantId, org.admin.id);
  const archived = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
  return { org, archived };
};

const as = (actor: Actor) => ({
  get: (path: string) => request(app).get(path).set(headersFor(actor)),
  post: (path: string, body: Record<string, unknown> = {}) => request(app).post(path).set(headersFor(actor)).send(body),
  put: (path: string, body: Record<string, unknown> = {}) => request(app).put(path).set(headersFor(actor)).send(body),
  del: (path: string) => request(app).delete(path).set(headersFor(actor)),
});

const restore = (spaceId: string) => as(superAdmin).post(`/api/admin/vendors/${spaceId}/reactivate`);
const auditFor = (tenantId: string) => prisma.adminAuditEntry.findMany({ where: { tenantId } });

// ─────────────────────────────────────────
//  No request, no email, no notification
// ─────────────────────────────────────────

describe('archiving and restoring: no email, no notification, no request', () => {
  it('archiving a space emails nobody, makes no request and no audit entry', async () => {
    const org = await createVendorOrg(tenantIds);
    const space = await createSpace(org.tenantId, org.admin.id);
    const res = await as(org.admin).del(`/api/vendors/${space.id}`);
    expect(res.status).toBe(200);
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject({ isArchived: true, archivedAt: expect.any(Date) });
    expect(sentEmails()).toEqual([]);
    expect(await prisma.vendorRestoreRequest.count({ where: { vendorSpaceId: space.id } })).toBe(0);
    expect(await auditFor(org.tenantId)).toEqual([]);
  });

  it("the super admin's restore emails nobody, even with an old pending request on the space", async () => {
    const { org, archived } = await orgWith(0);
    await prisma.vendorRestoreRequest.create({ data: { vendorSpaceId: archived.id, tenantId: org.tenantId, requestedById: org.admin.id } });
    expect((await restore(archived.id)).status).toBe(200);
    expect(sentEmails()).toEqual([]);
  });

  it('the request routes are gone for everyone (404): asking, eligibility, cancelling, and the admin request pages and pending count', async () => {
    const { org, archived } = await orgWith(0);
    const vendor = await createVendor(org.tenantId, [archived.id], org.admin.id);
    for (const actor of [org.admin, vendor]) {
      expect((await as(actor).post(`/api/vendors/${archived.id}/restore-request`, { message: 'Back please' })).status).toBe(404);
      expect((await as(actor).get(`/api/vendors/${archived.id}/restore-eligibility`)).status).toBe(404);
      expect((await as(actor).post(`/api/vendors/${archived.id}/cancel-restore-request`)).status).toBe(404);
    }
    const requested = await prisma.vendorRestoreRequest.create({ data: { vendorSpaceId: archived.id, tenantId: org.tenantId, requestedById: org.admin.id } });
    for (const path of ['/api/admin/vendor-restore-requests/pending-count', '/api/admin/vendor-restore-requests', `/api/admin/vendor-restore-requests/${requested.id}`]) {
      expect((await as(superAdmin).get(path)).status, path).toBe(404);
    }
    for (const action of ['approve', 'reject']) {
      expect((await as(superAdmin).post(`/api/admin/vendor-restore-requests/${requested.id}/${action}`, { reason: 'x' })).status).toBe(404);
    }
    expect(await prisma.vendorRestoreRequest.count({ where: { vendorSpaceId: archived.id } })).toBe(1);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
    expect(sentEmails()).toEqual([]);
  });
});

// ─────────────────────────────────────────
//  The super admin's restore
// ─────────────────────────────────────────

describe("the super admin's restore", () => {
  it('restores: archivedAt cleared, isActive left as it was, one audit entry with the space and the count before', async () => {
    const { org, archived } = await orgWith(1);
    await prisma.vendorSpace.update({ where: { id: archived.id }, data: { isActive: false } });

    const res = await restore(archived.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: archived.id, isArchived: false, archivedAt: null, isActive: false, state: 'HIDDEN', canRestore: false });
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).toMatchObject({ isArchived: false, archivedAt: null, isActive: false, updatedBy: superAdmin.id });

    const audit = await auditFor(org.tenantId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'VENDOR_SPACE_RESTORED',
      actorUserId: superAdmin.id,
      details: { vendorSpaceId: archived.id, vendorSpaceName: archived.name, activeCountBefore: 1 },
    });
  });

  it('a space that is not archived: 409 VENDOR_SPACE_NOT_ARCHIVED, nothing audited', async () => {
    const org = await createVendorOrg(tenantIds);
    const active = await createSpace(org.tenantId, org.admin.id);
    const res = await restore(active.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VENDOR_SPACE_NOT_ARCHIVED');
    expect(await auditFor(org.tenantId)).toEqual([]);
  });

  it("refused at the organisation's limit, worded for the organisation; nothing changes, nothing audited", async () => {
    const { org, archived } = await orgWith(LIMIT);
    const detail = await as(superAdmin).get(`/api/admin/vendors/${archived.id}`);
    expect(detail.body.data).toMatchObject({ canRestore: false, restoreRefusal: ADMIN_LIMIT_MESSAGE, activeVendorSpaces: LIMIT, maximumVendorSpaces: LIMIT });

    const res = await restore(archived.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: ADMIN_LIMIT_MESSAGE });
    expectNoOtherPlan(res.body.message);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
    expect(await auditFor(org.tenantId)).toEqual([]);
  });

  it('with payments off: the free-trial wording, naming no plan at all', async () => {
    const { archived } = await orgWith(LIMIT);
    vi.stubEnv('FEATURES_DISABLED', 'payments');
    const res = await restore(archived.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('VENDOR_SPACE_LIMIT_REACHED');
    expect(res.body.message).toContain('during its free trial');
    expect(res.body.message).not.toMatch(OTHER_PLAN_NAMES);
  });

  it('waits for the vendor-space lock, then counts the space created under it', async () => {
    const { org, archived } = await orgWith(LIMIT - 1);

    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Holds the organisation's lock, creating its last space inside it.
    const holder = vendorRepository.withTransaction(async (tx) => {
      await vendorRepository.lockVendorSpaces(tx, org.tenantId);
      await tx.vendorSpace.create({
        data: { tenantId: org.tenantId, name: 'Held', email: 'held@test.invalid', latitude: 0, longitude: 0, createdBy: org.admin.id, updatedBy: org.admin.id },
      });
      locked();
      await released;
    });
    await isLocked;

    let settled = false;
    const restoring = restore(archived.id).then((res) => ((settled = true), res));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(settled).toBe(false);
    release();
    await holder;

    const res = await restoring;
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('VENDOR_SPACE_LIMIT_REACHED');
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
  });

  it('only a super admin: a tenant admin of the space gets the global 404', async () => {
    const { org, archived } = await orgWith(0);
    expect((await as(org.admin).post(`/api/admin/vendors/${archived.id}/reactivate`)).status).toBe(404);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
  });
});

// ─────────────────────────────────────────
//  The super admin's list, services and products
// ─────────────────────────────────────────

describe("the super admin's vendor list", () => {
  let org: VendorOrg;
  let listed: string, hidden: string, archived: string;
  let other: VendorOrg;
  let otherSpace: string;

  beforeAll(async () => {
    installFirebaseMock();
    org = await createVendorOrg(tenantIds);
    listed = (await createSpace(org.tenantId, org.admin.id, {
      imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/first.jpg',
      imagePublicId: 'p/1',
      // The old lists, a different first image: the card is the single field's (Round 4).
      oldImageLists: { imageUrls: ['https://res.cloudinary.com/x/image/upload/v1/old.jpg'], imagePublicIds: ['p/old'] },
    })).id;
    hidden = (await createSpace(org.tenantId, org.admin.id, { isActive: false })).id;
    archived = (await createSpace(org.tenantId, org.admin.id, { isArchived: true })).id;
    await createService(listed, org.admin.id);
    other = await createVendorOrg(tenantIds);
    otherSpace = (await createSpace(other.tenantId, other.admin.id, { isArchived: true })).id;
  });

  const listOf = async (query: string) => {
    const res = await as(superAdmin).get(`/api/admin/vendors?pageSize=100&${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { items: Record<string, unknown>[]; total: number; page: number; pageSize: number };
  };
  const idsOf = (page: { items: Record<string, unknown>[] }) => page.items.map((i) => i['id']).sort();

  it('every space of every organisation, archived ones included (no state: ALL), newest first', async () => {
    const page = await listOf(`tenantId=${org.tenantId}`);
    expect(page).toMatchObject({ page: 1, pageSize: 100, total: 3 });
    expect(page.items.map((i) => i['id'])).toEqual([archived, hidden, listed]);
    const everyone = idsOf(await listOf('state=ARCHIVED'));
    expect(everyone).toEqual(expect.arrayContaining([archived, otherSpace]));
  });

  it("each item: its state, its organisation, its card's picture and its active services; never the address, coordinates, users or public ids", async () => {
    const page = await listOf(`tenantId=${org.tenantId}`);
    const item = page.items.find((i) => i['id'] === listed)!;
    expect(Object.keys(item).sort()).toEqual(
      ['id', 'name', 'email', 'website', 'area', 'isActive', 'isArchived', 'isVerified', 'archivedAt', 'createdAt', 'updatedAt', 'tenant', 'state', 'cardImageUrl', 'serviceCount'].sort()
    );
    expect(item).toMatchObject({ state: 'LISTED', cardImageUrl: 'https://res.cloudinary.com/x/image/upload/v1/first.jpg', serviceCount: 1, tenant: { id: org.tenantId } });
    expect(page.items.find((i) => i['id'] === hidden)).toMatchObject({ state: 'HIDDEN', cardImageUrl: null, serviceCount: 0 });
    expect(page.items.find((i) => i['id'] === archived)).toMatchObject({ state: 'ARCHIVED', isArchived: true });
  });

  it('filters by state, organisation and search; pages', async () => {
    const t = `tenantId=${org.tenantId}`;
    expect(idsOf(await listOf(`${t}&state=ACTIVE`))).toEqual([listed, hidden].sort());
    expect(idsOf(await listOf(`${t}&state=LISTED`))).toEqual([listed]);
    expect(idsOf(await listOf(`${t}&state=HIDDEN`))).toEqual([hidden]);
    expect(idsOf(await listOf(`${t}&state=archived`))).toEqual([archived]);
    expect(idsOf(await listOf(`${t}&state=ALL`))).toEqual([listed, hidden, archived].sort());

    const name = (await prisma.vendorSpace.findUniqueOrThrow({ where: { id: hidden } })).name;
    expect(idsOf(await listOf(`search=${encodeURIComponent(name.toLowerCase())}`))).toEqual([hidden]);

    const first = await as(superAdmin).get(`/api/admin/vendors?${t}&pageSize=2&page=2`);
    expect(first.body.data).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(first.body.data.items.map((i: { id: string }) => i.id)).toEqual([listed]);

    expect((await as(superAdmin).get('/api/admin/vendors?state=GONE')).status).toBe(400);
  });

  it('only a super admin: a tenant admin and a vendor get the global 404', async () => {
    const vendor = await createVendor(org.tenantId, [listed], org.admin.id);
    for (const actor of [org.admin, vendor]) {
      expect((await as(actor).get('/api/admin/vendors')).status).toBe(404);
      expect((await as(actor).get(`/api/admin/vendors/${listed}`)).status).toBe(404);
    }
  });
});

describe("services and products, the super admin's only", () => {
  const setup = async () => {
    const org = await createVendorOrg(tenantIds);
    const space = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
    const service = await createService(space.id, org.admin.id);
    const retired = await prisma.vendorService.create({
      data: { vendorSpaceId: space.id, name: 'Retired', category: 'DECOR', isArchived: true, archivedAt: new Date(), createdBy: org.admin.id, updatedBy: org.admin.id },
    });
    const product = await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Bouquet', price: 450, createdBy: org.admin.id, updatedBy: org.admin.id } });
    const oldProduct = await prisma.product.create({
      data: { vendorServiceId: service.id, name: 'Old bouquet', price: 300, isArchived: true, archivedAt: new Date(), createdBy: org.admin.id, updatedBy: org.admin.id },
    });
    const otherSpace = await createSpace(org.tenantId, org.admin.id);
    const otherService = await createService(otherSpace.id, org.admin.id);
    return { org, space, service, retired, product, oldProduct, otherService };
  };

  it("an archived space's services and their products, archived ones included, each with its state; prices as numbers", async () => {
    const { space, service, retired, product, oldProduct } = await setup();

    const services = await as(superAdmin).get(`/api/admin/vendors/${space.id}/services`);
    expect(services.status, JSON.stringify(services.body)).toBe(200);
    expect(services.body.data.map((s: { id: string }) => s.id).sort()).toEqual([service.id, retired.id].sort());
    expect(services.body.data.find((s: { id: string }) => s.id === service.id)).toMatchObject({ state: 'ACTIVE', productCount: 1 });
    expect(services.body.data.find((s: { id: string }) => s.id === retired.id)).toMatchObject({ state: 'ARCHIVED', productCount: 0 });

    const products = await as(superAdmin).get(`/api/admin/vendors/${space.id}/services/${service.id}/products`);
    expect(products.status).toBe(200);
    expect(products.body.data.map((p: { id: string }) => p.id).sort()).toEqual([product.id, oldProduct.id].sort());
    expect(products.body.data.find((p: { id: string }) => p.id === product.id)).toMatchObject({ state: 'ACTIVE', price: 450 });
    expect(products.body.data.find((p: { id: string }) => p.id === oldProduct.id)).toMatchObject({ state: 'ARCHIVED', price: 300 });

    // One click away in the space's own view too.
    const detail = await as(superAdmin).get(`/api/admin/vendors/${space.id}`);
    expect(detail.body.data).toMatchObject({ state: 'ARCHIVED', canRestore: true, restoreRefusal: null });
    expect(typeof detail.body.data.latitude).toBe('number');
    const inDetail = detail.body.data.vendorServices.find((s: { id: string }) => s.id === service.id);
    expect(inDetail.products.map((p: { price: number }) => p.price).sort()).toEqual([300, 450]);
    expect(detail.body.data).not.toHaveProperty('pendingRestoreRequest');
  });

  it("a service of another space is a 404, as is a space that doesn't exist", async () => {
    const { space, otherService } = await setup();
    expect((await as(superAdmin).get(`/api/admin/vendors/${space.id}/services/${otherService.id}/products`)).status).toBe(404);
    expect((await as(superAdmin).get(`/api/admin/vendors/${randomUUID()}/services`)).status).toBe(404);
    expect((await as(superAdmin).get(`/api/admin/vendors/${randomUUID()}`)).status).toBe(404);
  });

  it('nobody else: the organisation\'s tenant admin and its vendor get the global 404', async () => {
    const { org, space, service } = await setup();
    const vendor = await createVendor(org.tenantId, [space.id], org.admin.id);
    for (const actor of [org.admin, vendor]) {
      expect((await as(actor).get(`/api/admin/vendors/${space.id}/services`)).status).toBe(404);
      expect((await as(actor).get(`/api/admin/vendors/${space.id}/services/${service.id}/products`)).status).toBe(404);
    }
  });
});

// ─────────────────────────────────────────
//  Priority placement is gone
// ─────────────────────────────────────────

describe('vendor priority placement is gone', () => {
  // Far from every other test's spaces, so a search here finds only these.
  const HERE = { latitude: -30.0, longitude: 25.0 };
  const north = (km: number) => HERE.latitude + km / 111.195;

  it('with Elevate\'s old setting switched on in its column, search ranks nearest first and browse by name; no isPriority anywhere', async () => {
    await prisma.subscriptionTierConfig.update({ where: { tier: 'ELEVATE' }, data: { vendorPriorityPlacement: true } });
    // With the marketplace: a space is found only when its own organisation's
    // plan has it (Ticket 16, Round 6).
    await writeTierConfig('CELEBRATE', { vendorMarketplace: true });
    await prisma.subscriptionTierConfig.update({ where: { tier: 'CELEBRATE' }, data: { vendorPriorityPlacement: false } });

    const searcher = await createVendorOrg(tenantIds); // Elevate, with the marketplace
    const celebrate = await createVendorOrg(tenantIds);
    await prisma.tenant.update({ where: { id: celebrate.tenantId }, data: { subscriptionTier: 'CELEBRATE' } });
    const elevate = await createVendorOrg(tenantIds);
    const tag = randomUUID().slice(0, 6);
    // Both in the same whole kilometre: once, priority decided between them.
    const near = await createSpace(celebrate.tenantId, celebrate.admin.id, { name: `Zeta ${tag}`, latitude: north(2.1), longitude: HERE.longitude });
    const far = await createSpace(elevate.tenantId, elevate.admin.id, { name: `Alpha ${tag}`, latitude: north(2.4), longitude: HERE.longitude });

    const nearby = await as(searcher.admin).get(`/api/vendors/nearby?latitude=${HERE.latitude}&longitude=${HERE.longitude}&radius=5`);
    expect(nearby.status, JSON.stringify(nearby.body)).toBe(200);
    const found = nearby.body.data.filter((s: { id: string }) => s.id === near.id || s.id === far.id);
    expect(found.map((s: { id: string }) => s.id)).toEqual([near.id, far.id]);
    expect(found.map((s: { distanceKm: number }) => s.distanceKm)).toEqual([2, 2]);

    const browse = await as(searcher.admin).get('/api/vendors/browse');
    const order = browse.body.data.map((s: { id: string }) => s.id).filter((id: string) => id === near.id || id === far.id);
    expect(order).toEqual([far.id, near.id]); // Alpha before Zeta

    for (const res of [nearby, browse, await as(searcher.admin).get(`/api/vendors/discover/${far.id}`)]) {
      expect(JSON.stringify(res.body)).not.toContain('isPriority');
    }
  });

  it('the setting is neither accepted nor returned: the tier screen, custom tiers and /me', async () => {
    await prisma.subscriptionTierConfig.update({ where: { tier: 'ELEVATE' }, data: { vendorPriorityPlacement: false } });
    const put = await as(superAdmin).put('/api/subscription-tiers/ELEVATE', { vendorPriorityPlacement: true });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data).not.toHaveProperty('vendorPriorityPlacement');
    expect((await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'ELEVATE' } })).vendorPriorityPlacement).toBe(false);
    const tiers = await as(superAdmin).get('/api/subscription-tiers');
    expect(JSON.stringify(tiers.body)).not.toContain('vendorPriorityPlacement');

    const created = await as(superAdmin).post('/api/admin/custom-tiers', { name: `No priority ${randomUUID().slice(0, 8)}`, vendorPriorityPlacement: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    customTierIds.push(created.body.data.id);
    expect(created.body.data).not.toHaveProperty('vendorPriorityPlacement');
    expect((await prisma.customTier.findUniqueOrThrow({ where: { id: created.body.data.id } })).vendorPriorityPlacement).toBe(false);

    const org = await createVendorOrg(tenantIds);
    const me = await as(org.admin).get('/api/tenants/me');
    expect(me.status).toBe(200);
    expect(me.body.data.planSettings).not.toHaveProperty('vendorPriorityPlacement');
    expect(me.body.data.planSettings).toHaveProperty('vendorMarketplace');
  });
});

// ─────────────────────────────────────────
//  The organisation's own list
// ─────────────────────────────────────────

describe("the organisation's vendor space list by state", () => {
  it('ACTIVE by default (as before); LISTED, HIDDEN, ARCHIVED, ALL; includeArchived=true is ALL; each with its state and picture', async () => {
    const org = await createVendorOrg(tenantIds);
    const listed = await createSpace(org.tenantId, org.admin.id, {
      imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/own.jpg',
      imagePublicId: 'p/own',
      oldImageLists: { imageUrls: ['https://res.cloudinary.com/x/image/upload/v1/old.jpg'], imagePublicIds: ['p/old'] },
    });
    const hidden = await createSpace(org.tenantId, org.admin.id, { isActive: false });
    const archived = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
    const list = async (query: string) => {
      const res = await as(org.admin).get(`/api/vendors${query}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data as { id: string; state: string; cardImageUrl: string | null }[];
    };
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

    expect(ids(await list(''))).toEqual([listed.id, hidden.id].sort());
    expect(ids(await list('?state=ACTIVE'))).toEqual([listed.id, hidden.id].sort());
    expect(ids(await list('?state=LISTED'))).toEqual([listed.id]);
    expect(ids(await list('?state=hidden'))).toEqual([hidden.id]);
    expect(ids(await list('?state=ARCHIVED'))).toEqual([archived.id]);
    expect(ids(await list('?state=ALL'))).toEqual([listed.id, hidden.id, archived.id].sort());
    expect(ids(await list('?includeArchived=true'))).toEqual([listed.id, hidden.id, archived.id].sort());

    const all = await list('?state=ALL');
    expect(all.find((s) => s.id === listed.id)).toMatchObject({ state: 'LISTED', cardImageUrl: 'https://res.cloudinary.com/x/image/upload/v1/own.jpg' });
    expect(all.find((s) => s.id === hidden.id)).toMatchObject({ state: 'HIDDEN', cardImageUrl: null });
    expect(all.find((s) => s.id === archived.id)).toMatchObject({ state: 'ARCHIVED' });

    expect((await as(org.admin).get('/api/vendors?state=GONE')).status).toBe(400);
  });

  it("a vendor admin's list: only their linked spaces, by state", async () => {
    const org = await createVendorOrg(tenantIds);
    const mine = await createSpace(org.tenantId, org.admin.id);
    const mineArchived = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
    const notMine = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
    const vendor = await createVendor(org.tenantId, [mine.id, mineArchived.id], org.admin.id);
    const ids = async (query: string) => ((await as(vendor).get(`/api/vendors${query}`)).body.data as { id: string }[]).map((s) => s.id).sort();
    expect(await ids('')).toEqual([mine.id]);
    expect(await ids('?state=ARCHIVED')).toEqual([mineArchived.id]);
    expect(await ids('?state=ALL')).toEqual([mine.id, mineArchived.id].sort());
    expect(await ids('?state=ALL')).not.toContain(notMine.id);
  });
});

// ─────────────────────────────────────────
//  Creating still held to the plan (unchanged)
// ─────────────────────────────────────────

describe('creating a space is still held to the plan', () => {
  it('at the limit: 403 VENDOR_SPACE_LIMIT_REACHED, the shared wording', async () => {
    const { org } = await orgWith(LIMIT);
    const res = await as(org.admin).post('/api/vendors', { name: 'One more', email: 'more@test.invalid', latitude: -33.9, longitude: 18.4 });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: CREATE_LIMIT_MESSAGE });
    expectNoOtherPlan(res.body.message);
  });
});
