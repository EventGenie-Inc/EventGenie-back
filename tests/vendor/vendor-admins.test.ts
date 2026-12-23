import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { mockResendSend } from '../setup.js';
import { readFileSync } from 'fs';
import { termsAcceptedUnless } from '../helpers/db.js';
import { deriveVendorArea } from '../../src/modules/vendor/vendor-area.util.js';
import { createActor, createEventWithDay, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, deleteCustomTierFixtures, onCustomTier } from '../custom-tiers/custom-tier-fixtures.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { countSeats } from '../../src/modules/subscription-tier-config/seat-tier-enforcement.util.js';
import { assertMemoryHubAccessible } from '../../src/modules/memory-hub/memory-hub-tier-enforcement.util.js';
import { assertGuestExportEnabled } from '../../src/modules/subscription-tier-config/guest-export-tier-enforcement.util.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, OTHER_PLAN_NAMES } from './helpers.js';

// ─────────────────────────────────────────
//  Vendor admins (2026-12-14)
//
//  A vendor admin is a User with role EVENT_VENDOR, linked to the spaces
//  they manage through VendorSpaceUser. A tenant admin invites one through
//  the team invitation with vendorSpaceIds (a seat while pending, as any
//  invitation); accepting links the spaces in the accepting transaction.
//  Assigning and removing a link changes no seat. A vendor admin reads and
//  edits only the spaces they are linked to, in their own organisation.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const strayUserIds: string[] = [];

const firebaseEmails: Record<string, string> = {};
const firebaseAccount = (email: string) => {
  const uid = `vendor-admin-${randomUUID()}`;
  firebaseEmails[uid] = email;
  installFirebaseMock(firebaseEmails);
  return `uid:${uid}`;
};
const lastEmailedToken = (): string => {
  const sent = mockResendSend.mock.calls.at(-1)?.[0] as { text: string };
  const match = /\/join\?token=([0-9a-f]{64})/.exec(sent.text);
  if (!match?.[1]) throw new Error('no invitation link in the last email');
  return match[1];
};
const freshEmail = () => `vendor-admin-${randomUUID().slice(0, 8)}@test.invalid`;

const invite = (actor: Actor, body: Record<string, unknown>) => {
  installFirebaseMock(firebaseEmails);
  return request(app).post('/api/users/invites').set(headersFor(actor)).send(body);
};
const inviteVendorAdmin = (actor: Actor, vendorSpaceIds: unknown, email = freshEmail()) =>
  invite(actor, { email, role: 'EVENT_VENDOR', vendorSpaceIds });
const accept = (firebaseToken: string, token: string) =>
  request(app).post('/api/team-invites/accept').set({ Authorization: `Bearer ${firebaseToken}` }).send({ token, username: 'Vendor Admin' });
const get = (actor: Actor, path: string) => request(app).get(path).set(headersFor(actor));

// An organisation with its creator recorded (never a seat), on its own
// custom tier when a seat limit or plan values are given.
const org = async (tier?: Parameters<typeof createCustomTier>[0]) => {
  const o = await createVendorOrg(tenantIds);
  await prisma.tenant.update({ where: { id: o.tenantId }, data: { creatorUserId: o.admin.id } });
  if (tier) {
    const t = await createCustomTier(tier);
    customTierIds.push(t.id);
    await onCustomTier(o.tenantId, t.id);
  }
  return o;
};

// The organisations are on ELEVATE (createTenant), with the marketplace on
// and no space limit for these tests; put back afterwards.
let restoreTiers: (() => Promise<void>) | null = null;
beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
});

