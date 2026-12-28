import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createActor, installFirebaseMock, assign, type Actor } from '../helpers/team.js';
import { createOrganisation, createCalendarEvent, type DaySpec } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { sastDay } from '../../src/shared/utils/sast-date.util.js';
import { activityOfEvent, cleanUp, createVendor, del, get, makeActivity, post, prisma, put, usePlans } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 1b: WHO AND WHAT MAY BE PICKED
//
//  The options are the save's own rules, so each list is checked against
//  the save: every option in it is accepted, and everything else there is
//  (in the organisation and out of it) is refused.
// ─────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
// The date n days from today, in South Africa.
const dayFromNow = (n: number): string => sastDay(new Date(Date.now() + n * DAY_MS));

interface Options {
  owners: { type: string; vendorSpaceId: string | null; name: string }[];
  ownerRequired: boolean;
  linkableEvents: { id: string; name: string; firstDate: string | null }[];
  memberOptions: { userId: string; name: string; role: string }[];
}

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let tenantId: string;
let organisationName: string;

const makeEvent = async (tenant: string, userId: string, days: DaySpec[], opts: Parameters<typeof createCalendarEvent>[3]) => {
  const event = await createCalendarEvent(tenant, userId, days, opts);
  await prisma.$transaction((tx) => syncEventActivity(tx, event.id, userId));
  return event.id;
};

