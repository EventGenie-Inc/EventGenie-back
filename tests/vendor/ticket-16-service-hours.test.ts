import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  TICKET 16, ROUND 8: A SERVICE'S HOURS, AND VENDOR ADMINS' SPACES ON THE
//  USERS LIST (Levy, 23 Dec)
//
//  - VendorService.operatingSchedule: a list of { day, open, close }. A day
//    not in the list is closed; an empty list is closed every day; open all
//    day is 00:00 to 23:59; null: not set. Checked on create and edit (at
//    most 7, each day once, MONDAY to SUNDAY; HH:MM 00:00 to 23:59, open
//    before close), saved sorted Monday to Sunday; else 422
//    VENDOR_SCHEDULE_INVALID. null clears it; left out keeps it.
//  - The old free-text operatingDays and operatingHours: ignored when sent,
//    in no response (tenant, discovery and profile, super admin).
//  - GET /api/users (and /api/users/:id): a vendor admin's row carries
//    vendorSpaces (id, name, isArchived) as an event admin's carries its
//    events; every other role's is empty, and their assignments unchanged.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { assign, createActor, createEventWithDay, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let superAdmin: Actor;
let org: VendorOrg;
let restoreTiers: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
  org = await createVendorOrg(tenantIds);
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
});

afterAll(async () => {
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

const as = (actor: Actor) => ({
  get: (path: string) => request(app).get(path).set(headersFor(actor)),
  post: (path: string, body: Record<string, unknown> = {}) => request(app).post(path).set(headersFor(actor)).send(body),
  put: (path: string, body: Record<string, unknown> = {}) => request(app).put(path).set(headersFor(actor)).send(body),
});

const CODE = 'VENDOR_SCHEDULE_INVALID';
const WEEKDAYS = [
  { day: 'MONDAY', open: '08:00', close: '17:00' },
  { day: 'TUESDAY', open: '08:00', close: '17:00' },
  { day: 'WEDNESDAY', open: '08:00', close: '17:00' },
  { day: 'THURSDAY', open: '08:00', close: '17:00' },
  { day: 'FRIDAY', open: '08:00', close: '13:00' },
];

const newService = (spaceId: string, body: Record<string, unknown> = {}) =>
  as(org.admin).post(`/api/vendors/${spaceId}/services`, { name: 'Catering', category: 'CATERING', ...body });

const savedSchedule = async (serviceId: string) =>
  (await prisma.vendorService.findUniqueOrThrow({ where: { id: serviceId }, select: { operatingSchedule: true } })).operatingSchedule;

describe('a valid schedule is saved, sorted Monday to Sunday', () => {
  it('the example: Monday 08:00 to 17:00 and Friday 08:00 to 13:00, sent Friday first', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const res = await newService(space.id, {
      operatingSchedule: [
        { day: 'FRIDAY', open: '08:00', close: '13:00' },
        { day: 'MONDAY', open: '08:00', close: '17:00' },
      ],
    });
    expect(res.status).toBe(201);
    const sorted = [
      { day: 'MONDAY', open: '08:00', close: '17:00' },
      { day: 'FRIDAY', open: '08:00', close: '13:00' },
    ];
    expect(res.body.data.operatingSchedule).toEqual(sorted);
    expect(await savedSchedule(res.body.data.id)).toEqual(sorted);
  });

  it('every day in reverse order comes back Monday to Sunday', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const week = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map((day) => ({ day, open: '09:00', close: '18:30' }));
    const res = await newService(space.id, { operatingSchedule: [...week].reverse() });
    expect(res.status).toBe(201);
    expect(res.body.data.operatingSchedule).toEqual(week);
    // An edit sorts too.
    const edited = await as(org.admin).put(`/api/vendors/${space.id}/services/${res.body.data.id}`, {
      operatingSchedule: [{ day: 'SUNDAY', open: '10:00', close: '14:00' }, { day: 'WEDNESDAY', open: '08:00', close: '12:00' }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data.operatingSchedule.map((e: { day: string }) => e.day)).toEqual(['WEDNESDAY', 'SUNDAY']);
  });

  it('open all day (00:00 to 23:59)', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const res = await newService(space.id, { operatingSchedule: [{ day: 'SATURDAY', open: '00:00', close: '23:59' }] });
    expect(res.status).toBe(201);
    expect(await savedSchedule(res.body.data.id)).toEqual([{ day: 'SATURDAY', open: '00:00', close: '23:59' }]);
  });

  it('an empty list: closed every day (kept as [], not null)', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const res = await newService(space.id, { operatingSchedule: [] });
    expect(res.status).toBe(201);
    expect(res.body.data.operatingSchedule).toEqual([]);
    expect(await savedSchedule(res.body.data.id)).toEqual([]);
  });

  it('left out on create: null (not set); an entry keeps only day, open and close', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const none = await newService(space.id);
    expect(none.status).toBe(201);
    expect(none.body.data.operatingSchedule).toBeNull();
    expect(await savedSchedule(none.body.data.id)).toBeNull();

    const extra = await newService(space.id, { operatingSchedule: [{ day: 'MONDAY', open: '08:00', close: '17:00', note: 'x' }] });
    expect(extra.status).toBe(201);
    expect(await savedSchedule(extra.body.data.id)).toEqual([{ day: 'MONDAY', open: '08:00', close: '17:00' }]);
  });
});

