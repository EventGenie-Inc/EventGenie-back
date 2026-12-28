import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createActor, installFirebaseMock, assign, type Actor } from '../helpers/team.js';
import { createOrganisation, createCalendarEvent, calendar } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { activityOfEvent, cleanUp, createVendor, del, feed, feedIds, get, makeActivity, post, prisma, put, usePlans } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84: WHO SEES AND WHO MANAGES AN ACTIVITY
//
//  One organisation with an activity of every sort, read by every sort of
//  person, on the feed and the detail alike; then who may change what, and
//  who may be given access to its money (activity-budget-access.test.ts has
//  the money itself).
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;

let admin: Actor;
let locked: Actor;
let unlocked: Actor;
let vendorAdmin: Actor;
let otherVendorAdmin: Actor;
let member: Actor;
let nobody: Actor;
let secondAdmin: Actor;
let outsider: Actor;
let ownSuperAdmin: Actor;
let spaceId: string;
let otherSpaceId: string;
let mineId: string;
let notMineId: string;

type Name = 'eventMine' | 'eventNotMine' | 'org' | 'vendor' | 'vendorLinked' | 'linkedNotMine' | 'byUnlocked';
const ids = {} as Record<Name, string>;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  admin = org.admin;
  outsider = (await createOrganisation(tenantIds)).admin;
  locked = await createActor('EVENT_ADMIN', org.tenantId);
  unlocked = await createActor('EVENT_ADMIN', org.tenantId);
  member = await createActor('EVENT_VENDOR', org.tenantId);
  nobody = await createActor('EVENT_VENDOR', org.tenantId);
  secondAdmin = await createActor('TENANT_ADMIN', org.tenantId);
  ownSuperAdmin = await createActor('SUPER_ADMIN', org.tenantId);
  const vendor = await createVendor(org.tenantId, admin.id, 'Sound Co');
  const other = await createVendor(org.tenantId, admin.id, 'Light Co');
  [spaceId, vendorAdmin, otherSpaceId, otherVendorAdmin] = [vendor.space.id, vendor.vendorAdmin, other.space.id, other.vendorAdmin];

  // The locked event admin made both events, and is assigned to one.
  const mine = await createCalendarEvent(org.tenantId, locked.id, [{ date: '2027-03-10' }], { name: 'Mine' });
  const notMine = await createCalendarEvent(org.tenantId, locked.id, [{ date: '2027-03-11' }], { name: 'Not mine' });
  [mineId, notMineId] = [mine.id, notMine.id];
  for (const id of [mineId, notMineId]) await prisma.$transaction((tx) => syncEventActivity(tx, id, admin.id));
  await assign(org.tenantId, locked.id, mineId, admin.id);

  ids.eventMine = (await activityOfEvent(mineId)).id;
  ids.eventNotMine = (await activityOfEvent(notMineId)).id;
  ids.org = await makeActivity(admin);
  ids.vendor = await makeActivity(vendorAdmin, { vendorSpaceId: spaceId });
  ids.vendorLinked = await makeActivity(admin, { title: 'Vendor setup for Mine', vendorSpaceId: spaceId, linkedEventId: mineId });
  ids.linkedNotMine = await makeActivity(admin, { linkedEventId: notMineId });
  ids.byUnlocked = await makeActivity(unlocked);
  for (const name of ['org', 'eventMine'] as const) {
    expect((await post(admin, `/api/activities/${ids[name]}/members`, { userId: member.id, roleNote: 'Rigging' })).status).toBe(201);
  }
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const everything: Name[] = ['eventMine', 'eventNotMine', 'org', 'vendor', 'vendorLinked', 'linkedNotMine', 'byUnlocked'];
const EVENT_NAMES: Name[] = ['eventMine', 'eventNotMine'];

