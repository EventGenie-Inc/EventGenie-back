import { randomUUID } from 'crypto';
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, assign, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { mockRevokeRefreshTokens } from '../setup.js';
import { countSeats, resolveCreatorUserId } from '../../src/modules/subscription-tier-config/seat-tier-enforcement.util.js';
import { seatLockoutService } from '../../src/modules/user/seat-lockout.service.js';
import { paymentMaintenanceService } from '../../src/modules/payment-reconciliation/payment-maintenance.service.js';
import { subscriptionService } from '../../src/modules/subscription/subscription.service.js';
import { userService } from '../../src/modules/user/user.service.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 4: lockout and reinstatement (Part B)
//
//  A drop (the seat limit below the seat count, whatever the cause) locks
//  every active team member but the creator (User.lockedAt; not suspended,
//  assignments kept) and cancels open invitations; their sessions are
//  revoked. A locked member takes no seat and is refused at sign-in with
//  SEAT_LOCKED. Reinstated one at a time through withinSeatLimit. The
//  creator can't be suspended, deleted or demoted but by a super admin.
//  The super admin's tier edits preview and apply the rule; the hourly job
//  is the safety net.
// ─────────────────────────────────────────

const LOCKED_MESSAGE = "Your account is paused because your organisation's plan changed. Ask your account admin to reinstate you.";

const tenantIds: string[] = [];
const customTierIds: string[] = [];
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

// A change of plan nobody made through the app: the tier's limit, written.
const setLimit = (tierId: string, maxSeats: number | null) => prisma.customTier.update({ where: { id: tierId }, data: { maxSeats } });

const superAdmin = async (): Promise<Actor> => {
  const actor = await createActor('SUPER_ADMIN', null);
  strayUserIds.push(actor.id);
  return actor;
};

const addInvite = (tenantId: string, invitedBy: string, opts: { expired?: boolean; revoked?: boolean; accepted?: boolean } = {}) =>
  prisma.teamInvite.create({
    data: {
      tenantId,
      email: `lock-${randomUUID()}@test.invalid`,
      role: 'EVENT_ADMIN',
      eventIds: [],
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + (opts.expired ? -DAY_MS : 7 * DAY_MS)),
      invitedByUserId: invitedBy,
      lastSentAt: new Date(),
      ...(opts.revoked && { revokedAt: new Date(Date.now() - DAY_MS) }),
      ...(opts.accepted && { acceptedAt: new Date() }),
    },
  });

const userRow = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const suspendRow = (id: string) => prisma.user.update({ where: { id }, data: { isArchived: true, isActive: false } });
const me = (actor: Actor) => request(app).get('/api/tenants/me').set(headersFor(actor));
const reinstate = (actor: Actor, userId: string) => request(app).post(`/api/users/${userId}/reinstate`).set(headersFor(actor));
const lockedList = (actor: Actor) => request(app).get('/api/users/locked').set(headersFor(actor));
const invite = (actor: Actor) =>
  request(app).post('/api/users/invites').set(headersFor(actor)).send({ email: `lock-${randomUUID()}@test.invalid`, role: 'EVENT_ADMIN' });

const expectLockedRefusal = (res: request.Response) => {
  expect(res.status, JSON.stringify(res.body)).toBe(403);
  expect(res.body.code).toBe('SEAT_LOCKED');
  expect(res.body.message).toBe(LOCKED_MESSAGE);
};
const expectSeatRefusal = (res: request.Response) => {
  expect(res.status, JSON.stringify(res.body)).toBe(403);
  expect(res.body.code).toBe('SEAT_LIMIT_REACHED');
};

// Holds a lock in a transaction of the test's own while `during` runs.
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

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: { in: strayUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: strayUserIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 180_000);

