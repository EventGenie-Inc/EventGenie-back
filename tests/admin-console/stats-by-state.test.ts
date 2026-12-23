import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';
import app from '../../src/app.js';
import { createTenant, createActor, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';

// ─────────────────────────────────────────
//  Ticket 16, Round 6: THE DASHBOARD'S NEW COUNTS (GET /api/admin/stats).
//  Guests by their event's state, and vendor spaces by state, each the
//  same number its list gives on the same data: the events list's status
//  filter with each event's guest list total, and the vendors list's state
//  filter. Counted as a difference around this file's own rows (files run
//  one at a time), and the totals add up across the whole database.
// ─────────────────────────────────────────

const run = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const templateIds: string[] = [];
let superAdmin: Actor;
let tenantId: string;

const STATES = ['DRAFT', 'LIVE', 'FINISHED', 'CANCELLED', 'ARCHIVED'] as const;
const get = (path: string) => request(app).get(path).set(headersFor(superAdmin));
const stats = async () => {
  const res = await get('/api/admin/stats');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};

beforeEach(() => installFirebaseMock());

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
  installFirebaseMock();
}, 60_000);

afterAll(async () => {
  await prisma.guest.updateMany({ where: { eventId: { in: templateIds } }, data: { hostGuestId: null } });
  await prisma.guest.deleteMany({ where: { eventId: { in: templateIds } } });
  await prisma.eventDay.deleteMany({ where: { eventId: { in: templateIds } } });
  await prisma.event.deleteMany({ where: { id: { in: templateIds } } });
  // The spaces, then the organisation (deleteTenantsDeep).
  await deleteVendorOrgs(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 120_000);

const makeEvent = async (tenant: string, by: string, data: Record<string, unknown>, dayDate?: string) => {
  const event = await prisma.event.create({ data: { tenantId: tenant, createdByUserId: by, name: `Stats ${run}`, createdBy: by, updatedBy: by, ...data } });
  if (dayDate) await prisma.eventDay.create({ data: { eventId: event.id, label: 'Day 1', date: new Date(dayDate), createdBy: by, updatedBy: by } });
  return event.id;
};

const makeGuests = async (eventId: string, n: number, extra: { plusOne?: boolean; archived?: number; awaiting?: number } = {}) => {
  let first: string | null = null;
  for (let i = 0; i < n; i++) {
    const g = await prisma.guest.create({ data: { eventId, firstName: `G${i}`, surname: run } });
    first ??= g.id;
  }
  if (extra.plusOne && first) await prisma.guest.create({ data: { eventId, firstName: 'Plus', surname: run, hostGuestId: first } });
  for (let i = 0; i < (extra.archived ?? 0); i++) await prisma.guest.create({ data: { eventId, firstName: 'Gone', surname: run, isArchived: true } });
  for (let i = 0; i < (extra.awaiting ?? 0); i++) await prisma.guest.create({ data: { eventId, firstName: 'Waits', surname: run, pendingApproval: true } });
};

// What the lists say for this file's organisation: per state, the events
// list's events, each with its guest list's total; and the vendors list.
const fromLists = async () => {
  const guests: Record<string, number> = {};
  for (const status of STATES) {
    const events = await get(`/api/admin/events?tenantId=${tenantId}&status=${status}&pageSize=100`);
    expect(events.status).toBe(200);
    let sum = 0;
    for (const item of events.body.data.items) {
      const list = await get(`/api/admin/events/${item.id}/guests?pageSize=100`);
      expect(list.status).toBe(200);
      sum += list.body.data.total;
    }
    guests[status.toLowerCase()] = sum;
  }
  const vendors: Record<string, number> = {};
  for (const [key, state] of [['total', 'ALL'], ['listed', 'LISTED'], ['hidden', 'HIDDEN'], ['archived', 'ARCHIVED']] as const) {
    const list = await get(`/api/admin/vendors?tenantId=${tenantId}&state=${state}&pageSize=100`);
    expect(list.status).toBe(200);
    vendors[key] = list.body.data.total;
  }
  return { guests, vendors };
};

describe('GET /api/admin/stats: guests by event state, and vendors', () => {
  it('each count is the matching list filter on the same data; the old fields stay; the totals add up', async () => {
    const before = await stats();

    const tenant = await createTenant(`Stats ${run}`);
    tenantId = tenant.id;
    tenantIds.push(tenantId);
    const admin = await createActor('TENANT_ADMIN', tenantId);
    const by = admin.id;

    // Guests on each kind of event: plus-ones count, archived guests don't,
    // registrations awaiting approval do (the guest list's own rule).
    await makeGuests(await makeEvent(tenantId, by, {}), 1, { archived: 1 }); // draft: 1
    await makeGuests(await makeEvent(tenantId, by, { status: 'PUBLISHED' }, '2027-06-01'), 3, { plusOne: true, awaiting: 1 }); // live: 5
    await makeGuests(await makeEvent(tenantId, by, { status: 'PUBLISHED' }), 2); // live, no days: 2
    await makeGuests(await makeEvent(tenantId, by, { status: 'PUBLISHED' }, '2025-01-01'), 4, { archived: 2 }); // finished: 4
    await makeGuests(await makeEvent(tenantId, by, { status: 'CANCELLED' }, '2027-07-01'), 6); // cancelled: 6
    await makeGuests(await makeEvent(tenantId, by, { status: 'PUBLISHED', isArchived: true, archivedAt: new Date() }, '2027-08-01'), 7, { plusOne: true }); // archived: 8

    // A template's guests are never counted.
    const internal = await prisma.tenant.findFirstOrThrow({ where: { isInternal: true } });
    const template = await makeEvent(internal.id, superAdmin.id, { status: 'PUBLISHED' }, '2027-06-02');
    templateIds.push(template);
    await makeGuests(template, 3);

    // Vendor spaces: 2 listed, 1 hidden, 3 archived (one of them hidden too).
    const space = (o: { isActive?: boolean; isArchived?: boolean }) =>
      prisma.vendorSpace.create({
        data: {
          tenantId, name: `Stats ${run}`, email: `s-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4,
          isActive: o.isActive ?? true, isArchived: o.isArchived ?? false, archivedAt: o.isArchived ? new Date() : null, createdBy: by, updatedBy: by,
        },
      });
    for (const o of [{}, {}, { isActive: false }, { isArchived: true }, { isArchived: true }, { isArchived: true, isActive: false }]) await space(o);

    const after = await stats();
    const delta = (group: 'guests' | 'vendors', key: string) =>
      group === 'guests' ? after.guests.byEventState[key] - before.guests.byEventState[key] : after.vendors[key] - before.vendors[key];

    const lists = await fromLists();
    expect(lists.guests).toEqual({ draft: 1, live: 7, finished: 4, cancelled: 6, archived: 8 });
    expect(lists.vendors).toEqual({ total: 6, listed: 2, hidden: 1, archived: 3 });
    for (const status of STATES) {
      const key = status.toLowerCase();
      expect(delta('guests', key), key).toBe(lists.guests[key]);
    }
    for (const key of ['total', 'listed', 'hidden', 'archived']) expect(delta('vendors', key), key).toBe(lists.vendors[key]);

    // The earlier fields, unchanged in meaning.
    expect(after.guests.total - before.guests.total).toBe(26);
    expect(after.events.total - before.events.total).toBe(6);
    expect(Object.keys(after).sort()).toEqual(['events', 'fulfilment', 'guests', 'tenants', 'vendors']);

    // Across the whole database the splits add up to their totals.
    const g = after.guests.byEventState;
    expect(g.draft + g.live + g.finished + g.cancelled + g.archived).toBe(after.guests.total);
    const v = after.vendors;
    expect(v.listed + v.hidden + v.archived).toBe(v.total);
  }, 120_000);
});