beforeEach(() => installFirebaseMock(firebaseEmails));
afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  if (restoreTiers) await restoreTiers();
  await prisma.vendorSpaceUser.deleteMany({ where: { userId: { in: strayUserIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteVendorOrgs(tenantIds, strayUserIds);
}, 180_000);

describe('inviting a vendor admin', () => {
  it('with spaces: a pending invitation naming them, counted as a seat, emailed as a vendor admin', async () => {
    const { tenantId, admin } = await org();
    const a = await createSpace(tenantId, admin.id);
    const b = await createSpace(tenantId, admin.id);
    expect(await countSeats(tenantId)).toBe(0);

    const res = await inviteVendorAdmin(admin, [a.id, b.id, a.id]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.invite).toMatchObject({ role: 'EVENT_VENDOR', status: 'PENDING', assignments: [] });
    expect(res.body.data.invite.vendorSpaces).toEqual([
      { vendorSpaceId: a.id, name: a.name },
      { vendorSpaceId: b.id, name: b.name },
    ]);
    const row = await prisma.teamInvite.findUniqueOrThrow({ where: { id: res.body.data.invite.id } });
    expect(row.vendorSpaceIds).toEqual([a.id, b.id]);
    expect(await countSeats(tenantId)).toBe(1);

    const sent = mockResendSend.mock.calls.at(-1)?.[0] as { text: string };
    expect(sent.text).toContain('as a vendor admin');

    // The team list shows it with its spaces.
    const list = await get(admin, '/api/users/invites');
    expect(list.body.data.find((i: { id: string }) => i.id === row.id).vendorSpaces).toHaveLength(2);
  }, 60_000);

  it('refused with no space (422), not a list (400), another organisation\'s, an archived or an unknown space (404): nothing written', async () => {
    const { tenantId, admin } = await org();
    const other = await org();
    const theirs = await createSpace(other.tenantId, other.admin.id);
    const archived = await createSpace(tenantId, admin.id, { isArchived: true });
    const ours = await createSpace(tenantId, admin.id);

    for (const ids of [undefined, []]) {
      const res = await inviteVendorAdmin(admin, ids);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('TEAM_INVITE_VENDOR_SPACES_REQUIRED');
    }
    expect((await inviteVendorAdmin(admin, 'not-a-list')).status).toBe(400);
    for (const ids of [[theirs.id], [ours.id, theirs.id], [archived.id], [randomUUID()]]) {
      const res = await inviteVendorAdmin(admin, ids);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Vendor space not found');
    }
    // Spaces on another role, events on this one.
    expect((await invite(admin, { email: freshEmail(), role: 'EVENT_ADMIN', vendorSpaceIds: [ours.id] })).status).toBe(422);
    const event = await createEventWithDay(tenantId, admin.id);
    expect((await invite(admin, { email: freshEmail(), role: 'EVENT_VENDOR', vendorSpaceIds: [ours.id], eventIds: [event.event.id] })).status).toBe(422);

    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);
  }, 60_000);

  it('refused at the seat limit (403 SEAT_LIMIT_REACHED), nothing written', async () => {
    const { tenantId, admin } = await org({ maxSeats: 1 });
    const space = await createSpace(tenantId, admin.id);
    await createActor('EVENT_ADMIN', tenantId); // the one seat
    const res = await inviteVendorAdmin(admin, [space.id]);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.code).toBe('SEAT_LIMIT_REACHED');
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);
  }, 60_000);

  it('tenant admins only: an event admin, a vendor admin and a super admin are refused (403)', async () => {
    const { tenantId, admin } = await org();
    const space = await createSpace(tenantId, admin.id);
    const eventAdmin = await createActor('EVENT_ADMIN', tenantId);
    const vendor = await createVendor(tenantId, [space.id], admin.id);
    const superAdmin = await createActor('SUPER_ADMIN', null);
    strayUserIds.push(superAdmin.id);
    for (const actor of [eventAdmin, vendor, superAdmin]) {
      expect((await inviteVendorAdmin(actor, [space.id])).status).toBe(403);
    }
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);
  }, 60_000);

  it('refused with vendors off (422 VENDOR_ROLE_UNAVAILABLE) and on a plan without the marketplace (403, the shared wording)', async () => {
    const { tenantId, admin } = await org();
    const space = await createSpace(tenantId, admin.id);
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    const off = await inviteVendorAdmin(admin, [space.id]);
    expect(off.status).toBe(422);
    expect(off.body.code).toBe('VENDOR_ROLE_UNAVAILABLE');
    vi.unstubAllEnvs();

    const restoreTiers = await saveTierConfigs(['ELEVATE']);
    try {
      await writeTierConfig('ELEVATE', { vendorMarketplace: false });
      const noMarket = await inviteVendorAdmin(admin, [space.id]);
      expect(noMarket.status).toBe(403);
      expect(noMarket.body.code).toBe('VENDOR_MARKETPLACE_UNAVAILABLE');
      expect(noMarket.body.message).toBe("The Elevate plan doesn't include the vendor marketplace. Upgrade your plan to invite a vendor admin.");
      expect(noMarket.body.message).not.toMatch(OTHER_PLAN_NAMES);
    } finally {
      await restoreTiers();
    }
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);
  }, 60_000);

  it('resending is held to the same checks: vendors off refused, then sent', async () => {
    const { tenantId, admin } = await org();
    const space = await createSpace(tenantId, admin.id);
    const created = await inviteVendorAdmin(admin, [space.id]);
    const id = created.body.data.invite.id as string;
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    const off = await request(app).post(`/api/users/invites/${id}/resend`).set(headersFor(admin));
    expect(off.status).toBe(422);
    expect(off.body.code).toBe('VENDOR_ROLE_UNAVAILABLE');
    vi.unstubAllEnvs();
    const sent = await request(app).post(`/api/users/invites/${id}/resend`).set(headersFor(admin));
    expect(sent.status).toBe(200);
    expect(sent.body.data.invite.vendorSpaces).toEqual([{ vendorSpaceId: space.id, name: space.name }]);
  }, 60_000);
});