describe('the drop rule', () => {
  it('a drop locks every active member but the creator, cancels open invitations, revokes their sessions; nothing is removed or suspended', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const va = await createActor('EVENT_VENDOR', tenantId);
    const away = await createActor('EVENT_ADMIN', tenantId);
    await suspendRow(away.id);
    const { event } = await createEventWithDay(tenantId, creator.id);
    await assign(tenantId, ea.id, event.id, creator.id);
    const pending = await addInvite(tenantId, creator.id);
    const expired = await addInvite(tenantId, creator.id, { expired: true });
    const accepted = await addInvite(tenantId, creator.id, { accepted: true });
    const revoked = await addInvite(tenantId, creator.id, { revoked: true });
    const device = await prisma.deviceToken.create({ data: { userId: ta.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 30 * DAY_MS) } });

    await setLimit(tierId, 1);
    const result = await seatLockoutService.applySeatDrop(tenantId);

    expect(result).toMatchObject({ dropped: true, limit: 1, seatsBefore: 4, invitationsCancelled: 2 });
    expect([...result.lockedUserIds].sort()).toEqual([ta.id, ea.id, va.id].sort());
    for (const id of [ta.id, ea.id, va.id]) {
      const row = await userRow(id);
      expect(row.lockedAt).not.toBeNull();
      expect(row).toMatchObject({ lockedReason: 'SEAT_LIMIT_DROP', isActive: true, isArchived: false });
    }
    // The creator is never locked; a suspended member stays as they were.
    expect((await userRow(creator.id)).lockedAt).toBeNull();
    expect(await userRow(away.id)).toMatchObject({ lockedAt: null, isArchived: true });
    // Assignments kept.
    expect(await prisma.eventAssignment.count({ where: { userId: ea.id } })).toBe(1);
    // Open invitations (pending or expired) cancelled; others untouched.
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: pending.id } })).revokedAt).not.toBeNull();
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: expired.id } })).revokedAt).not.toBeNull();
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: accepted.id } })).revokedAt).toBeNull();
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: revoked.id } })).revokedAt).toEqual(revoked.revokedAt);
    // Sessions revoked: Firebase refresh tokens (never the creator's) and trusted devices.
    const revokedUids = mockRevokeRefreshTokens.mock.calls.map((c) => c[0]);
    expect([...revokedUids].sort()).toEqual([ta.firebaseUid, ea.firebaseUid, va.firebaseUid].sort());
    expect(await prisma.deviceToken.findUniqueOrThrow({ where: { id: device.id } })).toMatchObject({ revokedReason: 'SEAT_LOCKED' });
    // Nothing left counting.
    expect(await countSeats(tenantId)).toBe(0);
    // A drop nobody made isn't in the super admin audit log.
    expect(await prisma.adminAuditEntry.count({ where: { tenantId, action: 'TEAM_LOCKED_SEAT_DROP' } })).toBe(0);
  }, 60_000);

  it('no drop: with no limit, or a team that still fits, nothing changes', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const pending = await addInvite(tenantId, creator.id);

    expect(await seatLockoutService.applySeatDrop(tenantId)).toMatchObject({ dropped: false, lockedUserIds: [] });
    await setLimit(tierId, 3); // exactly fits: two members and an invitation
    expect(await seatLockoutService.applySeatDrop(tenantId)).toMatchObject({ dropped: false, limit: 3, seatsBefore: 3 });

    for (const id of [ta.id, ea.id, creator.id]) expect((await userRow(id)).lockedAt).toBeNull();
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: pending.id } })).revokedAt).toBeNull();
    expect(mockRevokeRefreshTokens).not.toHaveBeenCalled();
    expect(await countSeats(tenantId)).toBe(3);
  }, 60_000);

  it('running it twice is harmless', async () => {
    const { tenantId, tierId } = await setup(null);
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);

    expect((await seatLockoutService.applySeatDrop(tenantId)).dropped).toBe(true);
    const first = await prisma.user.findMany({ where: { id: { in: [ta.id, ea.id] } }, select: { id: true, lockedAt: true } });
    const calls = mockRevokeRefreshTokens.mock.calls.length;

    const again = await seatLockoutService.applySeatDrop(tenantId);
    expect(again).toMatchObject({ dropped: false, lockedUserIds: [], invitationsCancelled: 0 });
    expect(await prisma.user.findMany({ where: { id: { in: [ta.id, ea.id] } }, select: { id: true, lockedAt: true } })).toEqual(first);
    expect(mockRevokeRefreshTokens.mock.calls.length).toBe(calls);
  }, 60_000);

  it('a second drop (the limit lowered again after a reinstatement) locks only the reinstated; those still locked keep their lock as it was', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const back = await createActor('EVENT_ADMIN', tenantId);
    const stillLocked = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);
    await seatLockoutService.applySeatDrop(tenantId);
    const firstLock = (await userRow(stillLocked.id)).lockedAt;
    expect((await reinstate(creator, back.id)).status).toBe(200);
    mockRevokeRefreshTokens.mockClear();

    await setLimit(tierId, 0);
    const second = await seatLockoutService.applySeatDrop(tenantId);
    expect(second.lockedUserIds).toEqual([back.id]);
    expect((await userRow(stillLocked.id)).lockedAt).toEqual(firstLock);
    expect(mockRevokeRefreshTokens.mock.calls.map((c) => c[0])).toEqual([back.firebaseUid]);
  }, 60_000);

  it('waits for the team lock (the test holds it)', async () => {
    const { tenantId, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const other = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);

    let pending: Promise<unknown> = Promise.resolve();
    await whileHolding(
      (tx) => tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR NO KEY UPDATE`,
      async () => {
        pending = seatLockoutService.applySeatDrop(tenantId);
        pending.catch(() => undefined);
        await pause(700);
        expect((await userRow(ea.id)).lockedAt).toBeNull();
      }
    );
    await pending;
    expect((await userRow(ea.id)).lockedAt).not.toBeNull();
    expect((await userRow(other.id)).lockedAt).not.toBeNull();
  }, 60_000);

  it('with the teamMembers feature off nothing is locked', async () => {
    const { tenantId, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const other = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);
    vi.stubEnv('FEATURES_DISABLED', 'teamMembers');
    expect((await seatLockoutService.applySeatDrop(tenantId)).dropped).toBe(false);
    expect((await seatLockoutService.sweep({ tenantIds: [tenantId] })).organisationsLocked).toBe(0);
    expect((await userRow(ea.id)).lockedAt).toBeNull();
    vi.unstubAllEnvs();
    expect((await seatLockoutService.applySeatDrop(tenantId)).lockedUserIds.sort()).toEqual([ea.id, other.id].sort());
  }, 60_000);
});

describe('a locked member is refused at sign-in', () => {
  it('every sign-in step and every request: 403 SEAT_LOCKED with the message; no code sent; the creator still gets in', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const other = await createActor('EVENT_ADMIN', tenantId);
    expect((await me(ea)).status).toBe(200); // before the drop
    await setLimit(tierId, 1);
    await seatLockoutService.applySeatDrop(tenantId);

    const firebase = { Authorization: `Bearer uid:${ea.firebaseUid}` };
    expectLockedRefusal(await me(ea)); // an open session, on any request
    expectLockedRefusal(await request(app).get('/api/events').set(headersFor(ea)));
    expectLockedRefusal(await request(app).post('/api/auth/request-otp').set(firebase));
    expectLockedRefusal(await request(app).post('/api/auth/verify-otp').set(firebase).send({ otp: '123456' }));
    expectLockedRefusal(await request(app).post('/api/auth/exchange-session').set(firebase).send({ deviceToken: 'a-device-token' }));
    expectLockedRefusal(
      await request(app).post('/api/auth/refresh-session').set({ ...firebase, 'X-Session-Token': headersFor(ea)['X-Session-Token'] })
    );
    expect(await prisma.otpRecord.count({ where: { userId: ea.id } })).toBe(0);

    expect((await me(creator)).status).toBe(200);

    // Suspended as well as locked: the suspension's own answer comes first.
    await suspendRow(other.id);
    const suspended = await me(other);
    expect(suspended.status).toBe(403);
    expect(suspended.body.code).not.toBe('SEAT_LOCKED');
  }, 60_000);
});

describe('reinstating', () => {
  it('one at a time, by the creator or a reinstated tenant admin, up to the limit; refused past it with the shared wording', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const va = await createActor('EVENT_VENDOR', tenantId);
    await setLimit(tierId, 2);
    await seatLockoutService.applySeatDrop(tenantId);

    const listed = await lockedList(creator);
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((m: { id: string }) => m.id).sort()).toEqual([ta.id, ea.id, va.id].sort());
    expect(listed.body.data.every((m: { locked: boolean }) => m.locked)).toBe(true);

    const first = await reinstate(creator, ta.id);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ id: ta.id, locked: false, lockedAt: null, status: 'ACTIVE' });
    expect((await me(ta)).status).toBe(200); // back in

    // The reinstated tenant admin reinstates the next.
    const second = await reinstate(ta, ea.id);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(await countSeats(tenantId)).toBe(2);

    // At the limit: refused, as any seat is (the same code and words as an invite).
    const refused = await reinstate(ta, va.id);
    expectSeatRefusal(refused);
    expect(refused.body.message).toBe((await invite(creator)).body.message);
    expect(refused.body.message).toContain('2 team seat(s)');
    expect((await userRow(va.id)).lockedAt).not.toBeNull();
    expect((await lockedList(creator)).body.data.map((m: { id: string }) => m.id)).toEqual([va.id]);

    // Not locked: 409. An event admin can't; another organisation's admin gets 404.
    const notLocked = await reinstate(creator, ta.id);
    expect(notLocked.status).toBe(409);
    expect(notLocked.body.code).toBe('MEMBER_NOT_LOCKED');
    expect((await reinstate(ea, va.id)).status).toBe(403);
    const elsewhere = await setup(null);
    expect((await reinstate(elsewhere.creator, va.id)).status).toBe(404);

    // Room again: the last one comes back.
    await setLimit(tierId, 3);
    expect((await reinstate(creator, va.id)).status).toBe(200);
  }, 90_000);

  it('a super admin may reinstate, held to the limit too', async () => {
    const { tenantId, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const other = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);
    await seatLockoutService.applySeatDrop(tenantId);
    const admin = await superAdmin();
    expect((await reinstate(admin, ea.id)).status).toBe(200);
    expectSeatRefusal(await reinstate(admin, other.id));
  }, 60_000);
});

describe('locked members take no seat', () => {
  it("they aren't counted, /me's seat usage agrees, and the creator can fill the limit again", async () => {
    const { tenantId, creator, tierId } = await setup(null);
    await createActor('TENANT_ADMIN', tenantId);
    await createActor('EVENT_ADMIN', tenantId);
    await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 2);
    await seatLockoutService.applySeatDrop(tenantId);

    expect(await countSeats(tenantId)).toBe(0);
    expect((await me(creator)).body.data.seatLimit).toEqual({ limit: 2, currentCount: 0 });
    expect((await invite(creator)).status).toBe(201);
    expect((await invite(creator)).status).toBe(201);
    expectSeatRefusal(await invite(creator));
  }, 60_000);

  it('a locked tenant admin never stands in as the creator', async () => {
    const { tenantId, creator } = await setup(null, { recordCreator: false });
    const later = await createActor('TENANT_ADMIN', tenantId);
    expect(await resolveCreatorUserId(tenantId)).toBe(creator.id);
    await prisma.user.update({ where: { id: creator.id }, data: { lockedAt: new Date() } });
    expect(await resolveCreatorUserId(tenantId)).toBe(later.id);
  }, 60_000);
});

describe('reactivating', () => {
  it("the organisation: locked members stay locked; suspended members come back oldest first while there's room", async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const locked = await createActor('TENANT_ADMIN', tenantId);
    await setLimit(tierId, 0);
    await seatLockoutService.applySeatDrop(tenantId);
    await setLimit(tierId, 1);
    const older = await createActor('EVENT_ADMIN', tenantId);
    const newer = await createActor('EVENT_ADMIN', tenantId);
    await suspendRow(older.id);
    await suspendRow(newer.id);

    const admin = await superAdmin();
    expect((await request(app).post(`/api/tenants/${tenantId}/suspend`).set(headersFor(admin))).status).toBe(200);
    const res = await request(app).post(`/api/tenants/${tenantId}/reactivate`).set(headersFor(admin));
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await userRow(creator.id)).toMatchObject({ isArchived: false, isActive: true, lockedAt: null });
    const lockedRow = await userRow(locked.id);
    expect(lockedRow).toMatchObject({ isArchived: false, isActive: true });
    expect(lockedRow.lockedAt).not.toBeNull();
    expect(await userRow(older.id)).toMatchObject({ isArchived: false, isActive: true });
    expect(await userRow(newer.id)).toMatchObject({ isArchived: true, isActive: false });
    expect(await countSeats(tenantId)).toBe(1);

    const entry = await prisma.adminAuditEntry.findFirstOrThrow({ where: { tenantId, action: 'TENANT_REACTIVATED' } });
    expect(entry.details).toMatchObject({ usersLeftSuspended: [newer.id] });
    expect((entry.details as { usersReactivated: string[] }).usersReactivated.sort()).toEqual([creator.id, locked.id, older.id].sort());
    expectLockedRefusal(await me(locked));
  }, 90_000);

  it('one suspended, locked member: reactivating leaves them locked', async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 0);
    await seatLockoutService.applySeatDrop(tenantId);
    expect((await request(app).post(`/api/users/${ea.id}/suspend`).set(headersFor(creator))).status).toBe(200);
    expect((await request(app).post(`/api/users/${ea.id}/reactivate`).set(headersFor(creator))).status).toBe(200);
    const row = await userRow(ea.id);
    expect(row).toMatchObject({ isArchived: false, isActive: true });
    expect(row.lockedAt).not.toBeNull();
  }, 60_000);
});

describe('the creator is protected', () => {
  it("another tenant admin can't suspend, delete or demote the creator; a super admin can", async () => {
    const { tenantId, creator } = await setup(null);
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const protectedRefusal = (res: request.Response) => {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.code).toBe('CREATOR_PROTECTED');
    };
    protectedRefusal(await request(app).post(`/api/users/${creator.id}/suspend`).set(headersFor(ta)));
    protectedRefusal(await request(app).delete(`/api/users/${creator.id}`).set(headersFor(ta)));
    protectedRefusal(await request(app).put(`/api/users/${creator.id}`).set(headersFor(ta)).send({ role: 'EVENT_ADMIN' }));
    expect(await userRow(creator.id)).toMatchObject({ role: 'TENANT_ADMIN', isArchived: false, isActive: true });
    // A rename isn't a role change.
    expect((await request(app).put(`/api/users/${creator.id}`).set(headersFor(ta)).send({ username: 'Founder' })).status).toBe(200);

    const admin = await superAdmin();
    expect((await request(app).put(`/api/users/${creator.id}`).set(headersFor(admin)).send({ role: 'EVENT_ADMIN' })).status).toBe(200);
    expect((await request(app).post(`/api/users/${creator.id}/suspend`).set(headersFor(admin))).status).toBe(200);
  }, 60_000);

  it('with no creator recorded, the stand-in (earliest active tenant admin) is protected', async () => {
    const { tenantId, creator } = await setup(null, { recordCreator: false });
    const ta = await createActor('TENANT_ADMIN', tenantId);
    const res = await request(app).post(`/api/users/${creator.id}/suspend`).set(headersFor(ta));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREATOR_PROTECTED');
    // Anyone else is suspended as before.
    expect((await request(app).post(`/api/users/${ta.id}/suspend`).set(headersFor(creator))).status).toBe(200);
  }, 60_000);
});

describe('team rows name the creator (isCreator)', () => {
  type Row = { id: string; isCreator: boolean };
  const teamRows = async (actor: Actor): Promise<Row[]> => {
    const res = await request(app).get('/api/users').set(headersFor(actor));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
  };
  const creatorsIn = (rows: Row[]) => rows.filter((r) => r.isCreator === true).map((r) => r.id);

  it('the recorded creator (Tenant.creatorUserId) is true, everyone else false, whoever asks', async () => {
    // The recorded creator joined after another tenant admin, so the
    // stand-in rule alone would pick the wrong one.
    const { tenantId, creator: earlier } = await setup(null, { recordCreator: false });
    const recorded = await createActor('TENANT_ADMIN', tenantId);
    await prisma.tenant.update({ where: { id: tenantId }, data: { creatorUserId: recorded.id } });
    await createActor('EVENT_ADMIN', tenantId);

    for (const asker of [recorded, earlier]) {
      const rows = await teamRows(asker);
      expect(rows).toHaveLength(3);
      expect(creatorsIn(rows)).toEqual([recorded.id]);
      expect(rows.filter((r) => r.id !== recorded.id).every((r) => r.isCreator === false)).toBe(true);
    }
  }, 60_000);

  it('with no creator recorded, the stand-in (earliest active tenant admin) is true', async () => {
    const { tenantId, creator } = await setup(null, { recordCreator: false });
    await createActor('TENANT_ADMIN', tenantId);
    expect(creatorsIn(await teamRows(creator))).toEqual([creator.id]);
  }, 60_000);

  it("the reinstate response and the locked list carry isCreator: false; the creator's row stays true after a drop", async () => {
    const { tenantId, creator, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 0);
    await seatLockoutService.applySeatDrop(tenantId);
    await setLimit(tierId, 1);

    expect((await lockedList(creator)).body.data).toEqual([expect.objectContaining({ id: ea.id, isCreator: false })]);
    const res = await reinstate(creator, ea.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: ea.id, locked: false, isCreator: false });
    expect(creatorsIn(await teamRows(creator))).toEqual([creator.id]);
  }, 60_000);

  it("one member's row (the reinstate response's view, also a super admin's reinstate) names the creator too", async () => {
    const { tenantId, creator } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    expect((await userService.getMember(creator.id, 'TENANT_ADMIN', tenantId)).isCreator).toBe(true);
    expect((await userService.getMember(ea.id, 'TENANT_ADMIN', tenantId)).isCreator).toBe(false);
    await prisma.user.update({ where: { id: ea.id }, data: { lockedAt: new Date() } });
    const res = await reinstate(await superAdmin(), ea.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: ea.id, isCreator: false });
  }, 60_000);
});

describe("the super admin's tier edits", () => {
  it('a custom tier: the preview counts the organisations over the new limit; saving locks them and no others', async () => {
    const tier = await createCustomTier({ maxSeats: null });
    customTierIds.push(tier.id);
    const big = await setup(null);
    await onCustomTier(big.tenantId, tier.id);
    const bigMembers = [await createActor('EVENT_ADMIN', big.tenantId), await createActor('EVENT_ADMIN', big.tenantId)];
    const small = await setup(null);
    await onCustomTier(small.tenantId, tier.id);
    const smallMember = await createActor('EVENT_ADMIN', small.tenantId);
    const admin = await superAdmin();

    const preview = (maxSeats: string) =>
      request(app).get(`/api/admin/custom-tiers/${tier.id}/seat-drop-preview`).query({ maxSeats }).set(headersFor(admin));
    expect((await preview('1')).body.data).toMatchObject({ maxSeats: 1, organisationsOverLimit: 1, organisationsOnPlan: 2 });
    expect((await preview('0')).body.data).toMatchObject({ organisationsOverLimit: 2 });
    expect((await preview('2')).body.data).toMatchObject({ organisationsOverLimit: 0 });
    expect((await preview('')).body.data).toMatchObject({ maxSeats: null, organisationsOverLimit: 0 });
    expect((await preview('-1')).status).toBe(422);
    expect((await preview('lots')).status).toBe(422);
    // Previewing changes nothing.
    for (const m of bigMembers) expect((await userRow(m.id)).lockedAt).toBeNull();

    const saved = await request(app).put(`/api/admin/custom-tiers/${tier.id}`).set(headersFor(admin)).send({ maxSeats: 1 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    for (const m of bigMembers) expect((await userRow(m.id)).lockedAt).not.toBeNull();
    expect((await userRow(smallMember.id)).lockedAt).toBeNull();
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({ where: { tenantId: big.tenantId, action: 'TEAM_LOCKED_SEAT_DROP' } });
    expect(entry.actorUserId).toBe(admin.id);
    expect(await prisma.adminAuditEntry.count({ where: { tenantId: small.tenantId, action: 'TEAM_LOCKED_SEAT_DROP' } })).toBe(0);
    expect((await preview('1')).body.data).toMatchObject({ organisationsOverLimit: 0 });
  }, 90_000);

  it('a standard tier: the preview counts its organisations over the new limit; saving locks them, not other tiers', async () => {
    const restore = await saveTierConfigs(['SPARK']);
    try {
      await writeTierConfig('SPARK', {});
      const admin = await superAdmin();
      const preview = () => request(app).get('/api/subscription-tiers/SPARK/seat-drop-preview').query({ maxSeats: '1' }).set(headersFor(admin));
      const baseline = (await preview()).body.data.organisationsOverLimit as number;

      const onSpark = async (members: number) => {
        const tenant = await createTenant();
        tenantIds.push(tenant.id);
        await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'SPARK' } });
        const creator = await createActor('TENANT_ADMIN', tenant.id);
        await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });
        const team: Actor[] = [];
        for (let i = 0; i < members; i++) team.push(await createActor('EVENT_ADMIN', tenant.id));
        return team;
      };
      const over = await onSpark(2);
      const fits = await onSpark(1);
      // Another tier's organisation over the limit isn't counted or locked.
      const elevate = await createTenant();
      tenantIds.push(elevate.id);
      const elevateTeam = [await createActor('EVENT_ADMIN', elevate.id), await createActor('EVENT_ADMIN', elevate.id), await createActor('EVENT_ADMIN', elevate.id)];

      expect((await preview()).body.data).toMatchObject({ tier: 'SPARK', maxSeats: 1, organisationsOverLimit: baseline + 1 });

      const saved = await request(app).put('/api/subscription-tiers/SPARK').set(headersFor(admin)).send({ maxSeats: 1 });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      for (const m of over) expect((await userRow(m.id)).lockedAt).not.toBeNull();
      expect((await userRow(fits[0]!.id)).lockedAt).toBeNull();
      for (const m of elevateTeam) expect((await userRow(m.id)).lockedAt).toBeNull();
      expect((await preview()).body.data.organisationsOverLimit).toBe(0);
    } finally {
      await restore();
    }
  }, 120_000);
});

describe('where a plan changes', () => {
  it('assigning a custom tier with fewer seats applies the rule, recorded against the super admin', async () => {
    const tenant = await createTenant();
    tenantIds.push(tenant.id);
    const creator = await createActor('TENANT_ADMIN', tenant.id);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });
    const team = [await createActor('EVENT_ADMIN', tenant.id), await createActor('EVENT_ADMIN', tenant.id)];
    const tier = await createCustomTier({ maxSeats: 1 });
    customTierIds.push(tier.id);
    const admin = await superAdmin();

    const res = await request(app).put(`/api/admin/tenants/${tenant.id}/custom-tier`).set(headersFor(admin)).send({ customTierId: tier.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const m of team) expect((await userRow(m.id)).lockedAt).not.toBeNull();
    expect(await prisma.adminAuditEntry.count({ where: { tenantId: tenant.id, action: 'TEAM_LOCKED_SEAT_DROP', actorUserId: admin.id } })).toBe(1);
  }, 60_000);

  it('taking a custom tier off, back onto a plan with fewer seats, applies the rule', async () => {
    const restore = await saveTierConfigs(['SPARK']);
    try {
      await writeTierConfig('SPARK', { maxSeats: 1 });
      const { tenantId } = await setup(null);
      await prisma.tenant.update({ where: { id: tenantId }, data: { subscriptionTier: 'SPARK' } });
      const team = [await createActor('EVENT_ADMIN', tenantId), await createActor('EVENT_ADMIN', tenantId)];
      const admin = await superAdmin();
      const res = await request(app).delete(`/api/admin/tenants/${tenantId}/custom-tier`).set(headersFor(admin));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      for (const m of team) expect((await userRow(m.id)).lockedAt).not.toBeNull();
    } finally {
      await restore();
    }
  }, 60_000);

  it('the hourly job locks an organisation whose plan changed with nothing to say so, once', async () => {
    const { tenantId, tierId } = await setup(null);
    const ea = await createActor('EVENT_ADMIN', tenantId);
    const other = await createActor('EVENT_ADMIN', tenantId);
    await setLimit(tierId, 1);

    const first = await paymentMaintenanceService.runHourly({ tenantIds: [tenantId] });
    expect(first.seats).toEqual({ organisationsLocked: 1, membersLocked: 2 });
    for (const id of [ea.id, other.id]) expect((await userRow(id)).lockedAt).not.toBeNull();
    const second = await paymentMaintenanceService.runHourly({ tenantIds: [tenantId] });
    expect(second.seats).toEqual({ organisationsLocked: 0, membersLocked: 0 });
  }, 60_000);

  it('settling a cancelled plan that has ended onto Free applies the rule once settled', async () => {
    const restore = await saveTierConfigs(['FREE']);
    try {
      await writeTierConfig('FREE', { maxSeats: 1 });
      const tenant = await createTenant();
      tenantIds.push(tenant.id);
      await prisma.tenant.update({
        where: { id: tenant.id },
        data: { subscriptionTier: 'CELEBRATE', subscriptionCancelAtPeriodEnd: true, subscriptionCurrentPeriodEnd: new Date(Date.now() - DAY_MS) },
      });
      const creator = await createActor('TENANT_ADMIN', tenant.id);
      await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });
      const team = [await createActor('EVENT_ADMIN', tenant.id), await createActor('EVENT_ADMIN', tenant.id)];

      expect(await subscriptionService.settleIfEnded(tenant.id, 'ENDED')).toBe(true);
      expect((await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } })).subscriptionTier).toBe('FREE');
      for (const m of team) expect((await userRow(m.id)).lockedAt).not.toBeNull();
      expect((await userRow(creator.id)).lockedAt).toBeNull();
    } finally {
      await restore();
    }
  }, 60_000);

  it("the hourly job: an organisation on a standard tier whose seat limit was written with nothing to say so", async () => {
    const restore = await saveTierConfigs(['SPARK']);
    try {
      await writeTierConfig('SPARK', {});
      const tenant = await createTenant();
      tenantIds.push(tenant.id);
      await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'SPARK' } });
      const creator = await createActor('TENANT_ADMIN', tenant.id);
      await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creator.id } });
      const team = [await createActor('EVENT_ADMIN', tenant.id), await createActor('EVENT_ADMIN', tenant.id)];
      await prisma.subscriptionTierConfig.update({ where: { tier: 'SPARK' }, data: { maxSeats: 1 } });

      const run = await paymentMaintenanceService.runHourly({ tenantIds: [tenant.id] });
      expect(run.seats).toEqual({ organisationsLocked: 1, membersLocked: 2 });
      for (const m of team) expect((await userRow(m.id)).lockedAt).not.toBeNull();
    } finally {
      await restore();
    }
  }, 60_000);

  it('the hourly job: a custom tier whose end date has passed, onto a plan with fewer seats', async () => {
    const restore = await saveTierConfigs(['SPARK']);
    try {
      await writeTierConfig('SPARK', { maxSeats: 0 });
      const { tenantId, tierId } = await setup(null);
      await prisma.tenant.update({ where: { id: tenantId }, data: { subscriptionTier: 'SPARK' } });
      await onCustomTier(tenantId, tierId, new Date(Date.now() - 60_000));
      const ea = await createActor('EVENT_ADMIN', tenantId);
      await paymentMaintenanceService.runHourly({ tenantIds: [tenantId] });
      expect((await userRow(ea.id)).lockedAt).not.toBeNull();
    } finally {
      await restore();
    }
  }, 60_000);
});
