import { randomUUID } from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createActor, installFirebaseMock, assign, deleteTenantsDeep } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createOrganisation, createCalendarEvent, calendar, prisma } from './helpers.js';

// ─────────────────────────────────────────
//  GET /api/events/calendar (events calendar, backend)
//
//  Every event of the organisation the caller may see with a live day in
//  [from, to], only its days in the range; each day's date as picked and
//  its wall-clock times; online or at a venue (and the venue's name); the
//  effective status. The events list's visibility (a locked team member
//  sees only their events). At most 62 days. Bounded queries.
// ─────────────────────────────────────────

// The test database is reached through `pg` (PRISMA_TEST_ADAPTER=pg); every
// query, pooled or in a transaction, goes through Client.prototype.query.
const pg = createRequire(import.meta.url)('pg') as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };

const countQueries = async <T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> => {
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const result = await run();
    return { result, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
};

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['SPARK', 'CELEBRATE', 'ELEVATE']);
  // The starting values: on for Celebrate and Elevate, off for Spark.
  await writeTierConfig('SPARK', { eventCalendarEnabled: false });
  await writeTierConfig('CELEBRATE', { eventCalendarEnabled: true });
  await writeTierConfig('ELEVATE', { eventCalendarEnabled: true });
}, 60_000);

afterAll(async () => {
  await deleteTenantsDeep(tenantIds);
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
});

type Body = {
  id: string;
  name: string;
  status: string;
  firstDate: string;
  lastDate: string;
  totalDays: number;
  days: { date: string; startTime: string | null; endTime: string | null; locationType: string; venueName: string | null; dayNumber: number }[];
}[];
const byId = (body: Body, id: string) => body.find((e) => e.id === id);