// [who, what they see, what of it they manage]
const matrix: [string, () => Actor, Name[], Name[]][] = [
  ['a tenant admin', () => admin, everything, everything],
  ['a super admin of the organisation', () => ownSuperAdmin, everything, everything],
  // Not eventNotMine, though they created that event.
  ['a locked event admin', () => locked, ['eventMine', 'vendorLinked'], ['eventMine', 'vendorLinked']],
  ['an unlocked event admin (and creator)', () => unlocked, ['eventMine', 'eventNotMine', 'vendorLinked', 'linkedNotMine', 'byUnlocked'], ['eventMine', 'eventNotMine', 'vendorLinked', 'linkedNotMine', 'byUnlocked']],
  ['a vendor admin', () => vendorAdmin, ['vendor', 'vendorLinked'], ['vendor', 'vendorLinked']],
  ["another vendor's admin", () => otherVendorAdmin, [], []],
  ['a member', () => member, ['org', 'eventMine'], []],
  ['a colleague with nothing to do with any', () => nobody, [], []],
  ["another organisation's admin", () => outsider, [], []],
];

describe.each(matrix)('%s', (_who, actorOf, sees, manages) => {
  it('sees exactly theirs in the feed, each marked as theirs to manage or not', async () => {
    const res = await feed(actorOf());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const seen = res.body.data as { id: string; canManage: boolean; canEdit: boolean }[];
    expect(seen.map((a) => a.id).sort()).toEqual(sees.map((n) => ids[n]).sort());
    expect(seen.filter((a) => a.canManage).map((a) => a.id).sort()).toEqual(manages.map((n) => ids[n]).sort());
    expect(seen.filter((a) => a.canEdit).map((a) => a.id).sort()).toEqual(manages.filter((n) => !EVENT_NAMES.includes(n)).map((n) => ids[n]).sort());
  });

  it('opens exactly those; the rest are a 404', async () => {
    for (const name of everything) {
      const res = await get(actorOf(), `/api/activities/${ids[name]}`);
      expect(res.status, name).toBe(sees.includes(name) ? 200 : 404);
      if (res.status === 200) {
        expect(res.body.data.permissions, name).toMatchObject({
          canManage: manages.includes(name),
          canManageMembers: manages.includes(name),
          canEdit: manages.includes(name) && !EVENT_NAMES.includes(name),
        });
      }
    }
  });

  it('changes only what they manage: 403 where they only see, 404 where they don\'t, 409 for an event\'s own', async () => {
    for (const name of everything) {
      const expected = !sees.includes(name) ? 404 : !manages.includes(name) ? 403 : EVENT_NAMES.includes(name) ? 409 : 200;
      const path = `/api/activities/${ids[name]}`;
      expect((await put(actorOf(), path, { color: 'BLUE' })).status, `edit ${name}`).toBe(expected);
      expect((await put(actorOf(), `${path}/status`, { status: 'PLANNED' })).status, `status ${name}`).toBe(expected);
      if (expected !== 200) expect((await del(actorOf(), path)).status, `delete ${name}`).toBe(expected);
      const added = await post(actorOf(), `${path}/members`, { userId: secondAdmin.id });
      expect(added.status, `member ${name}`).toBe(expected === 200 || expected === 409 ? 201 : expected);
      if (added.status === 201) expect((await del(admin, `${path}/members/${secondAdmin.id}`)).status).toBe(200);
      expect((await get(actorOf(), `${path}/member-options`)).status, `options ${name}`).toBe(expected === 409 ? 200 : expected);
    }
    const linked = await prisma.activity.findUniqueOrThrow({ where: { id: ids.vendorLinked } });
    expect(linked).toMatchObject({ vendorSpaceId: spaceId, linkedEventId: mineId, isArchived: false });
  }, 60_000);
});

