import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { PlatformRole } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, assign, deleteTenantsDeep, headersFor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createOrganisation, createCalendarEvent, calendar, prisma } from '../event-calendar/helpers.js';
import { CALENDAR_ROLES, resolveCalendarScope } from '../../src/modules/event-calendar/event-calendar-access.util.js';

// ─────────────────────────────────────────
//  Ticket 23, Round 1: VENDOR ADMINS USE THE CALENDAR (Levy, 24 Dec)
//
//  GET /api/events/calendar lets an EVENT_VENDOR in, under the same plan
//  setting (eventCalendarEnabled). Until activities exist (Ticket 24) they
//  see no events: a 200 with [], never their organisation's events, nor
//  another's, nor one they were somehow assigned to. Event admins,
//  tenant admins: unchanged. Who sees what is decided by role in one place
//  (event-calendar-access.util.ts).
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const strayUserIds: string[] = [];
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { eventCalendarEnabled: false });
  await writeTierConfig('CELEBRATE', { eventCalendarEnabled: true });
  await writeTierConfig('ELEVATE', { eventCalendarEnabled: true });
}, 60_000);

afterAll(async () => {
  await prisma.eventAssignment.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: { in: strayUserIds } } });
  if (strayUserIds.length) await prisma.user.deleteMany({ where: { id: { in: strayUserIds } } });
  await deleteTenantsDeep(tenantIds);
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
});

const ids = (res: request.Response): string[] => (res.body.data as { id: string }[]).map((e) => e.id);

