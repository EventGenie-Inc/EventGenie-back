import { randomUUID } from 'crypto';
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { type Prisma } from '@prisma/client';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { countSeats, resolveCreatorUserId } from '../../src/modules/subscription-tier-config/seat-tier-enforcement.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 3: seats (decision 2)
//
//  maxSeats (empty = unlimited, 0 = none beyond the creator). A seat is an
//  active tenant admin or event admin, plus each unexpired pending team
//  invitation. Never: the account's creator, super admins, suspended
//  members, expired (or revoked, or accepted) invitations, vendor listings
//  and records. Vendor admins (EVENT_VENDOR users) count since Round 3b
//  (Levy, 11 Dec), with the same rules as tenant and event admins.
//  Checked, 403 SEAT_LIMIT_REACHED, wherever a seat is added: inviting,
//  resending an expired invitation, creating a member directly,
//  reactivating a suspended member, a role change into a seat.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const vendorSpaceIds: string[] = [];
const strayUserIds: string[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

// A tenant on its own custom tier with this seat limit, and its creator (a
// tenant admin recorded as Tenant.creatorUserId).
const setup = async (maxSeats: number | null, opts: { recordCreator?: boolean } = {}) => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const creator = await createActor('TENANT_ADMIN', tenant.id);
  if (opts.recordCreator !== false) await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });
  const tier = await createCustomTier({ maxSeats });
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, creator, tierId: tier.id };
};

// An invitation row as the team route writes it (expired: its expiry passed).
const addInvite = (tenantId: string, invitedBy: string, opts: { expired?: boolean; revoked?: boolean; accepted?: boolean; role?: 'TENANT_ADMIN' | 'EVENT_ADMIN' } = {}) =>
  prisma.teamInvite.create({
    data: {
      tenantId,
      email: `seat-${randomUUID()}@test.invalid`,
      role: opts.role ?? 'EVENT_ADMIN',
      eventIds: [],
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + (opts.expired ? -DAY_MS : 7 * DAY_MS)),
      invitedByUserId: invitedBy,
      lastSentAt: new Date(),
      ...(opts.revoked && { revokedAt: new Date() }),
      ...(opts.accepted && { acceptedAt: new Date() }),
    },
  });

const suspend = (userId: string) => prisma.user.update({ where: { id: userId }, data: { isArchived: true, isActive: false } });

const invite = (actor: Actor, role = 'EVENT_ADMIN') =>
  request(app).post('/api/users/invites').set(headersFor(actor)).send({ email: `seat-${randomUUID()}@test.invalid`, role });
const createDirect = (actor: Actor, role = 'EVENT_ADMIN') =>
  request(app).post('/api/users').set(headersFor(actor)).send({ firebaseUid: `seat-${randomUUID()}`, email: `seat-${randomUUID()}@test.invalid`, username: 'Direct', role });
const reactivate = (actor: Actor, userId: string) => request(app).post(`/api/users/${userId}/reactivate`).set(headersFor(actor));
const changeRole = (actor: Actor, userId: string, role: string) => request(app).put(`/api/users/${userId}`).set(headersFor(actor)).send({ role });
const me = (actor: Actor) => request(app).get('/api/tenants/me').set(headersFor(actor));