describe('accepting a vendor-admin invitation', () => {
  it('creates the vendor admin in the organisation, linked to every space; still one seat; they see exactly those spaces', async () => {
    const { tenantId, admin } = await org();
    const a = await createSpace(tenantId, admin.id);
    const b = await createSpace(tenantId, admin.id);
    const notInvited = await createSpace(tenantId, admin.id);
    const email = freshEmail();
    expect((await inviteVendorAdmin(admin, [a.id, b.id], email)).status).toBe(201);
    const token = lastEmailedToken();
    expect(await countSeats(tenantId)).toBe(1);

    const res = await accept(firebaseAccount(email), token);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.user).toMatchObject({ role: 'EVENT_VENDOR', tenantId });
    const userId = res.body.data.user.id as string;
    const links = await prisma.vendorSpaceUser.findMany({ where: { userId }, orderBy: { vendorSpaceId: 'asc' } });
    expect(links.map((l) => l.vendorSpaceId).sort()).toEqual([a.id, b.id].sort());
    expect(links.every((l) => l.createdBy === admin.id)).toBe(true);
    expect(await countSeats(tenantId)).toBe(1);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await prisma.user.update({ where: { id: userId }, data: termsAcceptedUnless(false) });
    const vendor: Actor = { id: userId, firebaseUid: user.firebaseUid, email, role: 'EVENT_VENDOR', tenantId, username: user.username };
    const mine = await get(vendor, '/api/vendors/mine');
    expect(mine.body.data.map((s: { id: string }) => s.id).sort()).toEqual([a.id, b.id].sort());
    expect((await get(vendor, `/api/vendors/${notInvited.id}`)).status).toBe(404);
  }, 60_000);

  it('with vendors off the account is not made (422), and the invitation stays open', async () => {
    const { tenantId, admin } = await org();
    const space = await createSpace(tenantId, admin.id);
    const email = freshEmail();
    expect((await inviteVendorAdmin(admin, [space.id], email)).status).toBe(201);
    const token = lastEmailedToken();
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    const res = await accept(firebaseAccount(email), token);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VENDOR_ROLE_UNAVAILABLE');
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    expect(await prisma.teamInvite.count({ where: { tenantId, acceptedAt: null } })).toBe(1);
  }, 60_000);
});