describe('what each is shown', () => {
  it("a vendor admin gets the linked event's name, not its status or a way in, and still no events", async () => {
    const res = await get(vendorAdmin, `/api/activities/${ids.vendorLinked}`);
    expect(res.body.data.event).toEqual({ id: mineId, name: 'Mine', status: null, canOpen: false });
    expect(res.body.data.owner).toEqual({ type: 'VENDOR', vendorSpaceId: spaceId, name: 'Sound Co' });
    expect((await get(locked, `/api/activities/${ids.vendorLinked}`)).body.data.event).toEqual({ id: mineId, name: 'Mine', status: 'PUBLISHED', canOpen: true });
    expect((await calendar(vendorAdmin, '2027-03-01', '2027-03-31')).body.data).toEqual([]);
    expect((await get(member, `/api/events/${mineId}`)).status).toBe(403);
  });

  it('a vendor admin taken off the vendor, or whose vendor is archived, no longer sees its activities', async () => {
    const { tenantId } = await prisma.vendorSpace.findUniqueOrThrow({ where: { id: spaceId } });
    const temp = await createVendor(tenantId!, admin.id, 'Short lived');
    const id = await makeActivity(admin, { vendorSpaceId: temp.space.id });
    expect(await feedIds(temp.vendorAdmin)).toEqual([id]);
    await prisma.vendorSpace.update({ where: { id: temp.space.id }, data: { isArchived: true } });
    expect(await feedIds(temp.vendorAdmin)).toEqual([]);
    await prisma.vendorSpace.update({ where: { id: temp.space.id }, data: { isArchived: false } });
    await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: temp.space.id } });
    expect(await feedIds(temp.vendorAdmin)).toEqual([]);
    expect((await get(temp.vendorAdmin, `/api/activities/${id}`)).status).toBe(404);
    expect((await del(admin, `/api/activities/${id}`)).status).toBe(200);
    // Off the team, so later tests know everyone in the organisation.
    await prisma.user.update({ where: { id: temp.vendorAdmin.id }, data: { isArchived: true } });
  });

  it('someone added is shown by name, and a removed colleague is not', async () => {
    const res = await get(admin, `/api/activities/${ids.org}`);
    expect(res.body.data.members).toMatchObject([{ userId: member.id, name: member.username, role: 'EVENT_VENDOR', roleNote: 'Rigging' }]);
    await prisma.user.update({ where: { id: member.id }, data: { isArchived: true } });
    try {
      expect((await get(admin, `/api/activities/${ids.org}`)).body.data.members).toEqual([]);
    } finally {
      await prisma.user.update({ where: { id: member.id }, data: { isArchived: false } });
    }
  });
});

describe('whom each may add: the options, and the same rule on the add', () => {
  let lightLinkedToNotMine: string;
  beforeAll(async () => {
    installFirebaseMock();
    // Light Co works on the event the locked event admin isn't assigned to;
    // Sound Co (vendorLinked) on the one they are.
    lightLinkedToNotMine = await makeActivity(admin, { vendorSpaceId: otherSpaceId, linkedEventId: notMineId, days: [{ date: '2027-06-20', allDay: true }] });
  });
  afterAll(async () => {
    installFirebaseMock();
    await del(admin, `/api/activities/${lightLinkedToNotMine}`);
  });

  // Everyone in the organisation (`member` and `nobody` have no vendor).
  const people = () => ({ admin, secondAdmin, ownSuperAdmin, locked, unlocked, vendorAdmin, otherVendorAdmin, member, nobody });
  type Person = keyof ReturnType<typeof people>;

  it.each<[string, () => Actor, Person[]]>([
    ['a tenant admin: everyone', () => admin, ['admin', 'secondAdmin', 'ownSuperAdmin', 'locked', 'unlocked', 'vendorAdmin', 'otherVendorAdmin', 'member', 'nobody']],
    ["a locked event admin: admins, event admins, and the vendors on their own events", () => locked, ['admin', 'secondAdmin', 'locked', 'unlocked', 'vendorAdmin']],
    ["an unlocked event admin: the vendors on any event too", () => unlocked, ['admin', 'secondAdmin', 'locked', 'unlocked', 'vendorAdmin', 'otherVendorAdmin']],
    ["a vendor admin: tenant admins and their own vendor's people", () => vendorAdmin, ['admin', 'secondAdmin', 'vendorAdmin']],
  ])('%s', async (_who, actorOf, allowed) => {
    const path = `/api/activities/${ids.vendorLinked}`;
    const res = await get(actorOf(), `${path}/member-options`);
    expect(res.status).toBe(200);
    const everyone = people();
    expect((res.body.data as { userId: string }[]).map((o) => o.userId).sort()).toEqual(allowed.map((p) => everyone[p].id).sort());
    // Name and role, never an email.
    for (const option of res.body.data as object[]) expect(Object.keys(option).sort()).toEqual(['name', 'role', 'userId']);
    expect(JSON.stringify(res.body)).not.toContain('@');

    for (const [name, person] of Object.entries(everyone) as [Person, Actor][]) {
      const added = await post(actorOf(), `${path}/members`, { userId: person.id });
      expect(added.status, `add ${name}`).toBe(allowed.includes(name) ? 201 : 404);
      expect(await prisma.activityMember.count({ where: { activityId: ids.vendorLinked, userId: person.id } }), name).toBe(allowed.includes(name) ? 1 : 0);
      if (added.status === 201) expect((await del(admin, `${path}/members/${person.id}`)).status).toBe(200);
    }
  }, 60_000);

  it("a vendor's people stop being an event admin's to add once its linked activity is deleted", async () => {
    const id = await makeActivity(unlocked, { days: [{ date: '2027-06-21', allDay: true }] });
    const offered = async () => ((await get(unlocked, `/api/activities/${id}/member-options`)).body.data as { userId: string }[]).some((o) => o.userId === otherVendorAdmin.id);
    expect(await offered()).toBe(true);
    await del(admin, `/api/activities/${lightLinkedToNotMine}`);
    expect(await offered()).toBe(false);
    expect((await post(unlocked, `/api/activities/${id}/members`, { userId: otherVendorAdmin.id })).status).toBe(404);
    await post(admin, `/api/activities/${lightLinkedToNotMine}/restore`);
  });
});