describe('a schedule that is not valid is a 422 and nothing is saved', () => {
  const REFUSALS: [string, unknown, RegExp][] = [
    ['a day that is not a day', [{ day: 'FUNDAY', open: '08:00', close: '17:00' }], /must be one of MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY/],
    ['a day in lower case', [{ day: 'monday', open: '08:00', close: '17:00' }], /must be one of MONDAY/],
    ['a day left out', [{ open: '08:00', close: '17:00' }], /must be one of MONDAY/],
    ['the same day twice', [{ day: 'MONDAY', open: '08:00', close: '12:00' }, { day: 'MONDAY', open: '13:00', close: '17:00' }], /^Monday appears more than once/],
    ['an hour without two digits', [{ day: 'MONDAY', open: '8:00', close: '17:00' }], /^Monday's open time must be a 24-hour time from 00:00 to 23:59/],
    ['24:00', [{ day: 'TUESDAY', open: '08:00', close: '24:00' }], /^Tuesday's close time must be a 24-hour time/],
    ['minute 60', [{ day: 'MONDAY', open: '08:60', close: '17:00' }], /open time must be a 24-hour time/],
    ['a 12-hour time', [{ day: 'MONDAY', open: '08:00', close: '5pm' }], /close time must be a 24-hour time/],
    ['a time that is not text', [{ day: 'MONDAY', open: 800, close: '17:00' }], /open time must be a 24-hour time/],
    ['a time left out', [{ day: 'MONDAY', open: '08:00' }], /close time must be a 24-hour time/],
    ['open after close', [{ day: 'WEDNESDAY', open: '17:00', close: '08:00' }], /^Wednesday's opening time must be before its closing time\.$/],
    ['open equal to close', [{ day: 'MONDAY', open: '09:00', close: '09:00' }], /opening time must be before its closing time/],
    ['past midnight', [{ day: 'SATURDAY', open: '22:00', close: '02:00' }], /opening time must be before its closing time/],
    ['more than 7 entries', [...WEEKDAYS, { day: 'SATURDAY', open: '08:00', close: '12:00' }, { day: 'SUNDAY', open: '08:00', close: '12:00' }, { day: 'MONDAY', open: '18:00', close: '20:00' }], /at most 7 days/],
    ['not a list', 'Monday to Friday', /must be a list of days with opening and closing times, or null/],
    ['an object instead of a list', { day: 'MONDAY', open: '08:00', close: '17:00' }, /must be a list/],
    ['an entry that is not an object', ['MONDAY 08:00-17:00'], /must be an object with day, open and close/],
  ];

  it.each(REFUSALS)('on create: %s', async (_label, schedule, message) => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const res = await newService(space.id, { operatingSchedule: schedule });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(CODE);
    expect(res.body.message).toMatch(message);
    expect(await prisma.vendorService.count({ where: { vendorSpaceId: space.id } })).toBe(0);
  });

  it.each(REFUSALS)('on edit: %s, and the saved hours stay', async (_label, schedule, message) => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const created = await newService(space.id, { name: 'Before', operatingSchedule: WEEKDAYS });
    expect(created.status).toBe(201);
    const res = await as(org.admin).put(`/api/vendors/${space.id}/services/${created.body.data.id}`, { name: 'After', operatingSchedule: schedule });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(CODE);
    expect(res.body.message).toMatch(message);
    const row = await prisma.vendorService.findUniqueOrThrow({ where: { id: created.body.data.id } });
    expect(row.name).toBe('Before');
    expect(row.operatingSchedule).toEqual(WEEKDAYS);
  });
});

describe('editing: null clears the hours, leaving the field out keeps them', () => {
  it('left out keeps them; a new list replaces them; null clears them', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const created = await newService(space.id, { operatingSchedule: WEEKDAYS });
    const id = created.body.data.id as string;
    const put = (body: Record<string, unknown>) => as(org.admin).put(`/api/vendors/${space.id}/services/${id}`, body);

    const kept = await put({ name: 'Renamed' });
    expect(kept.status).toBe(200);
    expect(kept.body.data.operatingSchedule).toEqual(WEEKDAYS);
    expect(await savedSchedule(id)).toEqual(WEEKDAYS);

    const replaced = await put({ operatingSchedule: [{ day: 'SUNDAY', open: '00:00', close: '23:59' }] });
    expect(replaced.status).toBe(200);
    expect(await savedSchedule(id)).toEqual([{ day: 'SUNDAY', open: '00:00', close: '23:59' }]);

    const cleared = await put({ operatingSchedule: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.operatingSchedule).toBeNull();
    // SQL NULL, not a JSON null.
    const [raw] = await prisma.$queryRaw<{ isNull: boolean }[]>`SELECT "operatingSchedule" IS NULL AS "isNull" FROM "VendorService" WHERE "id" = ${id}`;
    expect(raw?.isNull).toBe(true);

    // And left out again: still not set.
    expect((await put({ description: 'Still none' })).body.data.operatingSchedule).toBeNull();
  });
});

describe('the old operatingDays and operatingHours: ignored, and in no response', () => {
  const OLD = ['operatingDays', 'operatingHours'];
  const expectNoOldFields = (body: unknown, where: string) => {
    const text = JSON.stringify(body);
    for (const key of OLD) expect(text, `${where} carries ${key}`).not.toContain(`"${key}"`);
    expect(text, `${where} still shows the old text`).not.toContain('Old free text');
  };

  it('sent on create or edit, they are ignored like any unknown key (no 4xx, nothing written)', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const created = await newService(space.id, { operatingDays: 'Monday to Friday', operatingHours: '08:00 - 17:00' });
    expect(created.status).toBe(201);
    expect(created.body.data.operatingSchedule).toBeNull();
    const id = created.body.data.id as string;
    const edited = await as(org.admin).put(`/api/vendors/${space.id}/services/${id}`, { operatingDays: 'Weekends', operatingHours: '10:00 - 14:00' });
    expect(edited.status).toBe(200);
    const row = await prisma.vendorService.findUniqueOrThrow({ where: { id } });
    expect(row.operatingDays).toBeNull();
    expect(row.operatingHours).toBeNull();
    expect(row.operatingSchedule).toBeNull();
    expectNoOldFields(created.body, 'create');
    expectNoOldFields(edited.body, 'edit');
  });

  it('a service with old text saved (dev data) shows operatingSchedule and never the old fields: tenant, vendor admin, discovery, profile, super admin', async () => {
    const space = await createSpace(org.tenantId, org.admin.id, { name: 'Hours Vendor Listing' });
    const service = await createService(space.id, org.admin.id);
    await prisma.vendorService.update({
      where: { id: service.id },
      data: { operatingDays: 'Old free text days', operatingHours: 'Old free text hours', operatingSchedule: WEEKDAYS },
    });
    const vendor = await createVendor(org.tenantId, [space.id], org.admin.id);

    const reads: [string, Actor, string][] = [
      ['the organisation list', org.admin, '/api/vendors'],
      ['one space', org.admin, `/api/vendors/${space.id}`],
      ['its services', org.admin, `/api/vendors/${space.id}/services`],
      ['one service', org.admin, `/api/vendors/${space.id}/services/${service.id}`],
      ["a vendor admin's spaces", vendor, '/api/vendors/mine'],
      ["a vendor admin's space", vendor, `/api/vendors/${space.id}`],
      ['browse', org.admin, '/api/vendors/browse?q=Hours%20Vendor%20Listing'],
      ['nearby', org.admin, '/api/vendors/nearby?latitude=-33.9&longitude=18.4'],
      ['the public profile', org.admin, `/api/vendors/discover/${space.id}`],
      ["the super admin's space", superAdmin, `/api/admin/vendors/${space.id}`],
      ["the super admin's services", superAdmin, `/api/admin/vendors/${space.id}/services`],
    ];
    for (const [where, actor, path] of reads) {
      const res = await as(actor).get(path);
      expect(res.status, where).toBe(200);
      expectNoOldFields(res.body, where);
      const text = JSON.stringify(res.body);
      expect(text, `${where} carries the schedule`).toContain(JSON.stringify({ operatingSchedule: WEEKDAYS }).slice(1, -1));
    }

    // Reactivating and archiving return the service too.
    const archived = await request(app).delete(`/api/vendors/${space.id}/services/${service.id}`).set(headersFor(org.admin));
    expect(archived.status).toBeLessThan(300);
    expectNoOldFields(archived.body, 'archive');
    const back = await as(org.admin).post(`/api/vendors/${space.id}/services/${service.id}/reactivate`);
    expect(back.status).toBe(200);
    expectNoOldFields(back.body, 'reactivate');
    expect(back.body.data.operatingSchedule).toEqual(WEEKDAYS);
  });
});