describe('assigning, removing and listing', () => {
  it('assigning an existing vendor admin to another space adds no seat; another organisation\'s is a 404; twice is a 409', async () => {
    const { tenantId, admin } = await org();
    const a = await createSpace(tenantId, admin.id);
    const b = await createSpace(tenantId, admin.id);
    const vendor = await createVendor(tenantId, [a.id], admin.id);
    const before = await countSeats(tenantId);

    const res = await request(app).post(`/api/vendors/${b.id}/users`).set(headersFor(admin)).send({ userId: vendor.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.user).toEqual(expect.objectContaining({ id: vendor.id, role: 'EVENT_VENDOR' }));
    expect(res.body.data.user).not.toHaveProperty('firebaseUid');
    expect(await countSeats(tenantId)).toBe(before);
    expect(await prisma.vendorSpaceUser.count({ where: { userId: vendor.id } })).toBe(2);

    expect((await request(app).post(`/api/vendors/${b.id}/users`).set(headersFor(admin)).send({ userId: vendor.id })).status).toBe(409);

    const other = await org();
    const theirVendor = await createVendor(other.tenantId, [], other.admin.id);
    expect((await request(app).post(`/api/vendors/${b.id}/users`).set(headersFor(admin)).send({ userId: theirVendor.id })).status).toBe(404);
  }, 60_000);

  it('removing keeps the account and the seat; the last space may go, and then they see no spaces', async () => {
    const { tenantId, admin } = await org();
    const a = await createSpace(tenantId, admin.id);
    const b = await createSpace(tenantId, admin.id);
    const vendor = await createVendor(tenantId, [a.id, b.id], admin.id);
    const seats = await countSeats(tenantId);

    expect((await request(app).delete(`/api/vendors/${a.id}/users/${vendor.id}`).set(headersFor(admin))).status).toBe(200);
    expect(await countSeats(tenantId)).toBe(seats);
    expect((await request(app).delete(`/api/vendors/${b.id}/users/${vendor.id}`).set(headersFor(admin))).status).toBe(200);
    expect(await countSeats(tenantId)).toBe(seats);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: vendor.id } })).toMatchObject({ isActive: true, isArchived: false, role: 'EVENT_VENDOR' });

    expect((await get(vendor, '/api/vendors/mine')).body.data).toEqual([]);
    expect((await get(vendor, '/api/vendors')).body.data).toEqual([]);
    expect((await get(vendor, `/api/vendors/${a.id}`)).status).toBe(404);
  }, 60_000);

  it("a space's vendor admins, with the open invitations naming it (tenant admins only)", async () => {
    const { tenantId, admin } = await org();
    const a = await createSpace(tenantId, admin.id);
    const b = await createSpace(tenantId, admin.id);
    const vendor = await createVendor(tenantId, [a.id], admin.id);
    const suspended = await createVendor(tenantId, [a.id], admin.id);
    await prisma.user.update({ where: { id: suspended.id }, data: { isActive: false, isArchived: true } });
    await createVendor(tenantId, [b.id], admin.id);
    const email = freshEmail();
    await inviteVendorAdmin(admin, [a.id], email);
    await inviteVendorAdmin(admin, [b.id]);
    const revoked = await inviteVendorAdmin(admin, [a.id]);
    await request(app).post(`/api/users/invites/${revoked.body.data.invite.id}/revoke`).set(headersFor(admin));

    const res = await get(admin, `/api/vendors/${a.id}/users`);
    expect(res.status).toBe(200);
    expect(res.body.data.members).toEqual([
      expect.objectContaining({ id: vendor.id, email: vendor.email, status: 'ACTIVE' }),
      expect.objectContaining({ id: suspended.id, status: 'SUSPENDED' }),
    ]);
    expect(res.body.data.members[0]).not.toHaveProperty('firebaseUid');
    expect(res.body.data.invitations).toEqual([expect.objectContaining({ email, status: 'PENDING', role: 'EVENT_VENDOR' })]);

    expect((await get(vendor, `/api/vendors/${a.id}/users`)).status).toBe(403);
    const other = await org();
    expect((await get(other.admin, `/api/vendors/${a.id}/users`)).status).toBe(404);
  }, 60_000);
});

describe('a vendor admin reaches only their linked spaces, in their own organisation', () => {
  it("can't read or edit an unassigned space of their organisation, nor its services and products, by any route", async () => {
    const { tenantId, admin } = await org();
    const mine = await createSpace(tenantId, admin.id);
    const theirs = await createSpace(tenantId, admin.id);
    const myService = await createService(mine.id, admin.id);
    const theirService = await createService(theirs.id, admin.id);
    const theirProduct = await prisma.product.create({
      data: { vendorServiceId: theirService.id, name: 'Cake', createdBy: admin.id, updatedBy: admin.id },
    });
    const vendor = await createVendor(tenantId, [mine.id], admin.id);
    const h = headersFor(vendor);

    // Their own space works.
    expect((await get(vendor, `/api/vendors/${mine.id}`)).status).toBe(200);
    expect((await get(vendor, `/api/vendors/${mine.id}/services`)).status).toBe(200);

    // Lists show only theirs.
    expect((await get(vendor, '/api/vendors')).body.data.map((s: { id: string }) => s.id)).toEqual([mine.id]);
    expect((await get(vendor, '/api/vendors?includeArchived=true')).body.data.map((s: { id: string }) => s.id)).toEqual([mine.id]);

    // Reads of the unassigned space.
    for (const path of [
      `/api/vendors/${theirs.id}`,
      `/api/vendors/${theirs.id}/services`,
      `/api/vendors/${theirs.id}/services/${theirService.id}`,
      `/api/vendors/${theirs.id}/services/${theirService.id}/products`,
      `/api/vendors/${theirs.id}/services/${theirService.id}/products/${theirProduct.id}`,
      // Through their own space's URL.
      `/api/vendors/${mine.id}/services/${theirService.id}`,
      `/api/vendors/${mine.id}/services/${theirService.id}/products`,
      `/api/vendors/${mine.id}/services/${myService.id}/products/${theirProduct.id}`,
    ]) {
      expect((await get(vendor, path)).status, path).toBe(404);
    }

    // Writes.
    const writes: Array<[string, string, Record<string, unknown>?]> = [
      ['put', `/api/vendors/${theirs.id}`, { name: 'Taken' }],
      ['delete', `/api/vendors/${theirs.id}`],
      ['post', `/api/vendors/${theirs.id}/services`, { name: 'New', category: 'CATERING' }],
      ['put', `/api/vendors/${mine.id}/services/${theirService.id}`, { name: 'Taken' }],
      ['delete', `/api/vendors/${mine.id}/services/${theirService.id}`],
      ['post', `/api/vendors/${mine.id}/services/${theirService.id}/products`, { name: 'Taken' }],
      ['put', `/api/vendors/${mine.id}/services/${myService.id}/products/${theirProduct.id}`, { name: 'Taken' }],
      ['delete', `/api/vendors/${mine.id}/services/${myService.id}/products/${theirProduct.id}`],
    ];
    for (const [method, path, body] of writes) {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method]!(path).set(h).send(body ?? {});
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: theirs.id } })).toMatchObject({ name: theirs.name, isArchived: false });
    expect(await prisma.vendorService.findUniqueOrThrow({ where: { id: theirService.id } })).toMatchObject({ name: theirService.name, isArchived: false });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: theirProduct.id } })).toMatchObject({ name: 'Cake', isArchived: false });
    expect(await prisma.vendorService.count({ where: { vendorSpaceId: theirs.id } })).toBe(1);
  }, 60_000);

  it("a link to another organisation's space (written straight to the table) reaches nothing", async () => {
    const { tenantId, admin } = await org();
    const other = await org();
    const foreign = await createSpace(other.tenantId, other.admin.id);
    const vendor = await createVendor(tenantId, [foreign.id], admin.id);
    expect((await get(vendor, `/api/vendors/${foreign.id}`)).status).toBe(404);
    expect((await get(vendor, `/api/vendors/${foreign.id}/services`)).status).toBe(404);
    expect((await request(app).put(`/api/vendors/${foreign.id}`).set(headersFor(vendor)).send({ name: 'Taken' })).status).toBe(404);
    expect((await get(vendor, '/api/vendors/mine')).body.data).toEqual([]);
    expect((await get(vendor, '/api/vendors?state=ALL')).body.data).toEqual([]);
  }, 60_000);
});