describe('owners and links', () => {
  it('a vendor admin makes activities for their own vendors only, never the organisation, and links no event', async () => {
    const body = { title: 'X', days: [{ date: '2027-06-01', allDay: true }] };
    expect((await post(vendorAdmin, '/api/activities', body)).status).toBe(422);
    expect((await post(vendorAdmin, '/api/activities', { ...body, vendorSpaceId: otherSpaceId })).status).toBe(404);
    expect((await post(vendorAdmin, '/api/activities', { ...body, vendorSpaceId: spaceId, linkedEventId: mineId })).status).toBe(404);
    // Nor do they move one, or change the link an admin made.
    expect((await put(vendorAdmin, `/api/activities/${ids.vendor}`, { vendorSpaceId: null })).status).toBe(422);
    expect((await put(vendorAdmin, `/api/activities/${ids.vendorLinked}`, { linkedEventId: null })).status).toBe(403);
  });

  it('an event admin makes them for the organisation, linked only to their own events', async () => {
    const body = { title: 'X', days: [{ date: '2027-06-01', allDay: true }] };
    expect((await post(locked, '/api/activities', { ...body, vendorSpaceId: spaceId })).status).toBe(404);
    expect((await post(locked, '/api/activities', { ...body, linkedEventId: notMineId })).status).toBe(404);
    expect((await put(locked, `/api/activities/${ids.vendorLinked}`, { vendorSpaceId: null })).status).toBe(403);
    expect((await put(locked, `/api/activities/${ids.vendorLinked}`, { linkedEventId: notMineId })).status).toBe(404);
    expect((await post(locked, '/api/activities', { ...body, linkedEventId: mineId })).status).toBe(201);
  });

  it("nothing of another organisation's can be named", async () => {
    const body = { title: 'X', days: [{ date: '2027-06-01', allDay: true }] };
    expect((await post(outsider, '/api/activities', { ...body, vendorSpaceId: spaceId })).status).toBe(404);
    expect((await post(outsider, '/api/activities', { ...body, linkedEventId: mineId })).status).toBe(404);
    expect((await post(admin, `/api/activities/${ids.org}/members`, { userId: outsider.id })).status).toBe(404);
  });
});

