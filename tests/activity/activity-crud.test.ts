import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { createOrganisation, createCalendarEvent, calendar } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { activityOfEvent, cleanUp, del, feed, feedIds, get, history, makeActivity, post, prisma, put, usePlans, whileHolding } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84: custom activities (made, changed, deleted, restored, their
//  people), the feed's range and days, and the older events calendar beside
//  it, unchanged.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let tenantId: string;
let admin: Actor;
let colleague: Actor;

beforeAll(async () => {
  restoreTiers = await usePlans();
  ({ tenantId, admin } = await createOrganisation(tenantIds));
  colleague = await createActor('EVENT_ADMIN', tenantId);
}, 60_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const allDay = (date: string) => ({ date, allDay: true });

describe('a custom activity', () => {
  it('made, read, changed, done, deleted and restored, each recorded', async () => {
    const res = await post(admin, '/api/activities', {
      title: '  Stage build ',
      description: 'Bring ladders',
      location: 'Warehouse 4',
      color: 'TEAL',
      days: [{ date: '2027-03-12', startTime: '22:00', endTime: '02:00', endsNextDay: true }, allDay('2027-03-10')],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { id } = res.body.data;
    expect(res.body.data).toMatchObject({
      kind: 'CUSTOM',
      title: 'Stage build',
      description: 'Bring ladders',
      color: 'TEAL',
      status: 'PLANNED',
      owner: { type: 'ORGANISATION', vendorSpaceId: null },
      event: null,
      firstDate: '2027-03-10',
      lastDate: '2027-03-12',
      totalDays: 2,
      createdBy: { userId: admin.id, name: admin.username },
      members: [],
    });
    expect(res.body.data.days).toMatchObject([
      { date: '2027-03-10', allDay: true, startTime: null, endTime: null, endsNextDay: false, location: 'Warehouse 4', dayNumber: 1 },
      { date: '2027-03-12', allDay: false, startTime: '22:00', endTime: '02:00', endsNextDay: true, location: 'Warehouse 4', dayNumber: 2 },
    ]);
    expect((await get(admin, `/api/activities/${id}`)).body.data).toEqual(res.body.data);

    // What isn't sent stays; the days are the whole list.
    const edited = await put(admin, `/api/activities/${id}`, { title: 'Stage build and rig', description: null, days: [allDay('2027-03-20')] });
    expect(edited.body.data).toMatchObject({ title: 'Stage build and rig', description: null, location: 'Warehouse 4', color: 'TEAL', firstDate: '2027-03-20', lastDate: '2027-03-20', totalDays: 1 });
    expect(await feedIds(admin, '2027-03-10', '2027-03-12')).toEqual([]);
    // The same again changes nothing and records nothing.
    expect((await put(admin, `/api/activities/${id}`, { title: 'Stage build and rig' })).status).toBe(200);

    expect((await put(admin, `/api/activities/${id}/status`, { status: 'DONE' })).body.data.status).toBe('DONE');
    const deleted = await del(admin, `/api/activities/${id}`);
    expect([deleted.status, deleted.body.data]).toEqual([200, null]);
    expect((await get(admin, `/api/activities/${id}`)).status).toBe(404);
    expect((await put(admin, `/api/activities/${id}`, { title: 'Gone' })).status).toBe(404);
    expect(await feedIds(admin, '2027-03-20', '2027-03-20')).toEqual([]);
    expect((await post(admin, `/api/activities/${id}/restore`)).body.data).toMatchObject({ id, status: 'DONE', totalDays: 1 });

    const entries = await history(id);
    expect(entries.map((e) => e.action)).toEqual(['CREATED', 'UPDATED', 'STATUS_CHANGED', 'DELETED', 'RESTORED']);
    expect(entries.every((e) => e.actorUserId === admin.id && e.actorEmail === admin.email && e.tenantId === tenantId)).toBe(true);
    expect(entries[0]!.before).toBeNull();
    expect(entries[1]).toMatchObject({
      before: { title: 'Stage build', description: 'Bring ladders', days: [{ date: '2027-03-10' }, { date: '2027-03-12', endsNextDay: true }] },
      after: { title: 'Stage build and rig', description: null, days: [{ date: '2027-03-20' }] },
    });
    expect(entries[2]).toMatchObject({ before: { status: 'PLANNED' }, after: { status: 'DONE' } });
  }, 60_000);

  it.each([
    ['no title', { title: ' ' }],
    ['a title too long', { title: 'x'.repeat(201) }],
    ['no days', { days: [] }],
    ['a date that is not one', { days: [allDay('2027-02-30')] }],
    ['a date twice', { days: [allDay('2027-03-10'), allDay('2027-03-10')] }],
    ['too many days', { days: Array.from({ length: 63 }, (_, i) => allDay(new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10))) }],
    ['all day with times', { days: [{ date: '2027-03-10', allDay: true, startTime: '09:00' }] }],
    ['neither all day nor times', { days: [{ date: '2027-03-10' }] }],
    ['no end time', { days: [{ date: '2027-03-10', startTime: '09:00' }] }],
    ['an end before its start', { days: [{ date: '2027-03-10', startTime: '17:00', endTime: '09:00' }] }],
    ['more than 24 hours', { days: [{ date: '2027-03-10', startTime: '09:00', endTime: '10:00', endsNextDay: true }] }],
    // A time carrying a zone would have to be moved; it is refused instead.
    ['a time with a zone', { days: [{ date: '2027-03-10', startTime: '2027-03-10T09:00:00Z', endTime: '10:00' }] }],
    ['an unknown colour', { color: '#ff0000' }],
  ])('refuses %s', async (_what, body) => {
    const res = await post(admin, '/api/activities', { title: 'X', days: [allDay('2027-03-10')], ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.code).toBe('ACTIVITY_INVALID');
  });

  it('refuses a status that is not one', async () => {
    const id = await makeActivity(admin);
    for (const status of ['FINISHED', 'toString', null]) {
      expect((await put(admin, `/api/activities/${id}/status`, { status })).status).toBe(422);
    }
  });
});

describe('its people', () => {
  it('added with a note, changed, removed, each recorded; only colleagues who can sign in', async () => {
    const id = await makeActivity(admin, { days: [allDay('2027-07-01')] });
    const path = `/api/activities/${id}/members`;
    const july = ['2027-07-01', '2027-07-31'] as const;
    expect(await feedIds(colleague, ...july)).toEqual([]);

    const options = (await get(admin, `/api/activities/${id}/member-options`)).body.data as object[];
    expect(options).toContainEqual({ userId: colleague.id, name: colleague.username, role: 'EVENT_ADMIN' });

    expect((await post(admin, path, { userId: colleague.id, roleNote: 'Driver' })).body.data.members).toMatchObject([{ userId: colleague.id, roleNote: 'Driver' }]);
    expect((await post(admin, path, { userId: colleague.id })).body.code).toBe('ACTIVITY_MEMBER_EXISTS');
    expect(await feedIds(colleague, ...july)).toEqual([id]);
    expect((await put(admin, `${path}/${colleague.id}`, { roleNote: 'Lead driver' })).body.data.members[0].roleNote).toBe('Lead driver');
    expect((await del(admin, `${path}/${colleague.id}`)).body.data.members).toEqual([]);
    expect(await feedIds(colleague, ...july)).toEqual([]);
    expect((await del(admin, `${path}/${colleague.id}`)).status).toBe(404);

    const suspended = await createActor('EVENT_ADMIN', tenantId);
    await prisma.user.update({ where: { id: suspended.id }, data: { isActive: false } });
    expect((await post(admin, path, { userId: suspended.id })).status).toBe(404);

    expect((await history(id)).map((e) => [e.action, e.before, e.after])).toMatchObject([
      ['CREATED', null, {}],
      ['MEMBER_ADDED', null, { userId: colleague.id, roleNote: 'Driver' }],
      ['MEMBER_UPDATED', { roleNote: 'Driver' }, { roleNote: 'Lead driver' }],
      ['MEMBER_REMOVED', { roleNote: 'Lead driver' }, null],
    ]);
  }, 60_000);

  it('one change to an activity waits for another', async () => {
    const id = await makeActivity(admin);
    const { early, result } = await whileHolding(
      'Activity',
      id,
      () => post(admin, `/api/activities/${id}/members`, { userId: colleague.id }).then((r) => r),
      async () => (await prisma.activityMember.count({ where: { activityId: id } })) > 0
    );
    expect([early, result.status]).toEqual([false, 201]);
  });

  it('a member may take themselves off, and nobody else', async () => {
    const id = await makeActivity(admin);
    const other = await createActor('EVENT_VENDOR', tenantId);
    for (const userId of [colleague.id, other.id]) await post(admin, `/api/activities/${id}/members`, { userId });
    expect((await get(colleague, `/api/activities/${id}`)).body.data.permissions).toEqual({
      canManage: false, canEdit: false, canManageMembers: false, canManageTodos: false, canLeave: true, canGrantMoneyAccess: false, canSeeMoney: false,
    });
    expect((await del(colleague, `/api/activities/${id}/members/${other.id}`)).status).toBe(403);
    const left = await del(colleague, `/api/activities/${id}/members/${colleague.id}`);
    expect([left.status, left.body.data]).toEqual([200, null]);
    expect((await get(colleague, `/api/activities/${id}`)).status).toBe(404);
  });
});

describe('the feed', () => {
  it('needs a real range of at most 93 days', async () => {
    const code = async (from: string, to: string) => (await feed(admin, from, to)).body.code;
    expect(await code('', '2027-03-01')).toBe('EVENT_CALENDAR_RANGE_INVALID');
    expect(await code('2027-02-30', '2027-03-01')).toBe('EVENT_CALENDAR_RANGE_INVALID');
    expect(await code('2027-03-02', '2027-03-01')).toBe('EVENT_CALENDAR_RANGE_INVALID');
    expect((await feed(admin, '2027-01-01', '2027-04-03')).status).toBe(200); // 93
    expect(await code('2027-01-01', '2027-04-04')).toBe('EVENT_CALENDAR_RANGE_TOO_LONG'); // 94
  });

  it('gives a several-day activity its days in the range, numbered among them all; none for a gap between', async () => {
    const id = await makeActivity(admin, { days: ['2027-08-01', '2027-08-10', '2027-08-20'].map(allDay) });
    const res = await feed(admin, '2027-08-05', '2027-08-31');
    expect(res.body.data).toMatchObject([
      { id, firstDate: '2027-08-01', lastDate: '2027-08-20', totalDays: 3, days: [{ date: '2027-08-10', dayNumber: 2 }, { date: '2027-08-20', dayNumber: 3 }] },
    ]);
    expect(await feedIds(admin, '2027-08-11', '2027-08-19')).toEqual([]);
  });

  it('keeps each day on its South African date: just after midnight and just before', async () => {
    // In UTC, 00:30 in South Africa is still the day before.
    const early = await makeActivity(admin, { days: [{ date: '2027-09-15', startTime: '00:30', endTime: '01:30' }] });
    const late = await makeActivity(admin, { days: [{ date: '2027-09-15', startTime: '23:15', endTime: '00:45', endsNextDay: true }] });
    expect(await feedIds(admin, '2027-09-15', '2027-09-15')).toEqual([early, late]);
    expect(await feedIds(admin, '2027-09-14', '2027-09-14')).toEqual([]);
    expect(await feedIds(admin, '2027-09-16', '2027-09-16')).toEqual([]);
    const res = await feed(admin, '2027-09-15', '2027-09-15');
    expect(res.body.data.map((a: { days: { startTime: string; endTime: string }[] }) => [a.days[0]!.startTime, a.days[0]!.endTime])).toEqual([['00:30', '01:30'], ['23:15', '00:45']]);
  });

  it('is in order: by date, all day first, then by time', async () => {
    const at = (date: string, startTime: string, endTime: string) => ({ days: [{ date, startTime, endTime }] });
    const late = await makeActivity(admin, at('2027-10-02', '15:00', '16:00'));
    const next = await makeActivity(admin, at('2027-10-03', '08:00', '09:00'));
    const early = await makeActivity(admin, at('2027-10-02', '08:00', '09:00'));
    const whole = await makeActivity(admin, { days: [allDay('2027-10-02')] });
    expect(await feedIds(admin, '2027-10-01', '2027-10-31')).toEqual([whole, early, late, next]);
  });
});

describe('the events calendar, for the current frontend', () => {
  it('is unchanged: events only, its own shape and 62 days, custom activities never in it', async () => {
    const event = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-11-05', start: '18:00', end: '23:00', venue: 'The Loft' }], { name: 'Gala' });
    await prisma.$transaction((tx) => syncEventActivity(tx, event.id, admin.id));
    const custom = await makeActivity(admin, { days: [allDay('2027-11-05')], linkedEventId: event.id });
    const [stored] = await prisma.eventDay.findMany({ where: { eventId: event.id } });
    expect((await calendar(admin, '2027-11-01', '2027-11-30')).body).toEqual({
      status: 'ok',
      data: [
        {
          id: event.id,
          name: 'Gala',
          status: 'PUBLISHED',
          firstDate: '2027-11-05',
          lastDate: '2027-11-05',
          totalDays: 1,
          days: [{ id: stored!.id, date: '2027-11-05', startTime: '18:00', endTime: '23:00', locationType: 'VENUE', venueName: 'The Loft', dayNumber: 1 }],
        },
      ],
    });
    expect((await calendar(admin, '2027-11-01', '2028-01-02')).body.code).toBe('EVENT_CALENDAR_RANGE_TOO_LONG');
    // The new feed has both.
    const { id } = await activityOfEvent(event.id);
    expect((await feedIds(admin, '2027-11-01', '2027-11-30')).sort()).toEqual([custom, id].sort());
  });
});