describe('what the calendar returns', () => {
  it('single-day and multi-day events, online and venue days, only the days in the range, ordered by date', async () => {
    const org = await createOrganisation(tenantIds);
    const other = await createOrganisation(tenantIds);
    const { tenantId, admin } = org;

    const single = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10', start: '18:00', end: '21:00', venue: 'Hall A' }], { name: 'Gala' });
    const online = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-05', start: '09:00', online: true }], { name: 'Webinar' });
    // Across the range's start: two days before it, two in it.
    const multi = await createCalendarEvent(tenantId, admin.id, [
      { date: '2027-02-27', venue: 'Camp' },
      { date: '2027-02-28', venue: 'Camp' },
      { date: '2027-03-01', start: '08:00', venue: 'Camp' },
      { date: '2027-03-02', online: true },
    ], { name: 'Retreat' });
    // Across the range's end.
    const tail = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-31', venue: 'Barn' }, { date: '2027-04-01', venue: 'Barn' }], { name: 'Festival' });
    // Not shown: outside the range, archived, only an archived day in range, another organisation's.
    const outside = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-04-02' }]);
    const archived = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-12' }], { archived: true });
    const archivedDay = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-12', archived: true }, { date: '2027-04-12' }]);
    const foreign = await createCalendarEvent(other.tenantId, other.admin.id, [{ date: '2027-03-12' }]);

    const res = await calendar(admin, '2027-03-01', '2027-03-31');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body.data as Body;
    const ids = body.map((e) => e.id);
    expect(ids).toEqual([multi.id, online.id, single.id, tail.id]);
    for (const hidden of [outside, archived, archivedDay, foreign]) expect(ids).not.toContain(hidden.id);

    expect(byId(body, single.id)).toMatchObject({
      name: 'Gala',
      status: 'PUBLISHED',
      days: [{ date: '2027-03-10', startTime: '18:00', endTime: '21:00', locationType: 'VENUE', venueName: 'Hall A' }],
    });
    expect(byId(body, online.id)!.days).toEqual([
      expect.objectContaining({ date: '2027-03-05', startTime: '09:00', endTime: null, locationType: 'ONLINE', venueName: null }),
    ]);
    expect(byId(body, multi.id)!.days.map((d) => [d.date, d.locationType, d.venueName])).toEqual([
      ['2027-03-01', 'VENUE', 'Camp'],
      ['2027-03-02', 'ONLINE', null],
    ]);
    expect(byId(body, tail.id)!.days.map((d) => d.date)).toEqual(['2027-03-31']);
  }, 60_000);

  it('each status: draft, live, finished (derived from the last day) and cancelled', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const draft = await createCalendarEvent(tenantId, admin.id, [{ date: '2026-11-10' }], { status: 'DRAFT' });
    const cancelled = await createCalendarEvent(tenantId, admin.id, [{ date: '2026-11-11' }], { status: 'CANCELLED' });
    const finished = await createCalendarEvent(tenantId, admin.id, [{ date: '2026-11-12', start: '10:00', end: '12:00' }], { status: 'PUBLISHED' });
    // Still live: its first day was in November, its last is next year.
    const live = await createCalendarEvent(tenantId, admin.id, [{ date: '2026-11-13' }, { date: '2027-06-01' }], { status: 'PUBLISHED' });

    const res = await calendar(admin, '2026-11-01', '2026-11-30');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body.data as Body;
    expect(byId(body, draft.id)!.status).toBe('DRAFT');
    expect(byId(body, cancelled.id)!.status).toBe('CANCELLED');
    expect(byId(body, finished.id)!.status).toBe('COMPLETED');
    expect(byId(body, live.id)!.status).toBe('PUBLISHED');
    expect(byId(body, live.id)!.days.map((d) => d.date)).toEqual(['2026-11-13']);
  }, 60_000);

  it('late at night in South Africa: an event at 22:30 is on its own date, at 22:30, at either end of the range', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    // The organiser entered 22:30 on 31 March: stored as the literal clock.
    const lastNight = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-31', start: '22:30', end: '23:45' }], { name: 'Late show' });
    // 00:30 on 1 April: the next month, never pulled back into March.
    const afterMidnight = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-04-01', start: '00:30', end: '02:00' }]);
    // 23:30 on 28 February: before the range, never pushed into March.
    const beforeRange = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-02-28', start: '23:30' }]);
    // 00:15 on 1 March: in the range, on 1 March.
    const earlyFirst = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-01', start: '00:15' }]);

    const res = await calendar(admin, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(200);
    const body = res.body.data as Body;
    expect(byId(body, lastNight.id)!.days).toEqual([expect.objectContaining({ date: '2027-03-31', startTime: '22:30', endTime: '23:45' })]);
    expect(byId(body, earlyFirst.id)!.days).toEqual([expect.objectContaining({ date: '2027-03-01', startTime: '00:15' })]);
    expect(byId(body, afterMidnight.id)).toBeUndefined();
    expect(byId(body, beforeRange.id)).toBeUndefined();

    const april = (await calendar(admin, '2027-04-01', '2027-04-30')).body.data as Body;
    expect(byId(april, afterMidnight.id)!.days).toEqual([expect.objectContaining({ date: '2027-04-01', startTime: '00:30', endTime: '02:00' })]);
    expect(byId(april, lastNight.id)).toBeUndefined();
  }, 60_000);
});

