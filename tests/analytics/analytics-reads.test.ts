import request from 'supertest';
import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import app from '../../src/app.js';
import { assign, createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createSpace, createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';
import { parseDayRange } from '../../src/modules/analytics/analytics-range.util.js';
import { deleteCounts, publicEvent, row } from './helpers.js';

// Ticket 18, Round 5: the signed-in reads, who gets which, and their sums.
// Two organisations with rows in the same days, so a leak would show.

const FROM = '2025-03-01';
const TO = '2025-03-05';
const tenantIds: string[] = [];
let a: VendorOrg;
let b: VendorOrg;
let superAdmin: Actor;
let eventAdmin: Actor; // assigned to eventA1
let freeEventAdmin: Actor; // no assignments: the organisation's events
let vendorAdmin: Actor; // linked to vendorA1
let eventA1: { id: string; name: string };
let eventA2: { id: string; name: string };
let eventB: { id: string; name: string };
let vendorA1: { id: string; name: string };
let vendorA2: { id: string; name: string };
let vendorB: { id: string; name: string };
let platformVendor: { id: string; name: string };

const NONE = { APPEARANCE: 0, VIEW: 0, CLICK_WEBSITE: 0, CLICK_REGISTER: 0, CLICK_TICKETS: 0 };

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
  a = await createVendorOrg(tenantIds);
  b = await createVendorOrg(tenantIds);
  eventA1 = await publicEvent(a.tenantId, a.admin.id, { name: `A1 ${randomUUID()}` });
  eventA2 = await publicEvent(a.tenantId, a.admin.id, { name: `A2 ${randomUUID()}`, isArchived: true });
  eventB = await publicEvent(b.tenantId, b.admin.id);
  vendorA1 = await createSpace(a.tenantId, a.admin.id);
  vendorA2 = await createSpace(a.tenantId, a.admin.id);
  vendorB = await createSpace(b.tenantId, b.admin.id);
  platformVendor = await createSpace(null, superAdmin.id);
  eventAdmin = await createActor('EVENT_ADMIN', a.tenantId);
  await assign(a.tenantId, eventAdmin.id, eventA1.id, a.admin.id);
  freeEventAdmin = await createActor('EVENT_ADMIN', a.tenantId);
  vendorAdmin = await createVendor(a.tenantId, [vendorA1.id], a.admin.id);

  const T = a.tenantId;
  await Promise.all([
    row(T, 'EVENT', eventA1.id, '2025-02-28', 'VIEW', 'EVENT_PAGE', 1000), // the day before
    row(T, 'EVENT', eventA1.id, '2025-03-06', 'VIEW', 'EVENT_PAGE', 1000), // the day after
    row(T, 'EVENT', eventA1.id, FROM, 'VIEW', 'EVENT_PAGE', 5),
    row(T, 'EVENT', eventA1.id, FROM, 'VIEW', 'SHARE_LINK', 2),
    row(T, 'EVENT', eventA1.id, TO, 'VIEW', 'EVENT_PAGE', 1),
    row(T, 'EVENT', eventA1.id, TO, 'APPEARANCE', 'WEBSITE', 40),
    row(T, 'EVENT', eventA1.id, TO, 'CLICK_TICKETS', 'EVENT_PAGE', 3),
    row(T, 'EVENT', eventA2.id, '2025-03-02', 'VIEW', 'EVENT_PAGE', 9),
    row(T, 'VENDOR', vendorA1.id, '2025-03-02', 'APPEARANCE', 'APP_DISCOVERY', 20),
    row(T, 'VENDOR', vendorA1.id, '2025-03-02', 'CLICK_WEBSITE', 'WEBSITE', 4),
    row(T, 'VENDOR', vendorA2.id, '2025-03-03', 'APPEARANCE', 'WEBSITE', 7),
    row(b.tenantId, 'EVENT', eventB.id, '2025-03-02', 'VIEW', 'EVENT_PAGE', 500),
    row(b.tenantId, 'VENDOR', vendorB.id, '2025-03-02', 'VIEW', 'WEBSITE', 600),
    row(null, 'VENDOR', platformVendor.id, '2025-03-02', 'APPEARANCE', 'APP_DISCOVERY', 11),
  ]);
}, 60_000);
afterAll(async () => {
  await deleteCounts(tenantIds);
  await prisma.analyticsDailyCount.deleteMany({ where: { subjectId: platformVendor.id } });
  await prisma.vendorSpace.delete({ where: { id: platformVendor.id } });
  await deleteVendorOrgs(tenantIds);
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 60_000);
beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

const get = (path: string, actor: Actor | null, query: Record<string, string | number> = { from: FROM, to: TO }) => {
  const req = request(app).get(path).query(query);
  return actor ? req.set(headersFor(actor)) : req;
};
const eventPath = (e: { id: string }) => `/api/analytics/events/${e.id}`;
const vendorPath = (v: { id: string }) => `/api/analytics/vendors/${v.id}`;

describe('one event, one vendor', () => {
  it('totals per metric and source, and every day of the range, empty ones too', async () => {
    const res = await get(eventPath(eventA1), a.admin);
    expect(res.status).toBe(200);
    const { days, bySource, ...rest } = res.body.data;
    expect(rest).toEqual({
      subject: { type: 'EVENT', id: eventA1.id, name: eventA1.name },
      from: FROM,
      to: TO,
      totals: { ...NONE, APPEARANCE: 40, VIEW: 8, CLICK_TICKETS: 3 },
    });
    expect(bySource).toEqual({
      WEBSITE: { ...NONE, APPEARANCE: 40 },
      VENDOR_PAGE: NONE,
      EVENT_PAGE: { ...NONE, VIEW: 6, CLICK_TICKETS: 3 },
      SHARE_LINK: { ...NONE, VIEW: 2 },
      APP_DISCOVERY: NONE,
    });
    expect(days.map((d: { date: string }) => d.date)).toEqual([FROM, '2025-03-02', '2025-03-03', '2025-03-04', TO]);
    expect(days[0]).toEqual({ date: FROM, totals: { ...NONE, VIEW: 7 }, bySource: { EVENT_PAGE: { ...NONE, VIEW: 5 }, SHARE_LINK: { ...NONE, VIEW: 2 } } });
    expect(days[1]).toEqual({ date: '2025-03-02', totals: NONE, bySource: {} });
  });

  it('who may read an event: its organisation, those assigned to it, a super admin', async () => {
    const status = async (e: { id: string }, actor: Actor | null) => (await get(eventPath(e), actor)).status;
    expect([await status(eventA1, a.admin), await status(eventA2, a.admin), await status(eventA1, eventAdmin), await status(eventA2, freeEventAdmin), await status(eventB, superAdmin)]).toEqual([200, 200, 200, 200, 200]);
    // Not theirs, or not there: the same 404.
    expect([await status(eventB, a.admin), await status(eventA2, eventAdmin), await status(eventB, freeEventAdmin), await status({ id: 'none' }, a.admin)]).toEqual([404, 404, 404, 404]);
    expect([await status(eventA1, vendorAdmin), await status(eventA1, null)]).toEqual([403, 401]);
  });

  it('who may read a vendor: its organisation, its own vendor admins, a super admin', async () => {
    const status = async (v: { id: string }, actor: Actor | null) => (await get(vendorPath(v), actor)).status;
    const own = await get(vendorPath(vendorA1), vendorAdmin);
    expect(own.body.data).toMatchObject({ subject: { type: 'VENDOR', id: vendorA1.id }, totals: { ...NONE, APPEARANCE: 20, CLICK_WEBSITE: 4 } });
    expect([await status(vendorA2, a.admin), await status(vendorB, superAdmin), await status(platformVendor, superAdmin)]).toEqual([200, 200, 200]);
    expect([await status(vendorB, a.admin), await status(vendorA2, vendorAdmin), await status(vendorB, vendorAdmin), await status(platformVendor, a.admin)]).toEqual([404, 404, 404, 404]);
    expect([await status(vendorA1, eventAdmin), await status(vendorA1, null)]).toEqual([403, 401]);
  });
});

describe("the organisation's summary", () => {
  it('a tenant admin: all of it, the busiest first, and nothing of another organisation', async () => {
    const { data } = (await get('/api/analytics/summary', a.admin)).body;
    expect(data.totals).toEqual({
      events: { ...NONE, APPEARANCE: 40, VIEW: 17, CLICK_TICKETS: 3 },
      vendors: { ...NONE, APPEARANCE: 27, CLICK_WEBSITE: 4 },
    });
    expect(data.bySource.vendors.APP_DISCOVERY).toEqual({ ...NONE, APPEARANCE: 20 });
    expect(data.bySource.events.SHARE_LINK).toEqual({ ...NONE, VIEW: 2 });
    expect(data.topEvents).toEqual([
      { id: eventA2.id, name: eventA2.name, totals: { ...NONE, VIEW: 9 } },
      { id: eventA1.id, name: eventA1.name, totals: { ...NONE, APPEARANCE: 40, VIEW: 8, CLICK_TICKETS: 3 } },
    ]);
    expect(data.topVendors.map((v: { id: string }) => v.id)).toEqual([vendorA1.id, vendorA2.id]);
    expect((await get('/api/analytics/summary', a.admin, { from: FROM, to: TO, top: 1 })).body.data.topEvents).toHaveLength(1);
  });

  it('an event admin: their assigned events (all, with none assigned), no vendors; a vendor admin: their vendors, no events', async () => {
    const read = async (actor: Actor) => {
      const { totals, topEvents, topVendors } = (await get('/api/analytics/summary', actor)).body.data;
      return [totals.events.VIEW, totals.vendors.APPEARANCE, topEvents.map((e: { id: string }) => e.id), topVendors.map((v: { id: string }) => v.id)];
    };
    expect(await read(eventAdmin)).toEqual([8, 0, [eventA1.id], []]);
    expect(await read(freeEventAdmin)).toEqual([17, 0, [eventA2.id, eventA1.id], []]);
    expect(await read(vendorAdmin)).toEqual([0, 20, [], [vendorA1.id]]);
    const unlinked = await createVendor(a.tenantId, [], a.admin.id);
    expect(await read(unlinked)).toEqual([0, 0, [], []]);
  });

  it('no organisation: 403; not signed in: 401', async () => {
    const res = await get('/api/analytics/summary', superAdmin);
    expect([res.status, res.body.code]).toEqual([403, 'ANALYTICS_NO_ORGANISATION']);
    expect((await get('/api/analytics/summary', null)).status).toBe(401);
  });
});

describe('the super admin', () => {
  const admin = (query = {}) => get('/api/admin/analytics', superAdmin, { from: FROM, to: TO, ...query });

  it('every organisation, each with its own totals, a vendor with none included; paged', async () => {
    const { data } = (await admin()).body;
    expect(data.organisations).toMatchObject({ page: 1, pageSize: 25, total: 3 });
    expect(data.organisations.items.map((i: { organisation: { id: string } | null; totals: { events: { VIEW: number }; vendors: { APPEARANCE: number } } }) => [i.organisation?.id ?? null, i.totals.events.VIEW, i.totals.vendors.APPEARANCE])).toEqual([
      [b.tenantId, 500, 0],
      [a.tenantId, 17, 27],
      [null, 0, 11],
    ]);
    expect(data.totals.events.VIEW).toBe(517);
    expect(data.topVendors[0]).toMatchObject({ id: vendorB.id, organisation: { id: b.tenantId } });
    expect(data.topVendors.at(-1)).toMatchObject({ id: vendorA2.id });
    const second = (await admin({ page: 2, pageSize: 2 })).body.data.organisations;
    expect([second.total, second.items.map((i: { organisation: unknown }) => i.organisation)]).toEqual([3, [null]]);
    expect((await admin({ page: 9 })).body.data.organisations).toMatchObject({ total: 3, items: [] });
  });

  it('filters: an organisation, a kind, a source; an unknown value is a 400', async () => {
    const org = (await admin({ tenantId: a.tenantId })).body.data;
    expect([org.totals.events.VIEW, org.totals.vendors.VIEW, org.organisations.total]).toEqual([17, 0, 1]);
    const vendors = (await admin({ subjectType: 'vendor' })).body.data;
    expect([vendors.totals.events, vendors.totals.vendors.VIEW, vendors.topEvents]).toEqual([NONE, 600, []]);
    expect((await admin({ source: 'SHARE_LINK' })).body.data.totals.events).toEqual({ ...NONE, VIEW: 2 });
    for (const bad of [{ source: 'TV' }, { subjectType: 'GUEST' }, { top: 0 }, { top: 21 }, { page: 0 }]) expect((await admin(bad)).status, JSON.stringify(bad)).toBe(400);
  });

  it("hidden from everyone else: the global 404", async () => {
    for (const actor of [a.admin, eventAdmin, vendorAdmin]) {
      const res = await get('/api/admin/analytics', actor);
      expect([res.status, res.body.message]).toEqual([404, 'Route not found']);
    }
    expect((await get('/api/admin/analytics', null)).status).toBe(401);
  });
});

describe('the range', () => {
  it('the last 30 South African days by default, today included', () => {
    const now = new Date('2026-12-26T22:30:00Z'); // the 27th in South Africa
    expect(parseDayRange({}, now)).toEqual({ from: '2026-11-28', to: '2026-12-27' });
    expect(parseDayRange({ to: '2026-03-01' }, now)).toEqual({ from: '2026-01-31', to: '2026-03-01' });
  });

  it('checked on every route: 366 days at most, real dates, in order', async () => {
    const paths: [string, Actor][] = [[eventPath(eventA1), a.admin], [vendorPath(vendorA1), a.admin], ['/api/analytics/summary', a.admin], ['/api/admin/analytics', superAdmin]];
    for (const [path, actor] of paths) {
      const answer = async (query: Record<string, string>) => {
        const res = await get(path, actor, query);
        return [res.status, res.body.code];
      };
      expect(await answer({ from: '2024-01-01', to: '2024-12-31' }), path).toEqual([200, undefined]);
      expect(await answer({ from: '2024-01-01', to: '2025-01-01' }), path).toEqual([422, 'ANALYTICS_RANGE_TOO_LONG']);
      for (const bad of [{ from: '2025-02-30', to: TO }, { from: 'yesterday' }, { from: TO, to: FROM }, { to: '2025-3-5' }]) {
        expect(await answer(bad as Record<string, string>), `${path} ${JSON.stringify(bad)}`).toEqual([400, 'ANALYTICS_RANGE_INVALID']);
      }
    }
  });
});

it('publicWebsite off: the global 404', async () => {
  vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
  expect((await get('/api/analytics/summary', a.admin)).body).toEqual({ status: 'error', message: 'Route not found' });
});