describe('Memory Hub and guest export refusals name no plan (wording chore)', () => {
  it('the shared wording: the organisation\'s own plan, "Upgrade your plan", no plan to buy', async () => {
    const restoreTiers = await saveTierConfigs(['ELEVATE']);
    try {
      await writeTierConfig('ELEVATE', { memoryHubEnabled: false, guestExportEnabled: false });
      const { tenantId, admin } = await org();
      const { event } = await createEventWithDay(tenantId, admin.id);
      const row = await prisma.event.findUniqueOrThrow({ where: { id: event.id }, include: { eventPass: true, eventDays: true } });

      const hub = await assertMemoryHubAccessible(row).catch((err: Error) => err);
      expect(hub).toBeInstanceOf(Error);
      expect((hub as Error).message).toBe("The Elevate plan doesn't include Memory Hub. Upgrade your plan to use it.");
      expect((hub as Error).message).not.toMatch(OTHER_PLAN_NAMES);

      const exported = await assertGuestExportEnabled(row).catch((err: Error) => err);
      expect(exported).toBeInstanceOf(Error);
      expect((exported as Error).message).toBe("The Elevate plan doesn't include guest list export. Upgrade your plan to use it.");
      expect((exported as Error).message).not.toMatch(OTHER_PLAN_NAMES);
    } finally {
      await restoreTiers();
    }
  }, 60_000);
});