// Holds a lock in a transaction of the test's own while `during` runs, then
// lets it go: what is waiting on that lock must not have finished meanwhile.
const whileHolding = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>, during: () => Promise<void>) => {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const isHeld = new Promise<void>((r) => (held = r));
  const holder = prisma.$transaction(async (tx) => {
    await lock(tx);
    held();
    await released;
  }, { timeout: 30_000 });
  await isHeld;
  try {
    await during();
  } finally {
    release();
    await holder;
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const expectSeatRefusal = (res: request.Response) => {
  expect(res.status, JSON.stringify(res.body)).toBe(403);
  expect(res.body.code).toBe('SEAT_LIMIT_REACHED');
};

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  const spaces = await prisma.vendorSpace.findMany({ where: { OR: [{ tenantId: { in: tenantIds } }, { id: { in: vendorSpaceIds } }] }, select: { id: true } });
  await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: { in: spaces.map((s) => s.id) } } });
  await prisma.vendorSpace.deleteMany({ where: { id: { in: spaces.map((s) => s.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: strayUserIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 180_000);

describe('what counts as a seat', () => {
  it('active tenant, event and vendor admins and unexpired pending invitations; never the creator, suspended members, super admins, or expired, revoked and accepted invitations', async () => {
    const { tenantId, creator } = await setup(null);
    expect(await countSeats(tenantId)).toBe(0); // the creator alone

    await createActor('TENANT_ADMIN', tenantId);
    await createActor('EVENT_ADMIN', tenantId);
    await addInvite(tenantId, creator.id);
    await addInvite(tenantId, creator.id, { role: 'TENANT_ADMIN' });
    await createActor('EVENT_VENDOR', tenantId); // a vendor admin (Round 3b)
    expect(await countSeats(tenantId)).toBe(5);

    const suspended = await createActor('EVENT_ADMIN', tenantId);
    await suspend(suspended.id);
    const superAdmin = await createActor('SUPER_ADMIN', null); // no tenant: never this tenant's seat
    await addInvite(tenantId, creator.id, { expired: true });
    await addInvite(tenantId, creator.id, { revoked: true });
    await addInvite(tenantId, creator.id, { accepted: true });
    expect(await countSeats(tenantId)).toBe(5);
    await prisma.user.delete({ where: { id: superAdmin.id } });

    // The creator is never a seat, whatever their role.
    await prisma.user.update({ where: { id: creator.id }, data: { role: 'EVENT_VENDOR' } });
    expect(await countSeats(tenantId)).toBe(5);
  }, 60_000);

  it('with no creator recorded, the earliest active tenant admin stands in (decision 8)', async () => {
    const { tenantId, creator } = await setup(null, { recordCreator: false });
    const later = await createActor('TENANT_ADMIN', tenantId);
    expect(await resolveCreatorUserId(tenantId)).toBe(creator.id);
    expect(await countSeats(tenantId)).toBe(1); // `later` only

    // A recorded creator wins over the earliest admin.
    await prisma.tenant.update({ where: { id: tenantId }, data: { creatorUserId: later.id } });
    expect(await resolveCreatorUserId(tenantId)).toBe(later.id);
    expect(await countSeats(tenantId)).toBe(1); // the earliest admin, now counted
  }, 60_000);
});

describe('refused at the limit, 403 SEAT_LIMIT_REACHED, nothing written', () => {
  it('inviting to the team', async () => {
    const { tenantId, creator } = await setup(1);
    expect((await invite(creator)).status).toBe(201);
    const refused = await invite(creator, 'TENANT_ADMIN');
    expectSeatRefusal(refused);
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(1);
  }, 60_000);

  it('creating a team member directly', async () => {
    const { tenantId, creator } = await setup(1);
    await createActor('EVENT_ADMIN', tenantId); // the one seat
    const before = await prisma.user.count({ where: { tenantId } });
    expectSeatRefusal(await createDirect(creator));
    expectSeatRefusal(await createDirect(creator, 'TENANT_ADMIN'));
    expect(await prisma.user.count({ where: { tenantId } })).toBe(before);
  }, 60_000);

  it('reactivating a suspended member', async () => {
    const { tenantId, creator } = await setup(1);
    await createActor('EVENT_ADMIN', tenantId); // the one seat
    const away = await createActor('TENANT_ADMIN', tenantId);
    await suspend(away.id);
    expectSeatRefusal(await reactivate(creator, away.id));
    expect(await prisma.user.findUniqueOrThrow({ where: { id: away.id } })).toMatchObject({ isArchived: true, isActive: false });
  }, 60_000);

  it('a role change into a seat is refused; a change between seat roles (vendor admin included) never is', async () => {
    const { tenantId, creator } = await setup(1);
    const admin = await createActor('EVENT_ADMIN', tenantId); // the one seat
    // Every tenant role takes a seat since Round 3b, so the only change into
    // one left is from a role that doesn't: a row with SUPER_ADMIN and this
    // tenant (not a state the app makes; it exercises the check), changed by
    // a super admin into a vendor admin.
    const superAdmin = await createActor('SUPER_ADMIN', null);
    const odd = await createActor('SUPER_ADMIN', tenantId);
    try {
      expectSeatRefusal(await changeRole(superAdmin, odd.id, 'EVENT_VENDOR'));
      expect((await prisma.user.findUniqueOrThrow({ where: { id: odd.id } })).role).toBe('SUPER_ADMIN');
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [superAdmin.id, odd.id] } } });
    }

    const promoted = await changeRole(creator, admin.id, 'TENANT_ADMIN');
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
    const vendored = await changeRole(creator, admin.id, 'EVENT_VENDOR');
    expect(vendored.status, JSON.stringify(vendored.body)).toBe(200);
    const back = await changeRole(creator, admin.id, 'EVENT_ADMIN');
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await countSeats(tenantId)).toBe(1);
  }, 60_000);

  it('resending an expired invitation (it would take a seat again); resending a pending one is fine', async () => {
    const { tenantId, creator } = await setup(1);
    const pending = await addInvite(tenantId, creator.id);
    const expired = await addInvite(tenantId, creator.id, { expired: true });
    expectSeatRefusal(await request(app).post(`/api/users/invites/${expired.id}/resend`).set(headersFor(creator)));
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: expired.id } })).expiresAt.getTime()).toBeLessThan(Date.now());

    const again = await request(app).post(`/api/users/invites/${pending.id}/resend`).set(headersFor(creator));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  }, 60_000);

  it('whoever asks: a super admin creating a member at the limit is refused too', async () => {
    const { tenantId } = await setup(0);
    const superAdmin = await createActor('SUPER_ADMIN', null);
    try {
      const res = await request(app)
        .post('/api/users')
        .set(headersFor(superAdmin))
        .send({ firebaseUid: `seat-${randomUUID()}`, email: `seat-${randomUUID()}@test.invalid`, username: 'By super', role: 'EVENT_ADMIN', tenantId });
      expectSeatRefusal(res);
    } finally {
      await prisma.user.delete({ where: { id: superAdmin.id } });
    }
  }, 60_000);

  it('two invitations at once with room for one: exactly one is made (under the team lock)', async () => {
    const { tenantId, creator } = await setup(1);
    const results = await Promise.all([invite(creator), invite(creator)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(1);
  }, 60_000);

  it('inviting waits for the team lock, so it counts what another change just added', async () => {
    const { tenantId, creator } = await setup(1);
    let pending!: Promise<request.Response>;
    // FOR NO KEY UPDATE conflicts with the team lock (FOR UPDATE on the
    // Tenant row) but not with the foreign-key lock an invitation's insert
    // takes, so only the team lock can make the invite wait.
    await whileHolding((tx) => tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR NO KEY UPDATE`, async () => {
      pending = invite(creator).then((r) => r);
      await pause(700);
      expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);
    });
    expect((await pending).status).toBe(201);
  }, 60_000);
});

describe('freeing a seat', () => {
  it('suspending a member, an invitation expiring, or revoking one makes room', async () => {
    const { tenantId, creator } = await setup(1);
    const member = await createActor('EVENT_ADMIN', tenantId);
    expectSeatRefusal(await invite(creator));

    // Suspended through the route: the seat is free.
    expect((await request(app).post(`/api/users/${member.id}/suspend`).set(headersFor(creator))).status).toBe(200);
    const made = await invite(creator);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expectSeatRefusal(await invite(creator));

    // The invitation expires: free again.
    await prisma.teamInvite.update({ where: { id: made.body.data.invite.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const next = await invite(creator);
    expect(next.status).toBe(201);

    // Revoked: free again.
    expect((await request(app).post(`/api/users/invites/${next.body.data.invite.id}/revoke`).set(headersFor(creator))).status).toBe(200);
    expect((await invite(creator)).status).toBe(201);
  }, 60_000);
});

describe('empty and 0', () => {
  it('empty is unlimited', async () => {
    const { creator } = await setup(null);
    for (let i = 0; i < 4; i++) expect((await invite(creator)).status).toBe(201);
    expect((await createDirect(creator)).status).toBe(201);
  }, 60_000);

  it('0 means no seats beyond the creator: the creator works alone, and nothing adds a seat', async () => {
    const { tenantId, creator } = await setup(0);
    expect(await countSeats(tenantId)).toBe(0);
    expectSeatRefusal(await invite(creator));
    expectSeatRefusal(await createDirect(creator));
    // A vendor admin is a seat too (Round 3b).
    expectSeatRefusal(await createDirect(creator, 'EVENT_VENDOR'));
    expect(await prisma.user.count({ where: { tenantId, role: 'EVENT_VENDOR' } })).toBe(0);
  }, 60_000);

  it('the creator reactivated takes no seat, and a member over a lowered limit can still change role', async () => {
    // `other` fills the one seat; the creator, suspended, comes back.
    const { tenantId, creator } = await setup(1);
    const other = await createActor('TENANT_ADMIN', tenantId);
    await suspend(creator.id);
    const res = await reactivate(other, creator.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // The limit lowered below the team (Round 4 decides lockout): a change
    // that adds no seat still goes through.
    const tierId = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).customTierId!;
    await prisma.customTier.update({ where: { id: tierId }, data: { maxSeats: 0 } });
    const demoted = await changeRole(creator, other.id, 'EVENT_ADMIN');
    expect(demoted.status, JSON.stringify(demoted.body)).toBe(200);
  }, 60_000);
});

describe('vendor admins (Round 3b)', () => {
  // A vendor space, as a tenant admin creates one (a vendor listing), and
  // optionally its managers.
  const addSpace = async (tenantId: string | null, createdBy: string, managers: string[] = []) => {
    const space = await prisma.vendorSpace.create({
      data: { tenantId, name: `Space ${randomUUID().slice(0, 8)}`, email: `space-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, createdBy, updatedBy: createdBy },
    });
    vendorSpaceIds.push(space.id);
    for (const userId of managers) await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: space.id, userId, createdBy } });
    return space;
  };

  it('an active vendor admin counts; a suspended one does not; an invitation to the role counts', async () => {
    const { tenantId, creator } = await setup(null);
    const vendor = await createActor('EVENT_VENDOR', tenantId);
    expect(await countSeats(tenantId)).toBe(1);
    await suspend(vendor.id);
    expect(await countSeats(tenantId)).toBe(0);
    // A pending invitation row naming the role counts, an expired one not.
    // (The team invite route offers the role since 2026-12-14: see below.)
    await prisma.teamInvite.create({
      data: { tenantId, email: `vendor-${randomUUID()}@test.invalid`, role: 'EVENT_VENDOR', eventIds: [], tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 7 * DAY_MS), invitedByUserId: creator.id, lastSentAt: new Date() },
    });
    await prisma.teamInvite.create({
      data: { tenantId, email: `vendor-${randomUUID()}@test.invalid`, role: 'EVENT_VENDOR', eventIds: [], tokenHash: randomUUID(), expiresAt: new Date(Date.now() - DAY_MS), invitedByUserId: creator.id, lastSentAt: new Date() },
    });
    expect(await countSeats(tenantId)).toBe(1);
    expect((await me(creator)).body.data.seatLimit).toEqual({ limit: null, currentCount: 1 });
  }, 60_000);

  it('vendor listings and records never count: spaces, a manager of two spaces counts once, a vendor with no organisation is no seat', async () => {
    const { tenantId, creator } = await setup(null);
    await addSpace(tenantId, creator.id);
    await addSpace(tenantId, creator.id);
    expect(await countSeats(tenantId)).toBe(0);

    const vendor = await createActor('EVENT_VENDOR', tenantId);
    await addSpace(tenantId, creator.id, [vendor.id]);
    await addSpace(tenantId, creator.id, [vendor.id]);
    expect(await countSeats(tenantId)).toBe(1);

    // A platform-level vendor (no tenant) linked to this tenant's space.
    const platformVendor = await createActor('EVENT_VENDOR', null);
    strayUserIds.push(platformVendor.id);
    await addSpace(tenantId, creator.id, [platformVendor.id]);
    expect(await countSeats(tenantId)).toBe(1);
  }, 60_000);

  it('adding one at the limit is refused at each point: direct create, reactivate, role change, inviting with a space', async () => {
    const { tenantId, creator } = await setup(1);
    await createActor('EVENT_ADMIN', tenantId); // the one seat

    // Direct create.
    expectSeatRefusal(await createDirect(creator, 'EVENT_VENDOR'));
    expect(await prisma.user.count({ where: { tenantId, role: 'EVENT_VENDOR' } })).toBe(0);

    // Reactivate.
    const away = await createActor('EVENT_VENDOR', tenantId);
    await suspend(away.id);
    expectSeatRefusal(await reactivate(creator, away.id));
    expect(await prisma.user.findUniqueOrThrow({ where: { id: away.id } })).toMatchObject({ isArchived: true, isActive: false });

    // Role change into it: from the one role that holds no seat (see the
    // role change test above).
    const superAdmin = await createActor('SUPER_ADMIN', null);
    const odd = await createActor('SUPER_ADMIN', tenantId);
    try {
      expectSeatRefusal(await changeRole(superAdmin, odd.id, 'EVENT_VENDOR'));
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [superAdmin.id, odd.id] } } });
    }

    // Inviting (vendor admins, 2026-12-14): the team invitation offers the
    // role with at least one vendor space; at the limit it is the seat
    // refusal, and nothing is written.
    const space = await addSpace(tenantId, creator.id);
    const invited = await request(app)
      .post('/api/users/invites')
      .set(headersFor(creator))
      .send({ email: `seat-${randomUUID()}@test.invalid`, role: 'EVENT_VENDOR', vendorSpaceIds: [space.id] });
    expectSeatRefusal(invited);
    expect(await prisma.teamInvite.count({ where: { tenantId } })).toBe(0);

    // With room again (the seat freed), each goes through.
    await prisma.customTier.update({ where: { id: (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).customTierId! }, data: { maxSeats: 3 } });
    expect((await createDirect(creator, 'EVENT_VENDOR')).status).toBe(201);
    expect((await reactivate(creator, away.id)).status).toBe(200);
    expect(await countSeats(tenantId)).toBe(3);
  }, 60_000);
});