// ── Follow-up: the whole event's span (feat/events-calendar-day-span) ──
//
// firstDate, lastDate and totalDays describe the whole event (its live days
// only), and each returned day's dayNumber is its position among all of
// them, so the frontend can join a span across the grid's edge and say
// "Day 3 of 4" though only the days in the range come back.
describe('the whole event, whatever the range', () => {
  it('an event starting before the range: its real first date, total and day numbers; archived days not counted', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const event = await createCalendarEvent(tenantId, admin.id, [
      { date: '2027-02-25', archived: true }, // before its real first day: never counted
      { date: '2027-02-26' },
      { date: '2027-02-27', archived: true },
      { date: '2027-02-28' },
      { date: '2027-03-01', start: '09:00' },
      { date: '2027-03-02', online: true },
    ]);

    const res = await calendar(admin, '2027-03-01', '2027-03-31');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const found = byId(res.body.data as Body, event.id)!;
    expect(found).toMatchObject({ firstDate: '2027-02-26', lastDate: '2027-03-02', totalDays: 4 });
    expect(found.days.map((d) => [d.date, d.dayNumber])).toEqual([
      ['2027-03-01', 3],
      ['2027-03-02', 4],
    ]);
  }, 60_000);

  it('an event ending after the range: its real last date and total, numbered from its first day', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const event = await createCalendarEvent(tenantId, admin.id, [
      { date: '2027-03-30' },
      { date: '2027-03-31' },
      { date: '2027-04-01', archived: true },
      { date: '2027-04-02' },
      { date: '2027-04-03' },
      { date: '2027-04-05', archived: true }, // after its real last day: never counted
    ]);

    const res = await calendar(admin, '2027-03-01', '2027-03-31');
    expect(res.status).toBe(200);
    const found = byId(res.body.data as Body, event.id)!;
    expect(found).toMatchObject({ firstDate: '2027-03-30', lastDate: '2027-04-03', totalDays: 4 });
    expect(found.days.map((d) => [d.date, d.dayNumber])).toEqual([
      ['2027-03-30', 1],
      ['2027-03-31', 2],
    ]);

    // The next month: the same event, its later days numbered on.
    const april = byId((await calendar(admin, '2027-04-01', '2027-04-30')).body.data as Body, event.id)!;
    expect(april).toMatchObject({ firstDate: '2027-03-30', lastDate: '2027-04-03', totalDays: 4 });
    expect(april.days.map((d) => [d.date, d.dayNumber])).toEqual([
      ['2027-04-02', 3],
      ['2027-04-03', 4],
    ]);
  }, 60_000);

  it('a single-day event is day 1 of 1', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const event = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-15', start: '18:00' }]);
    const found = byId((await calendar(admin, '2027-03-01', '2027-03-31')).body.data as Body, event.id)!;
    expect(found).toMatchObject({ firstDate: '2027-03-15', lastDate: '2027-03-15', totalDays: 1 });
    expect(found.days).toEqual([expect.objectContaining({ date: '2027-03-15', dayNumber: 1 })]);
  }, 30_000);
});

describe('who sees what', () => {
  it('a locked team member sees only their assigned events; an unlocked one sees all, like the events list', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const mine = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10' }]);
    const notMine = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-11' }]);
    const locked = await createActor('EVENT_ADMIN', tenantId);
    await assign(tenantId, locked.id, mine.id, admin.id);
    const unlocked = await createActor('EVENT_ADMIN', tenantId);

    const lockedRes = await calendar(locked, '2027-03-01', '2027-03-31');
    expect(lockedRes.status).toBe(200);
    expect((lockedRes.body.data as Body).map((e) => e.id)).toEqual([mine.id]);

    const unlockedIds = ((await calendar(unlocked, '2027-03-01', '2027-03-31')).body.data as Body).map((e) => e.id);
    expect(unlockedIds).toEqual([mine.id, notMine.id]);
  }, 60_000);

  it('a super admin with no organisation is refused with its code', async () => {
    const superAdmin = await createActor('SUPER_ADMIN', null);
    try {
      const res = await calendar(superAdmin, '2027-03-01', '2027-03-31');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('EVENT_CALENDAR_NO_ORGANISATION');
    } finally {
      await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
      await prisma.user.delete({ where: { id: superAdmin.id } });
    }
  }, 30_000);
});