describe('marketplace search returns the public listing only (vendor admins may use it)', () => {
  const CONTACT_KEYS = ['email', 'phoneNumber', 'website'];
  const SPACE_KEYS = ['id', 'name', 'description', 'area', 'latitude', 'longitude', 'isVerified', 'imageUrl', 'vendorServices']; // no isPriority (Ticket 16)

  // A listed organisation's space made through the API (so its area is
  // derived as a tenant admin's create derives it), with contact details, a
  // service, an active and an archived product; and a vendor admin of
  // another organisation who searches.
  const listing = async () => {
    const searcher = await org();
    const searcherSpace = await createSpace(searcher.tenantId, searcher.admin.id);
    const searchingVendor = await createVendor(searcher.tenantId, [searcherSpace.id], searcher.admin.id);

    const listed = await org();
    const email = `listing-${randomUUID()}@test.invalid`;
    const created = await request(app).post('/api/vendors').set(headersFor(listed.admin)).send({
      name: `Listed ${randomUUID().slice(0, 8)}`,
      description: 'Cakes for every occasion',
      email,
      phoneNumber: '+27 21 555 0199',
      website: 'https://private.example.test',
      address: '12 Main Rd, Claremont, Cape Town, 7708, South Africa',
      latitude: -33.981234,
      longitude: 18.465678,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const space = await prisma.vendorSpace.update({
      where: { id: created.body.data.id },
      data: {
        imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/test/listing.jpg',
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
      data: { vendorServiceId: service.id, name: 'Wedding cake', price: 1500, imagePublicId: 'test/t/product-public-id', imagePublicIds: ['test/t/old-product-list'], createdBy: listed.admin.id, updatedBy: listed.admin.id },
    });
    await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Old cake', isArchived: true, createdBy: listed.admin.id, updatedBy: listed.admin.id } });
    return { searchingVendor, listed, space, owner, product, email };
  };

  const search = async (vendor: Actor, spaceId: string) => {
    const browse = await get(vendor, '/api/vendors/browse');
    const nearby = await get(vendor, '/api/vendors/nearby?latitude=-33.98&longitude=18.46&radius=5');
    return [browse, nearby].map((res) => {
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const found = res.body.data.find((s: { id: string }) => s.id === spaceId);
      expect(found).toBeTruthy();
      return { found, nearby: res === nearby };
    });
  };

  it('the area (suburb and city), coordinates to 2 places, services and products; no street address, exact coordinates, contact details, users or internal ids', async () => {
    const { searchingVendor, listed, space, owner, product, email } = await listing();
    expect(space.area).toBe('Claremont, Cape Town');

    for (const { found, nearby } of await search(searchingVendor, space.id)) {
      expect(Object.keys(found).sort()).toEqual((nearby ? [...SPACE_KEYS, 'distanceKm', 'ringKm'] : SPACE_KEYS).sort());
      expect(found).toMatchObject({ area: 'Claremont, Cape Town', latitude: -33.98, longitude: 18.47 });
      // About 0.54 km exactly; sent as whole kilometres.
      if (nearby) expect(found.distanceKm).toBe(1);
      if (nearby) expect(found.ringKm).toBe(10);
      expect(found.vendorServices).toHaveLength(1);
      expect(Object.keys(found.vendorServices[0]).sort()).toEqual(
        ['id', 'name', 'category', 'description', 'operatingDays', 'operatingHours', 'imageUrl', 'products'].sort()
      );
      expect(found.vendorServices[0].products).toEqual([
        { id: product.id, name: 'Wedding cake', description: null, price: 1500, currency: 'ZAR', isAvailable: true, imageUrl: null },
      ]);

      const text = JSON.stringify(found);
      for (const secret of [
        'Main Rd', '7708', '981234', '465678', email, '555 0199', 'private.example.test', 'public-id', 'old-list', 'imageUrls', 'imagePublicId',
        listed.tenantId, listed.admin.id, listed.admin.email, owner.id, owner.email, owner.firebaseUid,
        'firebaseUid', 'vendorSpaceUsers', 'createdBy', 'tenant', 'show',
      ]) {
        expect(text, secret).not.toContain(secret);
      }
    }
  }, 60_000);

  it('each contact field only when its switch is on (the vendor admin switches them)', async () => {
    const { searchingVendor, space, owner, email } = await listing();
    const expected: Record<string, string> = { email, phoneNumber: '+27 21 555 0199', website: 'https://private.example.test' };
    const switches = [['showEmail', 'email'], ['showPhone', 'phoneNumber'], ['showWebsite', 'website']] as const;

    for (const [flag, field] of switches) {
      const on = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner))
        .send({ showEmail: false, showPhone: false, showWebsite: false, [flag]: true });
      expect(on.status, JSON.stringify(on.body)).toBe(200);
      for (const { found } of await search(searchingVendor, space.id)) {
        expect(CONTACT_KEYS.filter((k) => k in found), flag).toEqual([field]);
        expect(found[field]).toBe(expected[field]);
      }
    }
    // All off again: none.
    await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ showWebsite: false });
    for (const { found } of await search(searchingVendor, space.id)) {
      expect(CONTACT_KEYS.filter((k) => k in found)).toEqual([]);
    }
    // A switch must be true or false.
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ showEmail: 'yes' })).status).toBe(422);
  }, 60_000);

  it('the exact address and coordinates stay with the organisation and its vendor admins; the area is editable', async () => {
    const { searchingVendor, listed, space, owner } = await listing();
    for (const actor of [listed.admin, owner]) {
      const own = await get(actor, `/api/vendors/${space.id}`);
      expect(own.status).toBe(200);
      expect(own.body.data).toMatchObject({
        address: '12 Main Rd, Claremont, Cape Town, 7708, South Africa',
        latitude: -33.981234,
        longitude: 18.465678,
        area: 'Claremont, Cape Town',
        showEmail: false,
      });
    }
    expect((await get(searchingVendor, `/api/vendors/${space.id}`)).status).toBe(404);

    // The vendor admin edits it; search shows theirs.
    const edited = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ area: '  Sea Point,\nCape Town ' });
    expect(edited.status).toBe(200);
    expect(edited.body.data.area).toBe('Sea Point, Cape Town');
    for (const { found } of await search(searchingVendor, space.id)) expect(found.area).toBe('Sea Point, Cape Town');
    // Blank: derived from the address again; not text or too long: 422.
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ area: '' })).body.data.area).toBe('Claremont, Cape Town');
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ area: 42 })).status).toBe(422);
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(owner)).send({ area: 'x'.repeat(121) })).status).toBe(422);
  }, 60_000);

  it('the area is derived from the address: the rule, and the migration backfill', async () => {
    expect(deriveVendorArea('12 Main Rd, Claremont, Cape Town, 7708, South Africa')).toBe('Claremont, Cape Town');
    expect(deriveVendorArea('1 Long Street, Cape Town')).toBe('Cape Town');
    expect(deriveVendorArea('1 Long Street')).toBeNull();
    expect(deriveVendorArea('1 Long Street, 8001, ZA')).toBeNull();
    expect(deriveVendorArea(null)).toBeNull();

    // The migration's backfill statement, run again on rows of this test.
    const { tenantId, admin } = await org();
    const full = await createSpace(tenantId, admin.id);
    const street = await createSpace(tenantId, admin.id);
    const kept = await createSpace(tenantId, admin.id);
    await prisma.vendorSpace.update({ where: { id: full.id }, data: { address: '12 Main Rd, Claremont, Cape Town, 7708, South Africa', area: null } });
    await prisma.vendorSpace.update({ where: { id: street.id }, data: { address: '1 Long Street', area: null } });
    await prisma.vendorSpace.update({ where: { id: kept.id }, data: { address: '5 Beach Rd, Muizenberg, Cape Town', area: 'Typed by the vendor' } });
    const sql = readFileSync('prisma/migrations/20261214230000_vendor_space_public_listing/migration.sql', 'utf8');
    const backfill = sql.slice(sql.indexOf('UPDATE "VendorSpace"'));
    await prisma.$executeRawUnsafe(backfill.trim().replace(/;\s*$/, ''));
    const after = await prisma.vendorSpace.findMany({ where: { id: { in: [full.id, street.id, kept.id] } }, select: { id: true, area: true } });
    const areaOf = (id: string) => after.find((r) => r.id === id)?.area;
    expect(areaOf(full.id)).toBe('Claremont, Cape Town');
    expect(areaOf(street.id)).toBeNull();
    expect(areaOf(kept.id)).toBe('Typed by the vendor');
  }, 60_000);

  it('distanceKm is sent in whole kilometres; the exact distance still filters and sorts (Levy, 14 Dec)', async () => {
    const { tenantId, admin } = await org();
    const searcher = (await org()).admin;
    // A spot of its own, so no other test's spaces are near.
    const lat0 = -29 - Math.random() * 0.5;
    const lng0 = 25 + Math.random() * 0.5;
    const degPerKmLat = 1 / 111.195;
    const degPerKmLng = 1 / (111.195 * Math.cos((lat0 * Math.PI) / 180));
    const at = async (northKm: number, eastKm: number) => {
      const s = await createSpace(tenantId, admin.id);
      await prisma.vendorSpace.update({
        where: { id: s.id },
        data: { latitude: lat0 + northKm * degPerKmLat, longitude: lng0 + eastKm * degPerKmLng, isActive: true },
      });
      return s.id;
    };
    // All four in the 2 km band (1.6 and 2.4 km), on one plan: the exact
    // distance orders them. Made farther-first, then nearer-first, so the
    // order can't come from the order they were made in.
    const far1 = await at(2.4, 0);
    const near1 = await at(0, 1.6);
    const near2 = await at(-1.6, 0);
    const far2 = await at(0, -2.4);
    // 4 km north and 3.5 km east: about 5.32 km, inside the search box but
    // outside a 5 km radius; it would round to 5.
    const outside = await at(4, 3.5);

    const res = await get(searcher, `/api/vendors/nearby?latitude=${lat0}&longitude=${lng0}&radius=5`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const results = res.body.data as Array<{ id: string; distanceKm: number }>;
    expect(results.map((s) => s.id)).not.toContain(outside);
    const ours = results.filter((s) => [far1, near1, near2, far2].includes(s.id));
    expect(ours.map((s) => s.distanceKm)).toEqual([2, 2, 2, 2]);
    expect(ours.slice(0, 2).map((s) => s.id).sort()).toEqual([near1, near2].sort());
    expect(ours.slice(2).map((s) => s.id).sort()).toEqual([far1, far2].sort());
  }, 60_000);
});