describe('a vendor admin on the Calendar', () => {
  it("is let in and sees no events: their organisation's, another's, not one", async () => {
    const org = await createOrganisation(tenantIds);
    const other = await createOrganisation(tenantIds);
    const vendorAdmin = await createActor('EVENT_VENDOR', org.tenantId);
    const ours = await createCalendarEvent(org.tenantId, org.admin.id, [{ date: '2027-03-10' }]);
    const draft = await createCalendarEvent(org.tenantId, org.admin.id, [{ date: '2027-03-11' }], { status: 'DRAFT' });
    await createCalendarEvent(other.tenantId, other.admin.id, [{ date: '2027-03-12' }]);

    const res = await calendar(vendorAdmin, '2027-03-01', '2027-03-31');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: 'ok', data: [] });

    // The same organisation's admin sees its events: they are there to leak.
    expect(ids(await calendar(org.admin, '2027-03-01', '2027-03-31'))).toEqual([ours.id, draft.id]);
  }, 60_000);

  it('sees none even with an assignment row written straight to the table (the role decides, not the lock)', async () => {
    const org = await createOrganisation(tenantIds);
    const vendorAdmin = await createActor('EVENT_VENDOR', org.tenantId);
    const event = await createCalendarEvent(org.tenantId, org.admin.id, [{ date: '2027-03-10' }]);
    await assign(org.tenantId, vendorAdmin.id, event.id, org.admin.id);

    const res = await calendar(vendorAdmin, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  }, 60_000);

  it('a vendor admin linked to vendor spaces sees none either', async () => {
    const org = await createOrganisation(tenantIds);
    const vendorAdmin = await createActor('EVENT_VENDOR', org.tenantId);
    const space = await prisma.vendorSpace.create({
      data: { tenantId: org.tenantId, name: 'T23 space', email: 'caltest@test.invalid', latitude: -33.9, longitude: 18.4, createdBy: org.admin.id, updatedBy: org.admin.id },
    });
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: space.id, userId: vendorAdmin.id, createdBy: org.admin.id } });
    await createCalendarEvent(org.tenantId, org.admin.id, [{ date: '2027-03-10' }]);
    try {
      const res = await calendar(vendorAdmin, '2027-03-01', '2027-03-31');
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    } finally {
      await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: space.id } });
      await prisma.vendorSpace.delete({ where: { id: space.id } });
    }
  }, 60_000);

  it('is plan-gated like everyone: without eventCalendarEnabled, 403 EVENT_CALENDAR_NOT_ON_PLAN', async () => {
    const org = await createOrganisation(tenantIds, 'FREE');
    const vendorAdmin = await createActor('EVENT_VENDOR', org.tenantId);
    const res = await calendar(vendorAdmin, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');

    // A plan with it: let in.
    const celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
    const allowed = await createActor('EVENT_VENDOR', celebrate.tenantId);
    expect((await calendar(allowed, '2027-03-01', '2027-03-31')).status).toBe(200);
  }, 60_000);

  it('the same range rules (400, 422) and the feature switch (404) as everyone', async () => {
    const org = await createOrganisation(tenantIds);
    const vendorAdmin = await createActor('EVENT_VENDOR', org.tenantId);
    expect((await calendar(vendorAdmin, '2027-03-10', '2027-03-01')).body.code).toBe('EVENT_CALENDAR_RANGE_INVALID');
    expect((await calendar(vendorAdmin, '2027-01-01', '2027-12-31')).body.code).toBe('EVENT_CALENDAR_RANGE_TOO_LONG');
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect((await calendar(vendorAdmin, '2027-03-01', '2027-03-31')).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it('a vendor with no organisation is refused with its code, as a super admin without one', async () => {
    const platformVendor = await createActor('EVENT_VENDOR', null);
    strayUserIds.push(platformVendor.id);
    const res = await calendar(platformVendor, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EVENT_CALENDAR_NO_ORGANISATION');
  }, 30_000);

  it("/api/tenants/me gives a vendor admin the organisation's eventCalendarEnabled (the frontend's menu)", async () => {
    const on = await createOrganisation(tenantIds);
    const off = await createOrganisation(tenantIds, 'FREE');
    const vendorOn = await createActor('EVENT_VENDOR', on.tenantId);
    const vendorOff = await createActor('EVENT_VENDOR', off.tenantId);
    const me = (actor: typeof vendorOn) => request(app).get('/api/tenants/me').set(headersFor(actor));
    expect((await me(vendorOn)).body.data.planSettings.eventCalendarEnabled).toBe(true);
    expect((await me(vendorOff)).body.data.planSettings.eventCalendarEnabled).toBe(false);
  }, 60_000);
});

describe('event admins and tenant admins are unchanged', () => {
  it('a locked event admin sees only their events, an unlocked one and the tenant admin all; a vendor admin beside them none', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const mine = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10' }]);
    const notMine = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-11' }]);
    const locked = await createActor('EVENT_ADMIN', tenantId);
    await assign(tenantId, locked.id, mine.id, admin.id);
    const unlocked = await createActor('EVENT_ADMIN', tenantId);
    const vendorAdmin = await createActor('EVENT_VENDOR', tenantId);

    expect(ids(await calendar(locked, '2027-03-01', '2027-03-31'))).toEqual([mine.id]);
    expect(ids(await calendar(unlocked, '2027-03-01', '2027-03-31'))).toEqual([mine.id, notMine.id]);
    expect(ids(await calendar(admin, '2027-03-01', '2027-03-31'))).toEqual([mine.id, notMine.id]);
    expect(ids(await calendar(vendorAdmin, '2027-03-01', '2027-03-31'))).toEqual([]);
  }, 60_000);

  it('an event admin is still plan-gated', async () => {
    const { tenantId } = await createOrganisation(tenantIds, 'FREE');
    const member = await createActor('EVENT_ADMIN', tenantId);
    const res = await calendar(member, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');
  }, 30_000);
});

describe('who sees what, in one place (event-calendar-access.util.ts)', () => {
  it('every role is a Calendar role, and each has a scope: events for admins and event admins, none for a vendor admin', async () => {
    expect([...CALENDAR_ROLES].sort()).toEqual(Object.values(PlatformRole).sort());
    const { tenantId, admin } = await createOrganisation(tenantIds);
    expect((await resolveCalendarScope('EVENT_VENDOR', tenantId, admin.id)).events).toEqual({ kind: 'NONE' });
    expect((await resolveCalendarScope('TENANT_ADMIN', tenantId, admin.id)).events).toEqual({ kind: 'EVENTS', tenantId, eventIds: undefined });
    expect((await resolveCalendarScope('SUPER_ADMIN', tenantId, admin.id)).events).toEqual({ kind: 'EVENTS', tenantId, eventIds: undefined });
  }, 30_000);
});