const optionsOf = async (actor: Actor, q?: string): Promise<Options> => {
  const res = await get(actor, `/api/activities/create-options${q === undefined ? '' : `?q=${encodeURIComponent(q)}`}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as Options;
};

const people = {} as Record<'admin' | 'secondAdmin' | 'locked' | 'unlocked' | 'vendorAdmin' | 'otherVendorAdmin' | 'removed' | 'outsider', Actor>;
type Person = keyof typeof people;
const spaces = {} as Record<'sound' | 'light' | 'archived' | 'theirs', string>;
type Space = keyof typeof spaces;
const events = {} as Record<'mine' | 'soon' | 'past' | 'dateless' | 'cancelled' | 'archived' | 'theirs', string>;
type EventName = keyof typeof events;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  const other = await createOrganisation(tenantIds);
  tenantId = org.tenantId;
  organisationName = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).name;
  people.admin = org.admin;
  people.outsider = other.admin;
  people.secondAdmin = await createActor('TENANT_ADMIN', tenantId);
  people.locked = await createActor('EVENT_ADMIN', tenantId);
  people.unlocked = await createActor('EVENT_ADMIN', tenantId);
  people.removed = await createActor('EVENT_ADMIN', tenantId);
  await prisma.user.update({ where: { id: people.removed.id }, data: { isArchived: true } });

  const sound = await createVendor(tenantId, org.admin.id, 'Sound Co');
  const light = await createVendor(tenantId, org.admin.id, 'Light Co');
  const gone = await createVendor(tenantId, org.admin.id, 'Gone Co');
  await prisma.vendorSpace.update({ where: { id: gone.space.id }, data: { isArchived: true } });
  // Still one of the vendor admin's, but archived: nobody's to choose.
  await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: gone.space.id, userId: sound.vendorAdmin.id, createdBy: org.admin.id } });
  await prisma.user.update({ where: { id: gone.vendorAdmin.id }, data: { isArchived: true } });
  const theirs = await createVendor(other.tenantId, other.admin.id, 'Their Co');
  Object.assign(spaces, { sound: sound.space.id, light: light.space.id, archived: gone.space.id, theirs: theirs.space.id });
  [people.vendorAdmin, people.otherVendorAdmin] = [sound.vendorAdmin, light.vendorAdmin];

  const make = (name: string, days: DaySpec[], opts = {}) => makeEvent(tenantId, org.admin.id, days, { name, ...opts });
  // Began yesterday and ends today: not over yet.
  events.mine = await make('Mine Gala', [{ date: dayFromNow(-1) }, { date: dayFromNow(0) }]);
  events.soon = await make('Soon Gala', [{ date: dayFromNow(9) }, { date: dayFromNow(5) }]);
  events.past = await make('Past 100% Lunch', [{ date: dayFromNow(-1) }]);
  events.dateless = await make('Dateless', [], { status: 'DRAFT' });
  events.cancelled = await make('Cancelled', [{ date: dayFromNow(-30) }], { status: 'CANCELLED' });
  events.archived = await make('Archived Gala', [{ date: dayFromNow(6) }], { archived: true });
  events.theirs = await makeEvent(other.tenantId, other.admin.id, [{ date: dayFromNow(5) }], { name: 'Their Gala' });
  await assign(tenantId, people.locked.id, events.mine, org.admin.id);
  // Assigned to an archived event too: not one to link to.
  await assign(tenantId, people.locked.id, events.archived, org.admin.id);

  // Sound Co works on the locked event admin's event; Light Co on another.
  await makeActivity(org.admin, { vendorSpaceId: spaces.sound, linkedEventId: events.mine });
  await makeActivity(org.admin, { vendorSpaceId: spaces.light, linkedEventId: events.soon });
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const liveEvents: EventName[] = ['mine', 'soon', 'past', 'cancelled', 'dateless'];

// [who, may own for the organisation, the vendors, the events in order, the people]
const roles: [string, Person, boolean, Space[], EventName[], Person[]][] = [
  ['a tenant admin', 'admin', true, ['light', 'sound'], liveEvents, ['admin', 'secondAdmin', 'locked', 'unlocked', 'vendorAdmin', 'otherVendorAdmin']],
  ['a locked event admin', 'locked', true, [], ['mine'], ['admin', 'secondAdmin', 'locked', 'unlocked', 'vendorAdmin']],
  ['an unlocked event admin', 'unlocked', true, [], liveEvents, ['admin', 'secondAdmin', 'locked', 'unlocked', 'vendorAdmin', 'otherVendorAdmin']],
  ['a vendor admin', 'vendorAdmin', false, ['sound'], [], ['admin', 'secondAdmin', 'vendorAdmin']],
];

describe.each(roles)('create-options for %s', (_who, who, forOrganisation, vendorNames, eventNames, personNames) => {
  const days = [{ date: '2031-03-10', allDay: true }];
  // What makes the rest of the request one this caller may save.
  const owner = () => (forOrganisation ? {} : { vendorSpaceId: spaces[vendorNames[0]!] });

  it('lists exactly theirs, and no email', async () => {
    const options = await optionsOf(people[who]);
    const names = { sound: 'Sound Co', light: 'Light Co', archived: '', theirs: '' };
    expect(options.owners).toEqual([
      ...(forOrganisation ? [{ type: 'ORGANISATION', vendorSpaceId: null, name: organisationName }] : []),
      ...vendorNames.map((v) => ({ type: 'VENDOR', vendorSpaceId: spaces[v], name: names[v] })),
    ]);
    expect(options.ownerRequired).toBe(!forOrganisation);
    expect(options.linkableEvents.map((e) => e.id)).toEqual(eventNames.map((e) => events[e]));
    expect(options.memberOptions.map((o) => o.userId).sort()).toEqual(personNames.map((p) => people[p].id).sort());
    for (const option of options.memberOptions) expect(Object.keys(option).sort()).toEqual(['name', 'role', 'userId']);
    for (const event of options.linkableEvents) expect(Object.keys(event).sort()).toEqual(['firstDate', 'id', 'name']);
    expect(JSON.stringify(options)).not.toContain('@');
  });

  it('every owner listed is accepted on save, and every other refused', async () => {
    const options = await optionsOf(people[who]);
    const offered = options.owners.map((o) => o.vendorSpaceId);
    for (const vendorSpaceId of [null, ...Object.values(spaces)]) {
      const res = await post(people[who], '/api/activities', { title: 'Owner', days, vendorSpaceId });
      expect(res.status, String(vendorSpaceId)).toBe(offered.includes(vendorSpaceId) ? 201 : vendorSpaceId === null ? 422 : 404);
    }
    // ownerRequired is what happens when none is sent.
    expect((await post(people[who], '/api/activities', { title: 'Owner', days })).status).toBe(options.ownerRequired ? 422 : 201);
  });

  it('every event listed is accepted on save, and every other refused', async () => {
    const offered = (await optionsOf(people[who])).linkableEvents.map((e) => e.id);
    for (const [name, linkedEventId] of Object.entries(events)) {
      const res = await post(people[who], '/api/activities', { title: 'Link', days, ...owner(), linkedEventId });
      expect(res.status, name).toBe(offered.includes(linkedEventId) ? 201 : 404);
      // Off again: a link of a vendor's would widen whom event admins may add.
      if (res.status === 201) await del(people.admin, `/api/activities/${res.body.data.id}`);
    }
  });

  it('every person listed can be added, and nobody else', async () => {
    const offered = (await optionsOf(people[who])).memberOptions.map((o) => o.userId);
    const id = await makeActivity(people[who], owner());
    for (const [name, person] of Object.entries(people)) {
      const res = await post(people[who], `/api/activities/${id}/members`, { userId: person.id });
      expect(res.status, name).toBe(offered.includes(person.id) ? 201 : 404);
    }
  });

  it('member-options on an activity is the same people, without those already on it', async () => {
    const { memberOptions } = await optionsOf(people[who]);
    const id = await makeActivity(people[who], owner());
    const path = `/api/activities/${id}`;
    expect((await get(people[who], `${path}/member-options`)).body.data).toEqual(memberOptions);
    expect((await post(people[who], `${path}/members`, { userId: people.secondAdmin.id })).status).toBe(201);
    expect((await get(people[who], `${path}/member-options`)).body.data).toEqual(memberOptions.filter((o) => o.userId !== people.secondAdmin.id));
  });
});

describe('the events to link to', () => {
  it('give their first date, or none', async () => {
    const { linkableEvents } = await optionsOf(people.admin);
    expect(linkableEvents).toEqual([
      { id: events.mine, name: 'Mine Gala', firstDate: dayFromNow(-1) },
      { id: events.soon, name: 'Soon Gala', firstDate: dayFromNow(5) },
      { id: events.past, name: 'Past 100% Lunch', firstDate: dayFromNow(-1) },
      { id: events.cancelled, name: 'Cancelled', firstDate: dayFromNow(-30) },
      { id: events.dateless, name: 'Dateless', firstDate: null },
    ]);
  });

  it('are searched by every word of q, whatever the case, never past the caller\'s own', async () => {
    const found = async (actor: Actor, q: string) => (await optionsOf(actor, q)).linkableEvents.map((e) => e.id);
    expect(await found(people.admin, 'gala')).toEqual([events.mine, events.soon]);
    expect(await found(people.admin, '  GALA   soon ')).toEqual([events.soon]);
    expect(await found(people.locked, 'gala')).toEqual([events.mine]);
    expect(await found(people.locked, 'soon')).toEqual([]);
    expect(await found(people.vendorAdmin, 'gala')).toEqual([]);
    // Typed as it is, not as a pattern.
    expect(await found(people.admin, '100%')).toEqual([events.past]);
    expect(await found(people.admin, '%')).toEqual([events.past]);
    expect(await found(people.admin, '_')).toEqual([]);
    expect(await found(people.admin, '   ')).toHaveLength(5);
    // The rest isn't searched, and anything but text is no search.
    const all = await optionsOf(people.admin);
    expect(await optionsOf(people.admin, 'gala')).toEqual({ ...all, linkableEvents: all.linkableEvents.slice(0, 2) });
    expect((await get(people.admin, '/api/activities/create-options?q[]=gala')).body.data).toEqual(all);
  });

  it('are at most 50, those to come before the past; q finds the rest', async () => {
    const org = await createOrganisation(tenantIds);
    const make = async (name: string, n: number) => {
      const date = new Date(`${dayFromNow(n)}T00:00:00.000Z`);
      const by = { createdBy: org.admin.id, updatedBy: org.admin.id };
      const event = await prisma.event.create({ data: { tenantId: org.tenantId, createdByUserId: org.admin.id, name, status: 'PUBLISHED', ...by } });
      await prisma.activity.create({
        data: { tenantId: org.tenantId, kind: 'EVENT', title: name, eventId: event.id, firstDate: date, lastDate: date, createdByUserId: org.admin.id, updatedBy: org.admin.id },
      });
    };
    for (let i = 1; i <= 45; i++) await make(`Past ${i} end`, -i);
    for (let i = 1; i <= 8; i++) await make(`Next ${i} end`, i);
    const names = async (q?: string) => (await optionsOf(org.admin, q)).linkableEvents.map((e) => e.name);
    expect(await names()).toEqual([...Array.from({ length: 8 }, (_, i) => `Next ${i + 1} end`), ...Array.from({ length: 42 }, (_, i) => `Past ${i + 1} end`)]);
    expect(await names('past 45')).toEqual(['Past 45 end']);
  }, 60_000);

  it('are over by the South African date, not the UTC one', async () => {
    const org = await createOrganisation(tenantIds);
    // In date order the 10th comes first; once over, it comes last.
    const tenth = await makeEvent(org.tenantId, org.admin.id, [{ date: '2031-03-10' }], { name: 'Tenth' });
    const twelfth = await makeEvent(org.tenantId, org.admin.id, [{ date: '2031-03-12' }], { name: 'Twelfth' });
    const at = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      try {
        return (await optionsOf(org.admin)).linkableEvents.map((e) => e.id);
      } finally {
        vi.useRealTimers();
      }
    };
    expect(await at('2031-03-10T21:30:00.000Z')).toEqual([tenth, twelfth]);
    expect(await at('2031-03-10T22:30:00.000Z')).toEqual([twelfth, tenth]);
  });
});

describe('moneyAccessOptions', () => {
  const detail = async (actor: Actor, id: string) => (await get(actor, `/api/activities/${id}`)).body.data as { moneyAccessOptions?: { userId: string; name: string; hasAccess: boolean }[] };

  it('are exactly the event admins a grant is accepted for, on every sort of activity', async () => {
    const cases: [string, string, Person[]][] = [
      ["the locked one's event", (await activityOfEvent(events.mine)).id, ['locked', 'unlocked']],
      ['another event', (await activityOfEvent(events.soon)).id, ['unlocked']],
      ["linked to the locked one's event", await makeActivity(people.admin, { linkedEventId: events.mine }), ['locked', 'unlocked']],
      ['linked to no event', await makeActivity(people.admin), []],
      ['made by the locked one, for no event', await makeActivity(people.locked), ['locked']],
    ];
    // Being on it isn't managing it.
    expect((await post(people.admin, `/api/activities/${cases[3]![1]}/members`, { userId: people.unlocked.id })).status).toBe(201);

    for (const [what, id, eligible] of cases) {
      const options = (await detail(people.admin, id)).moneyAccessOptions!;
      const expected = eligible.map((p) => ({ userId: people[p].id, name: people[p].username, hasAccess: false }));
      expect([...options].sort((a, b) => a.userId.localeCompare(b.userId)), what).toEqual(expected.sort((a, b) => a.userId.localeCompare(b.userId)));

      for (const [name, person] of Object.entries(people) as [Person, Actor][]) {
        const res = await put(people.admin, `/api/activities/${id}/money-access/${person.id}`);
        expect(res.status === 200, `${what}: ${name} ${res.status}`).toBe(eligible.includes(name));
        if (res.status !== 200) continue;
        // The change's own answer says so at once, for them alone.
        const after = res.body.data.moneyAccessOptions as { userId: string; hasAccess: boolean }[];
        expect(after.filter((o) => o.hasAccess).map((o) => o.userId)).toEqual([person.id]);
        expect((await detail(people.admin, id)).moneyAccessOptions).toEqual(after);
        const back = await del(people.admin, `/api/activities/${id}/money-access/${person.id}`);
        expect((back.body.data.moneyAccessOptions as { hasAccess: boolean }[]).some((o) => o.hasAccess)).toBe(false);
      }
    }
  }, 60_000);

  it('leave out someone who stops managing the activity, granted or not', async () => {
    const { id } = await activityOfEvent(events.soon);
    expect((await put(people.admin, `/api/activities/${id}/money-access/${people.unlocked.id}`)).status).toBe(200);
    await assign(tenantId, people.unlocked.id, events.mine, people.admin.id);
    try {
      expect((await detail(people.admin, id)).moneyAccessOptions).toEqual([]);
    } finally {
      await prisma.eventAssignment.deleteMany({ where: { userId: people.unlocked.id } });
      await del(people.admin, `/api/activities/${id}/money-access/${people.unlocked.id}`);
    }
  });

  it('are for tenant admins only', async () => {
    const id = await makeActivity(people.admin, { vendorSpaceId: spaces.sound, linkedEventId: events.mine });
    expect(await detail(people.secondAdmin, id)).toHaveProperty('moneyAccessOptions');
    for (const who of ['locked', 'unlocked', 'vendorAdmin'] as const) {
      const data = await detail(people[who], id);
      expect(data, who).toHaveProperty('permissions');
      expect(data, who).not.toHaveProperty('moneyAccessOptions');
    }
    await del(people.admin, `/api/activities/${id}`);
  });
});

describe('the plan and the switch', () => {
  it('without eventCalendarEnabled, create-options is 403 for every role; with the feature off, 404', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    for (const role of ['TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'] as const) {
      const res = await get(await createActor(role, free.tenantId), '/api/activities/create-options');
      expect(res.status, role).toBe(403);
      expect(res.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');
    }
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect((await get(people.admin, '/api/activities/create-options')).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