describe('creating a vendor admin directly (POST /api/users) needs the marketplace, as inviting does', () => {
  it('refused without it (403 VENDOR_MARKETPLACE_UNAVAILABLE, nothing written); created with it', async () => {
    const { tenantId, admin } = await org();
    const create = () =>
      request(app).post('/api/users').set(headersFor(admin)).send({
        firebaseUid: `direct-${randomUUID()}`, email: freshEmail(), username: 'Direct vendor', role: 'EVENT_VENDOR',
      });
    const restore = await saveTierConfigs(['ELEVATE']);
    try {
      await writeTierConfig('ELEVATE', { vendorMarketplace: false });
      const refused = await create();
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('VENDOR_MARKETPLACE_UNAVAILABLE');
      expect(refused.body.message).toBe("The Elevate plan doesn't include the vendor marketplace. Upgrade your plan to add a vendor admin.");
      expect(await prisma.user.count({ where: { tenantId, role: 'EVENT_VENDOR' } })).toBe(0);
    } finally {
      await restore();
    }
    const created = await create();
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    // Assigning needs no plan check (a link, not a person).
  }, 60_000);

  it('changing a role to vendor admin needs it too (Levy, 14 Dec); refused leaves the role; with it, changed', async () => {
    const { tenantId, admin } = await org();
    const member = await createActor('EVENT_ADMIN', tenantId);
    const change = () => request(app).put(`/api/users/${member.id}`).set(headersFor(admin)).send({ role: 'EVENT_VENDOR' });
    const restore = await saveTierConfigs(['ELEVATE']);
    try {
      await writeTierConfig('ELEVATE', { vendorMarketplace: false });
      const refused = await change();
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(refused.body.code).toBe('VENDOR_MARKETPLACE_UNAVAILABLE');
      expect(refused.body.message).toBe("The Elevate plan doesn't include the vendor marketplace. Upgrade your plan to make someone a vendor admin.");
      expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).role).toBe('EVENT_ADMIN');
      // Another change on the same plan is not held up.
      expect((await request(app).put(`/api/users/${member.id}`).set(headersFor(admin)).send({ role: 'TENANT_ADMIN' })).status).toBe(200);
      await prisma.user.update({ where: { id: member.id }, data: { role: 'EVENT_ADMIN' } });
    } finally {
      await restore();
    }
    const changed = await change();
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).role).toBe('EVENT_VENDOR');
  }, 60_000);
});