describe('money access', () => {
  const canSeeMoney = async (actor: Actor, id: string) => (await get(actor, `/api/activities/${id}`)).body.data.permissions.canSeeMoney as boolean;

  it('tenant admins all of it, vendor admins their vendors\', an event admin only once granted, a member never', async () => {
    const path = `/api/activities/${ids.vendorLinked}`;
    expect(await canSeeMoney(admin, ids.vendorLinked)).toBe(true);
    expect(await canSeeMoney(vendorAdmin, ids.vendorLinked)).toBe(true);
    expect(await canSeeMoney(member, ids.org)).toBe(false);
    expect(await canSeeMoney(locked, ids.vendorLinked)).toBe(false);

    const before = (await get(locked, path)).body.data;
    expect((await put(admin, `${path}/money-access/${locked.id}`)).status).toBe(200);
    expect((await put(admin, `${path}/money-access/${locked.id}`)).status).toBe(200);
    expect(await prisma.activityMoneyAccess.count({ where: { activityId: ids.vendorLinked } })).toBe(1);
    // All it changes for them is the flag and the money; nobody but an admin
    // is told who has it.
    const after = (await get(locked, path)).body.data;
    expect(after).toEqual({
      ...before,
      permissions: { ...before.permissions, canSeeMoney: true },
      budgetSummary: { plannedTotal: null, paidOut: 0, paidIn: 0, balance: 0 },
      updatedAt: after.updatedAt,
    });
    expect(after).not.toHaveProperty('moneyAccess');
    expect((await get(vendorAdmin, path)).body.data).not.toHaveProperty('moneyAccess');
    expect((await get(admin, path)).body.data.moneyAccess).toMatchObject([{ userId: locked.id, name: locked.username }]);
    // On this activity alone.
    expect(await canSeeMoney(locked, ids.eventMine)).toBe(false);

    expect((await del(admin, `${path}/money-access/${locked.id}`)).status).toBe(200);
    expect(await canSeeMoney(locked, ids.vendorLinked)).toBe(false);
  });

  it('only a tenant admin grants it, and only to an event admin who manages the activity', async () => {
    const path = `/api/activities/${ids.vendorLinked}/money-access`;
    for (const actor of [locked, vendorAdmin]) expect((await put(actor, `${path}/${unlocked.id}`)).status).toBe(403);
    expect((await put(admin, `${path}/${vendorAdmin.id}`)).body.code).toBe('ACTIVITY_MONEY_ACCESS_NOT_ELIGIBLE');
    expect((await put(admin, `${path}/${outsider.id}`)).status).toBe(404);
    // Not an event of theirs.
    expect((await put(admin, `/api/activities/${ids.linkedNotMine}/money-access/${locked.id}`)).status).toBe(422);
  });

  it('stops counting when they stop managing the activity', async () => {
    const path = `/api/activities/${ids.linkedNotMine}`;
    expect((await put(admin, `${path}/money-access/${unlocked.id}`)).status).toBe(200);
    expect((await post(admin, `${path}/members`, { userId: unlocked.id })).status).toBe(201);
    expect(await canSeeMoney(unlocked, ids.linkedNotMine)).toBe(true);
    // Locked to another event: still a member, no longer an admin of it.
    await assign(tenantIds[0]!, unlocked.id, mineId, admin.id);
    try {
      expect(await canSeeMoney(unlocked, ids.linkedNotMine)).toBe(false);
    } finally {
      await prisma.eventAssignment.deleteMany({ where: { userId: unlocked.id } });
    }
  });
});

describe('the plan and the switch', () => {
  it('without eventCalendarEnabled, every route is 403 for every role; with the feature off, 404', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const body = { title: 'X', days: [{ date: '2027-06-01', allDay: true }] };
    for (const role of ['TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'] as const) {
      const actor = await createActor(role, free.tenantId);
      for (const res of [
        await feed(actor),
        await get(actor, `/api/activities/${ids.org}`),
        await post(actor, '/api/activities', body),
        await put(actor, `/api/activities/${ids.org}`, body),
        await del(actor, `/api/activities/${ids.org}`),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');
      }
    }
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect((await feed(admin)).status).toBe(404);
      expect((await get(admin, `/api/activities/${ids.org}`)).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);
});