describe("GET /api/users: a vendor admin's vendor spaces", () => {
  type Row = { id: string; role: string; assignments: unknown[]; vendorSpaces: unknown[] };
  const rowOf = (rows: Row[], id: string): Row => {
    const row = rows.find((r) => r.id === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  };

  it("each vendor admin's linked spaces (id, name, isArchived), oldest link first; event admins' events and other roles unchanged", async () => {
    const team = await createVendorOrg(tenantIds);
    const other = await createVendorOrg(tenantIds);
    const first = await createSpace(team.tenantId, team.admin.id, { name: 'First Space' });
    const second = await createSpace(team.tenantId, team.admin.id, { name: 'Archived Space', isArchived: true });
    const unlinked = await createSpace(team.tenantId, team.admin.id, { name: 'Nobody Here' });
    const elsewhere = await createSpace(other.tenantId, other.admin.id, { name: 'Other Organisation' });

    const vendor = await createVendor(team.tenantId, [first.id], team.admin.id);
    // Linked later, so listed second.
    await new Promise((r) => setTimeout(r, 5));
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: second.id, userId: vendor.id, createdBy: team.admin.id } });
    // A link to another organisation's space (assign refuses one; written
    // straight) is not shown: the vendor admin rule.
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: elsewhere.id, userId: vendor.id, createdBy: other.admin.id } });
    const unlinkedVendor = await createVendor(team.tenantId, [], team.admin.id);

    const eventAdmin = await createActor('EVENT_ADMIN', team.tenantId);
    const { event } = await createEventWithDay(team.tenantId, team.admin.id, 'Assigned Event');
    await assign(team.tenantId, eventAdmin.id, event.id, team.admin.id);
    // A link left from an earlier vendor role is not shown on another role.
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: unlinked.id, userId: eventAdmin.id, createdBy: team.admin.id } });

    const res = await as(team.admin).get('/api/users');
    expect(res.status).toBe(200);
    const rows = res.body.data as Row[];

    expect(rowOf(rows, vendor.id).vendorSpaces).toEqual([
      { id: first.id, name: 'First Space', isArchived: false },
      { id: second.id, name: 'Archived Space', isArchived: true },
    ]);
    expect(rowOf(rows, vendor.id).assignments).toEqual([]);
    expect(rowOf(rows, unlinkedVendor.id).vendorSpaces).toEqual([]);

    expect(rowOf(rows, eventAdmin.id).assignments).toEqual([{ eventId: event.id, eventName: 'Assigned Event', eventIsArchived: false }]);
    expect(rowOf(rows, eventAdmin.id).vendorSpaces).toEqual([]);
    expect(rowOf(rows, team.admin.id)).toMatchObject({ role: 'TENANT_ADMIN', assignments: [], vendorSpaces: [] });
    // The other organisation's people are not on this list.
    expect(rows.find((r) => r.id === other.admin.id)).toBeUndefined();

    // One member (GET /api/users/:id) is the plain user, as before: neither
    // an event admin's events nor a vendor admin's spaces.
    for (const id of [vendor.id, eventAdmin.id]) {
      const one = await as(team.admin).get(`/api/users/${id}`);
      expect(one.status).toBe(200);
      expect(one.body.data).not.toHaveProperty('assignments');
      expect(one.body.data).not.toHaveProperty('vendorSpaces');
    }

    // Unlinking takes the space off the row.
    await prisma.vendorSpaceUser.deleteMany({ where: { userId: vendor.id, vendorSpaceId: first.id } });
    const after = await as(team.admin).get('/api/users');
    expect(rowOf(after.body.data as Row[], vendor.id).vendorSpaces).toEqual([{ id: second.id, name: 'Archived Space', isArchived: true }]);

    await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: elsewhere.id } });
  });
});