describe('wording', () => {
  let restoreTiers: (() => Promise<void>) | null = null;
  afterEach(async () => {
    if (restoreTiers) await restoreTiers();
    restoreTiers = null;
  });

  it("a standard plan names itself and the upgrade; payments off, the free-trial wording; a custom tier, its own name", async () => {
    restoreTiers = await saveTierConfigs(['ELEVATE']);
    await writeTierConfig('ELEVATE', { maxSeats: 0 });
    const tenant = await createTenant(); // ELEVATE
    tenantIds.push(tenant.id);
    const creator = await createActor('TENANT_ADMIN', tenant.id);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });

    const plan = await invite(creator);
    expectSeatRefusal(plan);
    expect(plan.body.message).toBe(
      'The Elevate plan allows a maximum of 0 team seat(s). Suspend a team member or cancel a pending invitation, or upgrade your plan to add another.'
    );

    vi.stubEnv('FEATURES_DISABLED', 'payments');
    const launch = await invite(creator);
    expectSeatRefusal(launch);
    expect(launch.body.message).toBe(
      "You've reached the limit of 0 team seat(s) during your free trial. Suspend a team member or cancel a pending invitation, or contact us at admin@e-velope.co.za if you need more."
    );
    vi.stubEnv('FEATURES_DISABLED', '');

    const custom = await setup(0);
    const named = await invite(custom.creator);
    expectSeatRefusal(named);
    expect(named.body.message).toMatch(/limit of 0 team seat\(s\) on your Trial \S+ plan/);
  }, 60_000);
});

describe('plan usage on GET /api/tenants/me', () => {
  it('seatLimit gives the seats in use and the limit', async () => {
    const { tenantId, creator } = await setup(3);
    await createActor('EVENT_ADMIN', tenantId);
    await addInvite(tenantId, creator.id);
    await addInvite(tenantId, creator.id, { expired: true });
    const res = await me(creator);
    expect(res.status).toBe(200);
    expect(res.body.data.seatLimit).toEqual({ limit: 3, currentCount: 2 });

    const open = await setup(null);
    expect((await me(open.creator)).body.data.seatLimit).toEqual({ limit: null, currentCount: 0 });
  }, 60_000);

  it('no seatLimit while the teamMembers feature is off', async () => {
    const { creator } = await setup(2);
    vi.stubEnv('FEATURES_DISABLED', 'teamMembers');
    const res = await me(creator);
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('seatLimit');
    expect(res.body.data).toHaveProperty('eventLimit');
  }, 60_000);
});