describe('refusals', () => {
  it('without the plan setting: 403 EVENT_CALENDAR_NOT_ON_PLAN, for the admin and a team member alike', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds, 'SPARK');
    const member = await createActor('EVENT_ADMIN', tenantId);
    for (const actor of [admin, member]) {
      const res = await calendar(actor, '2027-03-01', '2027-03-31');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');
      expect(res.body.message).toMatch(/calendar/i);
    }
  }, 30_000);

  it('the range: 62 days is fine, 63 is 422 EVENT_CALENDAR_RANGE_TOO_LONG; a bad or reversed date is 400', async () => {
    const { admin } = await createOrganisation(tenantIds);
    expect((await calendar(admin, '2027-03-01', '2027-05-01')).status).toBe(200); // 62 days
    const tooLong = await calendar(admin, '2027-03-01', '2027-05-02'); // 63 days
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.code).toBe('EVENT_CALENDAR_RANGE_TOO_LONG');
    const year = await calendar(admin, '2027-01-01', '2027-12-31');
    expect(year.body.code).toBe('EVENT_CALENDAR_RANGE_TOO_LONG');

    for (const [from, to] of [['2027-02-30', '2027-03-10'], ['2027-03-10', '2027-03-01'], [undefined, '2027-03-10'], ['2027-3-1', '2027-03-10'], ['2027-03-01T00:00', '2027-03-10']] as const) {
      const res = await calendar(admin, from, to);
      expect(res.status, `${from}..${to}`).toBe(400);
      expect(res.body.code).toBe('EVENT_CALENDAR_RANGE_INVALID');
    }
  }, 30_000);

  it('with the eventCalendar feature switched off: the global 404', async () => {
    const { admin } = await createOrganisation(tenantIds);
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect((await calendar(admin, '2027-03-01', '2027-03-31')).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);
});

describe('bounded queries', () => {
  // `n` events with two days each in March, half of them with a day before
  // the range too, written in three statements.
  const organisationWith = async (n: number) => {
    const { tenantId, admin } = await createOrganisation(tenantIds);
    const events = Array.from({ length: n }, (_, i) => ({
      id: `cal_${randomUUID()}`,
      tenantId,
      createdByUserId: admin.id,
      name: `Bulk ${i}`,
      status: (['DRAFT', 'PUBLISHED', 'CANCELLED'] as const)[i % 3]!,
      createdBy: admin.id,
      updatedBy: admin.id,
    }));
    await prisma.event.createMany({ data: events });
    const days = events.flatMap((e, i) => [
      ...(i % 2 ? [{ date: '2027-02-27' }] : []),
      { date: `2027-03-${String((i % 28) + 1).padStart(2, '0')}` },
      { date: '2027-03-29', online: true },
    ].map((d, j) => ({
      eventId: e.id,
      label: `Day ${j + 1}`,
      date: new Date(`${d.date}T00:00:00.000Z`),
      startTime: new Date(`${d.date}T19:00:00.000Z`),
      locationType: d.online ? ('ONLINE' as const) : ('VENUE' as const),
      location: d.online ? null : 'Hall',
      address: d.online ? null : '1 Test Road',
      createdBy: admin.id,
      updatedBy: admin.id,
    })));
    await prisma.eventDay.createMany({ data: days });
    return admin;
  };

  it('the same number of database queries for 10 events as for 100', async () => {
    const small = await organisationWith(10);
    const large = await organisationWith(100);
    // A first request warms anything loaded once per process.
    await calendar(small, '2027-03-01', '2027-03-31');

    const run = async (actor: typeof small, n: number) => {
      const { result, queries } = await countQueries(() => calendar(actor, '2027-03-01', '2027-03-31'));
      expect(result.status).toBe(200);
      expect(result.body.data).toHaveLength(n);
      // The span comes with it: every other event has a day before March.
      for (const event of result.body.data as Body) {
        const before = event.firstDate < '2027-03-01';
        expect(event.totalDays).toBe(before ? 3 : 2);
        expect(event.days.map((d) => d.dayNumber)).toEqual(before ? [2, 3] : [1, 2]);
      }
      return queries;
    };
    const forTen = await run(small, 10);
    const forHundred = await run(large, 100);
    expect(forTen).toBeGreaterThan(0);
    expect(forHundred).toBe(forTen);
  }, 120_000);
});
