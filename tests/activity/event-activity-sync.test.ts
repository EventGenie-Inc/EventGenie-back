import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { createOrganisation, createCalendarEvent } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { activityOfEvent, cleanUp, del, feed, history, post, prisma, put, usePlans, whileHolding } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84: AN EVENT'S OWN ACTIVITY, KEPT IN STEP
//
//  Every route that makes or changes an event leaves exactly one activity
//  that matches it, in the same transaction; and the backfill gives one to
//  every event from before, however often it runs.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let tenantId: string;
let admin: Actor;
let superAdmin: Actor;

beforeAll(async () => {
  restoreTiers = await usePlans();
  ({ tenantId, admin } = await createOrganisation(tenantIds));
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const day = (label: string, date: string, start?: string, end?: string, venue = 'Town Hall') => ({
  label,
  date,
  ...(start && { startTime: `${date}T${start}:00` }),
  ...(end && { endTime: `${date}T${end}:00` }),
  location: venue,
  address: '1 Test Road, Cape Town',
});

const ok = (res: { status: number; body: unknown }, status = 200) => expect(res.status, JSON.stringify(res.body)).toBe(status);

const createEvent = async (name = 'Jazz Night') => {
  const res = await post(admin, '/api/events', { name, hostName: 'Us' });
  ok(res, 201);
  return res.body.data.id as string;
};

// What the activity should be, read from the event itself.
const expectInStep = async (eventId: string) => {
  const event = await prisma.event.findUniqueOrThrow({
    where: { id: eventId },
    include: { eventDays: { where: { isArchived: false }, orderBy: [{ date: 'asc' }, { startTime: 'asc' }] } },
  });
  expect(await prisma.activity.count({ where: { eventId } })).toBe(1);
  const activity = await activityOfEvent(eventId);
  expect(activity).toMatchObject({
    tenantId: event.tenantId,
    kind: 'EVENT',
    title: event.name,
    status: event.status === 'CANCELLED' ? 'CANCELLED' : 'PLANNED',
    isArchived: event.isArchived,
    firstDate: event.eventDays[0]?.date ?? null,
    lastDate: event.eventDays.at(-1)?.date ?? null,
  });
  expect(activity.days.map(({ eventDayId, date, allDay, startTime, endTime, location, isOnline }) => ({ eventDayId, date, allDay, startTime, endTime, location, isOnline }))).toEqual(
    event.eventDays.map((d) => ({
      eventDayId: d.id,
      date: d.date,
      allDay: !d.startTime && !d.endTime,
      startTime: d.startTime,
      endTime: d.endTime,
      location: d.location,
      isOnline: d.locationType === 'ONLINE',
    }))
  );
  return activity;
};

describe('every way an event changes', () => {
  it('created, its days added, moved and removed, renamed', async () => {
    const eventId = await createEvent();
    const first = await expectInStep(eventId);
    expect(first.days).toEqual([]);

    const added = await post(admin, `/api/events/${eventId}/days`, day('Friday', '2027-03-05', '18:00', '23:00'));
    ok(added, 201);
    ok(await post(admin, `/api/events/${eventId}/days`, day('Saturday', '2027-03-06')), 201);
    expect((await expectInStep(eventId)).days.map((d) => d.allDay)).toEqual([false, true]);

    ok(await put(admin, `/api/events/${eventId}/days/${added.body.data.id}`, { ...day('Friday', '2027-03-04', '19:30', '22:30', 'The Loft') }));
    const moved = await expectInStep(eventId);
    expect(moved.firstDate).toEqual(new Date('2027-03-04'));
    expect(moved.days[0]).toMatchObject({ location: 'The Loft', startTime: new Date('2027-03-04T19:30:00Z') });

    ok(await del(admin, `/api/events/${eventId}/days/${added.body.data.id}`));
    expect((await expectInStep(eventId)).days).toHaveLength(1);

    ok(await put(admin, `/api/events/${eventId}`, { name: 'Jazz Night II' }));
    expect((await expectInStep(eventId)).title).toBe('Jazz Night II');
    // The same activity throughout.
    expect((await activityOfEvent(eventId)).id).toBe(first.id);
  }, 60_000);

  it('the full update: name and days in one save, an online day too', async () => {
    const eventId = await createEvent();
    const saved = await post(admin, `/api/events/${eventId}/days`, day('One', '2027-03-05'));
    ok(await put(admin, `/api/events/${eventId}/full`, {
      event: { name: 'Renamed in full' },
      days: [
        { id: saved.body.data.id, ...day('One', '2027-03-07', '09:00', '10:00') },
        { label: 'Two', date: '2027-03-08', locationType: 'ONLINE', onlineUrl: 'https://meet.example.com/secret' },
      ],
    }));
    const activity = await expectInStep(eventId);
    expect(activity.title).toBe('Renamed in full');
    expect(activity.days.map((d) => d.isOnline)).toEqual([false, true]);
    // The link is for guests: it never reaches the activity.
    expect(JSON.stringify(activity)).not.toContain('meet.example.com');
  }, 60_000);

  it('published and cancelled; a finished event reads as done', async () => {
    const eventId = await createEvent();
    ok(await post(admin, `/api/events/${eventId}/days`, day('One', '2027-03-05')), 201);
    ok(await post(admin, `/api/events/${eventId}/publish`));
    await expectInStep(eventId);
    ok(await post(admin, `/api/events/${eventId}/cancel`, {}));
    expect((await expectInStep(eventId)).status).toBe('CANCELLED');

    const past = await createCalendarEvent(tenantId, admin.id, [{ date: '2025-03-05' }]);
    ok(await put(admin, `/api/events/${past.id}`, { name: 'Last year', hostName: 'Us' }));
    expect((await expectInStep(past.id)).status).toBe('PLANNED');
    const res = await feed(admin, '2025-03-01', '2025-03-31');
    expect(res.body.data).toMatchObject([{ title: 'Last year', status: 'DONE', event: { id: past.id, status: 'COMPLETED' } }]);
  }, 60_000);

  it('archived and restored: off the calendar, then back as the same activity', async () => {
    const eventId = await createEvent('Comes back');
    ok(await post(admin, `/api/events/${eventId}/days`, day('One', '2027-04-05')), 201);
    const { id } = await expectInStep(eventId);
    ok(await del(admin, `/api/events/${eventId}`));
    expect((await expectInStep(eventId)).isArchived).toBe(true);
    expect((await feed(admin, '2027-04-01', '2027-04-30')).body.data).toEqual([]);
    ok(await post(superAdmin, `/api/events/${eventId}/reactivate`));
    expect((await expectInStep(eventId)).id).toBe(id);
    expect((await feed(admin, '2027-04-01', '2027-04-30')).body.data).toMatchObject([{ id }]);
  }, 60_000);

  it('duplicated: the copy has its own, on the moved dates; the source keeps its', async () => {
    const eventId = await createEvent('Original');
    ok(await post(admin, `/api/events/${eventId}/days`, day('One', '2027-03-05', '18:00', '23:00')), 201);
    const source = await expectInStep(eventId);
    const res = await post(admin, `/api/events/${eventId}/duplicate`, { name: 'Copy', firstDate: '2027-05-05' });
    ok(res, 201);
    const copy = await prisma.event.findFirstOrThrow({ where: { tenantId, name: 'Copy' } });
    const activity = await expectInStep(copy.id);
    expect(activity.id).not.toBe(source.id);
    expect(activity.firstDate).toEqual(new Date('2027-05-05'));
    expect(await expectInStep(eventId)).toEqual(source);
  }, 60_000);

  it('made by the wizard', async () => {
    ok(await put(admin, '/api/event-drafts/current', { currentStep: 4, payload: { name: 'Wizard', hostName: 'Us', days: [day('One', '2027-03-05', '10:00', '11:00')] } }));
    const res = await post(admin, '/api/event-drafts/current/materialize');
    ok(res, 201);
    expect((await expectInStep(res.body.data.event.id)).days).toHaveLength(1);
  }, 60_000);

  it('in the same transaction: a sync that fails leaves the event as it was', async () => {
    const eventId = await createEvent('Before');
    // The database refuses the activity's change, so the event's goes too.
    await prisma.$executeRawUnsafe(`ALTER TABLE "Activity" ADD CONSTRAINT "eg84_test_refuse" CHECK ("title" <> 'Refused name')`);
    try {
      expect((await put(admin, `/api/events/${eventId}`, { name: 'Refused name' })).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "Activity" DROP CONSTRAINT "eg84_test_refuse"`);
    }
    expect((await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).name).toBe('Before');
    await expectInStep(eventId);
  }, 60_000);

  it('takes turns with another save of the same event', async () => {
    const event = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-05' }]);
    const { early } = await whileHolding(
      'Event',
      event.id,
      () => prisma.$transaction((tx) => syncEventActivity(tx, event.id, admin.id)),
      async () => (await prisma.activity.count({ where: { eventId: event.id } })) > 0
    );
    expect(early).toBe(false);
    await expectInStep(event.id);
  }, 30_000);

  it('records what changed, once, and nothing for a save that changed nothing it shows', async () => {
    const eventId = await createEvent('Recorded');
    const { id } = await activityOfEvent(eventId);
    ok(await put(admin, `/api/events/${eventId}`, { name: 'Recorded again' }));
    ok(await put(admin, `/api/events/${eventId}`, { description: 'Not on the calendar' }));
    const entries = await history(id);
    expect(entries.map((e) => [e.action, e.actorUserId, e.actorEmail])).toEqual([
      ['EVENT_SYNCED', admin.id, admin.email],
      ['EVENT_SYNCED', admin.id, admin.email],
    ]);
    expect(entries[0]!.before).toBeNull();
    expect(entries[1]).toMatchObject({ before: { title: 'Recorded' }, after: { title: 'Recorded again' } });
    // An organisation's own event edit still leaves nothing in the super
    // admin's log.
    expect(await prisma.adminAuditEntry.count({ where: { actorUserId: admin.id } })).toBe(0);
  }, 60_000);
});

describe('the backfill migration', () => {
  const statements = readFileSync('prisma/migrations/20261228110100_eg_84_activity_backfill/migration.sql', 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const run = async () => {
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);
  };

  it('gives every event one, twice over with no duplicates and no change, and corrects one left behind', async () => {
    // Straight to the table, as an event from before this release.
    const live = await createCalendarEvent(tenantId, admin.id, [
      { date: '2027-03-05', start: '18:00', end: '23:00' },
      { date: '2027-03-06' },
      { date: '2027-03-07', online: true },
      { date: '2027-03-09', archived: true },
    ]);
    const cancelled = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-05' }], { status: 'CANCELLED' });
    const archived = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-05' }], { archived: true });
    const noDays = await createCalendarEvent(tenantId, admin.id, []);
    const all = [live, cancelled, archived, noDays];
    expect(await prisma.activity.count({ where: { eventId: { in: all.map((e) => e.id) } } })).toBe(0);

    await run();
    const first = [];
    for (const event of all) first.push(await expectInStep(event.id));
    await run();
    for (const [i, event] of all.entries()) expect(await expectInStep(event.id)).toEqual(first[i]);

    // Changed by a server that didn't know about activities.
    await prisma.event.update({ where: { id: live.id }, data: { name: 'Changed since' } });
    await prisma.eventDay.updateMany({ where: { eventId: live.id, label: 'Day 1' }, data: { isArchived: true } });
    await run();
    expect((await expectInStep(live.id)).id).toBe(first[0]!.id);
    // What the backfill wrote is what the sync would: nothing left to change.
    await prisma.$transaction((tx) => syncEventActivity(tx, live.id, admin.id));
    expect(await history(first[0]!.id)).toEqual([]);
  }, 60_000);
});