describe('direct checks the route tests can\'t isolate', () => {
  it("a product is held to the URL's service within the same space", async () => {
    const { tenantId, admin } = await org();
    const space = await createSpace(tenantId, admin.id);
    const s1 = await createService(space.id, admin.id);
    const s2 = await createService(space.id, admin.id);
    const p1 = await prisma.product.create({ data: { vendorServiceId: s1.id, name: 'Cake', createdBy: admin.id, updatedBy: admin.id } });
    const vendor = await createVendor(tenantId, [space.id], admin.id);
    expect((await get(vendor, `/api/vendors/${space.id}/services/${s1.id}/products/${p1.id}`)).status).toBe(200);
    expect((await get(vendor, `/api/vendors/${space.id}/services/${s2.id}/products/${p1.id}`)).status).toBe(404);
    const put = await request(app).put(`/api/vendors/${space.id}/services/${s2.id}/products/${p1.id}`).set(headersFor(vendor)).send({ name: 'Moved' });
    expect(put.status).toBe(404);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).toMatchObject({ name: 'Cake' });
  }, 60_000);

  it("requireVendorSpaceOwner refuses a vendor's link to another organisation's space (the service's own scope aside)", async () => {
    const { requireVendorSpaceOwner } = await import('../../src/shared/middleware/role.middleware.js');
    const { tenantId, admin } = await org();
    const other = await org();
    const mine = await createSpace(tenantId, admin.id);
    const foreign = await createSpace(other.tenantId, other.admin.id);
    const vendor = await createVendor(tenantId, [mine.id, foreign.id], admin.id);

    const run = async (spaceId: string) => {
      const res = { statusCode: 0, status(code: number) { this.statusCode = code; return this; }, json() { return this; } };
      const next = vi.fn();
      const req = { user: { id: vendor.id, role: 'EVENT_VENDOR', tenantId }, params: { id: spaceId } };
      await requireVendorSpaceOwner('id')(req as never, res as never, next);
      return { status: res.statusCode, nextCalled: next.mock.calls.length > 0 };
    };
    expect(await run(mine.id)).toEqual({ status: 0, nextCalled: true });
    expect(await run(foreign.id)).toEqual({ status: 404, nextCalled: false });
  }, 60_000);
});
