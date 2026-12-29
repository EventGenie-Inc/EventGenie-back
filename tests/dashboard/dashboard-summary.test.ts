import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { assign, createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { addEntry, get, makeActivity, post, prisma, put } from '../activity/helpers.js';
import { checkInService } from '../../src/modules/check-in/check-in.service.js';
import { DASHBOARD_CACHE_MS, cachedForUser, clearDashboardCache } from '../../src/modules/dashboard/dashboard-cache.util.js';
import {
  aggregates, cleanUpDashboard, dateOf, day, makeEvent, makeGuest, makeOrder, makeService, makeTodo, makeVendor, recordSql, summary, toMonday, type TestEvent,
} from './helpers.js';

// ─────────────────────────────────────────
//  EG-87, Round 1: GET /api/dashboard/summary. Every number against seeded
//  rows, and against the screen it comes from where there is one.
// ─────────────────────────────────────────

const PLAN = {
  eventCalendarEnabled: true, vendorMarketplace: true, vendorPublicPage: true, maxSeats: 20,
  emailCredits: 100, maxSmsPerMonth: 50, reminderRoundsPerPeriod: null, announcementsPerPeriod: 3,
};

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let tenantId: string;
let admin: Actor;
let unlocked: Actor;
let locked: Actor;
let vendorAdmin: Actor;
let plain: Actor;
let granted: Actor;
let running: TestEvent;
let grantedActivity: string;

const thisMonth = day(0).slice(0, 7);

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await saveTierConfigs(['FREE', 'ELEVATE']);
  await writeTierConfig('FREE', { eventCalendarEnabled: false });
  await writeTierConfig('ELEVATE', PLAN);

  ({ tenantId, admin } = await createOrganisation(tenantIds));
  await prisma.tenant.update({ where: { id: tenantId }, data: { creatorUserId: admin.id } });
  const event = (name: string, days: Parameters<typeof makeEvent>[3], opts = {}) => makeEvent(tenantId, admin.id, name, days, opts);
  const [draft, cancelled, , past, longPast, , online, , , far] = [
    await event('Draft', [{ date: day(5) }], { status: 'DRAFT' }),
    await event('Cancelled', [{ date: day(6) }], { status: 'CANCELLED' }),
    await event('Deleted', [{ date: day(4) }], { archived: true }),
    await event('Past', [{ date: day(-10) }]),
    await event('Long past', [{ date: day(-40) }]),
    (running = await event('Running', [{ date: day(-1), venue: 'The Barn' }, { date: day(1), venue: 'The Hall' }])),
    await event('Online', [{ date: day(3), online: true }]),
    await event('Third', [{ date: day(10) }]),
    await event('Last in', [{ date: day(30) }]),
    // Its one day inside the 30 days is deleted.
    await event('Far', [{ date: day(31) }, { date: day(2), archived: true }]),
    await event('No days', []),
  ];

  const host = await makeGuest(running, 'ACCEPTED', { yes: [0, 1], arrived: [0] });
  // Said yes to the first day, came on the second: a walk-in there.
  await makeGuest(running, 'ACCEPTED', { yes: [0], arrived: [1], guest: { hostGuestId: host.id } });
  await makeGuest(running, 'PENDING', { arrived: [0] });
  await makeGuest(running, 'DECLINED');
  // Not on any list: deleted, awaiting approval, turned down, invitation deleted.
  await makeGuest(running, 'ACCEPTED', { yes: [0], arrived: [0], guest: { isArchived: true } });
  await makeGuest(running, 'ACCEPTED', { yes: [0], arrived: [0], guest: { pendingApproval: true } });
  await makeGuest(running, 'PENDING', { guest: { registrationDeclinedAt: new Date() } });
  await makeGuest(running, 'ACCEPTED', { yes: [0], arrived: [0], invite: { isArchived: true } });
  // Two ticket holders, counted by their tickets alone.
  const holder = await makeGuest(running, 'ACCEPTED', { yes: [0, 1] });
  await makeOrder(running, { guestId: holder.id, tickets: ['VALID', 'VALID'], arrived: [0] });
  const buyer = await makeGuest(running, 'ACCEPTED', { yes: [0], guest: { source: 'TICKET_PURCHASE' } });
  await makeOrder(running, { guestId: buyer.id, admits: [1] });
  await makeOrder(running, { tickets: ['CANCELLED'] });
  await makeOrder(running, { status: 'REFUNDED' });
  // Registered: approved with a plus-one, who alone came; no approval needed,
  // came on a day they hadn't registered for. Not counted: one who has since
  // said no, one with a ticket (a ticket holder), one still to be approved.
  const registrant = (over = {}) => ({ selfRegisteredAt: new Date(), ...over });
  const approved = await makeGuest(running, 'ACCEPTED', { yes: [0, 1], guest: registrant({ registrationApprovedAt: new Date() }) });
  await makeGuest(running, 'ACCEPTED', { yes: [0, 1], arrived: [0], guest: { hostGuestId: approved.id } });
  await makeGuest(running, 'ACCEPTED', { yes: [0], arrived: [1], guest: registrant() });
  await makeGuest(running, 'DECLINED', { guest: registrant() });
  const registeredBuyer = await makeGuest(running, 'ACCEPTED', { yes: [0], guest: registrant() });
  await makeOrder(running, { guestId: registeredBuyer.id, admits: [0] });
  await makeGuest(running, 'ACCEPTED', { yes: [0], guest: registrant({ pendingApproval: true }) });
  // Far ahead counts; over, a draft and cancelled don't.
  await makeGuest(far, 'ACCEPTED', { yes: [0], guest: registrant() });
  await makeOrder(far, {});
  for (const event of [longPast, draft, cancelled]) {
    await makeGuest(event, 'ACCEPTED', { yes: [0], guest: registrant() });
    await makeOrder(event, {});
  }
  await makeGuest(past, 'ACCEPTED', { yes: [0], arrived: [0] });
  await makeGuest(longPast, 'ACCEPTED', { yes: [0], arrived: [0] });
  await makeGuest(online, 'ACCEPTED', { yes: [0] });
  await makeGuest(far, 'PENDING');
  await makeGuest(draft, 'PENDING');
  await makeGuest(cancelled, 'ACCEPTED', { yes: [0] });

  const listed = await makeVendor(tenantId, admin.id, { publicPageEnabled: true, pageSlug: `eg87-${randomUUID()}` });
  const hidden = await makeVendor(tenantId, admin.id, { isActive: false, publicPageEnabled: true, pageSlug: `eg87-${randomUUID()}` });
  const archived = await makeVendor(tenantId, admin.id, { isArchived: true });
  await makeVendor(tenantId, admin.id, { pageSlug: `eg87-${randomUUID()}` });
  await makeService(listed.id, admin.id, [false, false, true]);
  await makeService(listed.id, admin.id, [false], true);
  await makeService(hidden.id, admin.id, [false]);
  await makeService(archived.id, admin.id, [false]);

  [unlocked, locked, granted, vendorAdmin, plain] = [
    await createActor('EVENT_ADMIN', tenantId),
    await createActor('EVENT_ADMIN', tenantId),
    await createActor('EVENT_ADMIN', tenantId),
    await createActor('EVENT_VENDOR', tenantId),
    await createActor('EVENT_VENDOR', tenantId),
  ];
  await assign(tenantId, locked.id, running.id, admin.id);
  await assign(tenantId, locked.id, draft.id, admin.id);
  for (const space of [listed, archived]) await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: space.id, userId: vendorAdmin.id, createdBy: admin.id } });
  await prisma.user.update({ where: { id: (await createActor('EVENT_ADMIN', tenantId)).id }, data: { lockedAt: new Date() } });
  await prisma.user.update({ where: { id: (await createActor('EVENT_ADMIN', tenantId)).id }, data: { isActive: false, lockedAt: new Date() } });
  const invite = (expiresAt: string) =>
    prisma.teamInvite.create({
      data: { tenantId, email: `${randomUUID()}@test.invalid`, role: 'EVENT_ADMIN', eventIds: [], tokenHash: randomUUID(), expiresAt: dateOf(expiresAt), lastSentAt: new Date(), invitedByUserId: admin.id },
    });
  await invite(day(5));
  await invite(day(-5));

  // Money: this month's first and last days in, the days either side out.
  const [first, after] = [`${thisMonth}-01`, new Date(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5)), 1))];
  const lastDay = new Date(after.getTime() - 86_400_000).toISOString().slice(0, 10);
  const dayBefore = new Date(dateOf(first).getTime() - 86_400_000).toISOString().slice(0, 10);
  const days = [{ date: day(100), allDay: true }];
  const forVendor = await makeActivity(admin, { days, vendorSpaceId: listed.id });
  grantedActivity = await makeActivity(granted, { days });
  const unseen = await makeActivity(admin, { days });
  await addEntry(admin, forVendor, { direction: 'IN', amount: 5000, date: first });
  await addEntry(admin, forVendor, { direction: 'IN', amount: 9, date: dayBefore });
  await addEntry(admin, grantedActivity, { amount: 2000, date: lastDay });
  await addEntry(admin, grantedActivity, { amount: 9, date: after.toISOString().slice(0, 10) });
  await addEntry(admin, unseen, { amount: 300, status: 'PLANNED', date: day(0) });
  expect((await put(admin, `/api/activities/${grantedActivity}/money-access/${granted.id}`)).status).toBe(200);

  // Another organisation with one of everything, all of it this week.
  const other = await createOrganisation(tenantIds);
  const theirs = await makeEvent(other.tenantId, other.admin.id, 'Theirs', [{ date: day(0) }]);
  await makeGuest(theirs, 'ACCEPTED', { yes: [0], arrived: [0] });
  await makeGuest(theirs, 'ACCEPTED', { yes: [0], guest: { selfRegisteredAt: new Date() } });
  await makeOrder(theirs, { arrived: [0] });
  const theirVendor = await makeVendor(other.tenantId, other.admin.id, { publicPageEnabled: true, pageSlug: `eg87-${randomUUID()}` });
  await makeService(theirVendor.id, other.admin.id, [false]);
  await addEntry(other.admin, await makeActivity(other.admin, { days: [{ date: day(0), allDay: true }] }), { amount: 7, date: day(0) });
  // A link to another organisation's vendor gives nothing.
  await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: theirVendor.id, userId: plain.id, createdBy: admin.id } });
}, 120_000);

afterAll(async () => {
  await cleanUpDashboard(tenantIds);
  await restoreTiers();
}, 60_000);

beforeEach(() => {
  installFirebaseMock();
  clearDashboardCache();
});

const sections = async (actor: Actor) => Object.keys(await summary(actor)).sort();
const ALL = ['activities', 'credits', 'events', 'finances', 'guests', 'team', 'vendors'];
const without = (...names: string[]) => ALL.filter((name) => !names.includes(name));

describe('events', () => {
  it('counts by the status each shows, deleted ones left out, and finds the next three', async () => {
    const { events } = await summary(admin);
    expect(events.byStatus).toEqual({ DRAFT: 1, PUBLISHED: 6, COMPLETED: 2, CANCELLED: 1 });
    expect(events.upcoming.count).toBe(4);
    expect(events.upcoming.next).toEqual([
      { id: running.id, name: 'Running', firstDate: day(-1), nextDate: day(1), venue: 'The Barn', isOnline: false },
      { id: expect.any(String), name: 'Online', firstDate: day(3), nextDate: day(3), venue: null, isOnline: true },
      { id: expect.any(String), name: 'Third', firstDate: day(10), nextDate: day(10), venue: 'Test Hall', isOnline: false },
    ]);
    for (const [state, count] of Object.entries(events.byStatus)) {
      expect((await get(admin, `/api/events?state=${state}`)).body.data, state).toHaveLength(count as number);
    }
  });
});

describe('guests', () => {
  it('counts everyone once on live events, invited, registered or holding a ticket, and check-ins day by day', async () => {
    expect((await summary(admin)).guests).toEqual({
      // Four at Running, one Online, one Far.
      invited: 6,
      // Two and their one plus-one at Running, one Far.
      registered: 4,
      // Two, one and one at Running, one Far.
      ticketHolders: 5,
      total: 15,
      rsvps: { yes: 3, no: 1, waiting: 2 },
      // Invited 2 + 1 + 1, registered 2 + 2 + 1; tickets 2 × 2 days, and two
      // for a single day.
      checkIns: { expected: 15, checkedIn: 4, walkIns: 3 },
    });
  });

  it("adds up to the door lists' own counts", async () => {
    const total = { expected: 0, checkedIn: 0, walkIns: 0 };
    for (const dayId of running.dayIds) {
      const { counts, ticketCounts } = await checkInService.getDayRoster(running.id, dayId, 'TENANT_ADMIN', tenantId);
      total.expected += counts.expected + ticketCounts.valid;
      total.checkedIn += counts.arrivedExpected + ticketCounts.arrived;
      total.walkIns += counts.arrivedUnexpected;
    }
    // The locked event admin's: this event and a draft.
    expect((await summary(locked)).guests.checkIns).toEqual(total);
  });
});

describe('vendors', () => {
  it("a tenant admin's are the organisation's", async () => {
    expect((await summary(admin)).vendors).toEqual({ byStatus: { listed: 2, hidden: 1, archived: 1 }, services: 2, products: 3, livePages: 1 });
  });

  it("a vendor admin's are their own", async () => {
    expect((await summary(vendorAdmin)).vendors).toEqual({ byStatus: { listed: 1, hidden: 0, archived: 1 }, services: 1, products: 2, livePages: 1 });
  });

  it('no page is live once the plan has none, though its switch is still on', async () => {
    await writeTierConfig('ELEVATE', { ...PLAN, vendorPublicPage: false });
    try {
      expect((await summary(admin)).vendors.livePages).toBe(0);
    } finally {
      await writeTierConfig('ELEVATE', PLAN);
    }
  });
});

describe('team and credits', () => {
  it('members by role, active, paused and suspended, and the seats as /me has them', async () => {
    const { team } = await summary(admin);
    expect(team).toEqual({
      byRole: { TENANT_ADMIN: 1, EVENT_ADMIN: 4, EVENT_VENDOR: 2 },
      active: 6, paused: 1, suspended: 1,
      // Five active besides the creator, and one open invitation.
      seats: { used: 6, limit: 20 },
    });
    const { seatLimit } = (await get(admin, '/api/tenants/me')).body.data;
    expect(team.seats).toEqual({ used: seatLimit.currentCount, limit: seatLimit.limit });
  });

  it("what is left, bought ones included, as GET /api/credits has it, with the plan's monthly number", async () => {
    const { periodStart } = (await get(admin, '/api/credits')).body.data;
    await prisma.messageCreditUse.create({
      data: { tenantId, channel: 'EMAIL', creditType: 'EMAIL', pool: 'PLAN', reason: 'INVITATION', quantity: 30, periodStart: new Date(periodStart) },
    });
    const lot = { tenantId, creditType: 'SMS' as const };
    await prisma.creditPurchase.create({ data: { tenantId, amountCents: 0, lines: [], status: 'PAID', lots: { create: [{ ...lot, quantity: 25 }, { ...lot, quantity: 10, held: true }] } } });
    const { credits } = await summary(admin);
    expect(credits).toEqual({
      email: { left: 70, unlimited: false, monthlyAllowance: 100 },
      sms: { left: 75, unlimited: false, monthlyAllowance: 50, processing: 10 },
      reminderRounds: { left: null, unlimited: true, monthlyAllowance: null },
      announcements: { left: 3, unlimited: false, monthlyAllowance: 3 },
    });
    const own = (await get(admin, '/api/credits')).body.data;
    for (const type of ['email', 'sms', 'reminderRounds', 'announcements']) expect(credits[type].left, type).toBe(own[type].available);
  });
});

describe('activities', () => {
  it("this week's that the caller sees, and their own open to-dos", async () => {
    const org = await createOrganisation(tenantIds);
    const member = await createActor('EVENT_VENDOR', org.tenantId);
    const [monday, sunday] = [toMonday(), toMonday() + 6];
    const on = (...dates: number[]) => makeActivity(org.admin, { days: dates.map((n) => ({ date: day(n), allDay: true })) });
    const [first, last, unseen] = [await on(monday), await on(sunday), await on(monday)];
    // Either side of the week, and one that spans it with no day in it.
    const outside = [await on(monday - 1), await on(sunday + 1), await on(monday - 1, sunday + 1)];
    for (const id of [first, last, ...outside]) expect((await post(org.admin, `/api/activities/${id}/members`, { userId: member.id })).status).toBe(201);

    await makeTodo(first, member.id);
    await makeTodo(first, member.id, { dueDate: dateOf(day(-1)) });
    await makeTodo(first, member.id, { dueDate: dateOf(day(0)), dueTime: dateOf(day(0)) });
    await makeTodo(first, member.id, { dueDate: dateOf(day(sunday)) });
    await makeTodo(first, member.id, { dueDate: dateOf(day(sunday + 1)) });
    // Not theirs to do: done, deleted, on an activity they don't see, someone else's.
    await makeTodo(first, member.id, { dueDate: dateOf(day(-1)), status: 'DONE', doneAt: new Date(), doneByUserId: member.id });
    await makeTodo(first, member.id, { dueDate: dateOf(day(-1)), isArchived: true });
    await makeTodo(unseen, member.id, { dueDate: dateOf(day(-1)) });
    await makeTodo(first, org.admin.id, { dueDate: dateOf(day(-1)) });

    const week = { from: day(monday), to: day(sunday) };
    const answer = await summary(member);
    expect(answer).toEqual({ activities: { week, thisWeek: 2, todos: { open: 5, overdue: 2, dueThisWeek: 1 } } });
    expect((await get(member, `/api/calendar?from=${week.from}&to=${week.to}`)).body.data).toHaveLength(2);
    expect((await get(member, '/api/todos/mine')).body.data.todos.filter((t: { overdue: boolean }) => t.overdue)).toHaveLength(2);
    expect((await summary(org.admin)).activities).toEqual({ week, thisWeek: 3, todos: { open: 1, overdue: 1, dueThisWeek: 0 } });
  });
});

describe('finances', () => {
  const totals = (paidIn: number, paidOut: number, plannedOut = 0) => ({
    in: { planned: 0, paid: paidIn, total: paidIn },
    out: { planned: plannedOut, paid: paidOut, total: plannedOut + paidOut },
    balance: paidIn - paidOut,
    expectedBalance: paidIn - paidOut - plannedOut,
  });

  it('this month, across what each caller may see, as Finances has it', async () => {
    for (const [actor, expected] of [[admin, totals(5000, 2000, 300)], [granted, totals(0, 2000)], [vendorAdmin, totals(5000, 0)]] as const) {
      const { finances } = await summary(actor);
      expect(finances.totals).toEqual(expected);
      const own = (await get(actor, `/api/money/summary?from=${finances.from}&to=${finances.to}`)).body.data;
      expect(finances).toEqual({ from: own.from, to: own.to, currency: own.currency, totals: own.totals });
      expect([finances.from, finances.to.slice(0, 7)]).toEqual([`${thisMonth}-01`, thisMonth]);
    }
  });
});

describe('who sees what', () => {
  it('each role has exactly its sections, the rest absent', async () => {
    expect(await sections(admin)).toEqual(ALL);
    expect(await sections(unlocked)).toEqual(['activities', 'events', 'guests']);
    expect(await sections(locked)).toEqual(['activities', 'events', 'guests']);
    expect(await sections(granted)).toEqual(['activities', 'events', 'finances', 'guests']);
    expect(await sections(vendorAdmin)).toEqual(['activities', 'finances', 'vendors']);
    expect(await sections(plain)).toEqual(['activities']);
  });

  it('an unlocked event admin counts every event, a locked one only theirs', async () => {
    const [all, mine, theirs] = [await summary(admin), await summary(unlocked), await summary(locked)];
    expect([mine.events, mine.guests]).toEqual([all.events, all.guests]);
    expect(theirs.events.byStatus).toEqual({ DRAFT: 1, PUBLISHED: 1, COMPLETED: 0, CANCELLED: 0 });
    expect(theirs.events.upcoming).toMatchObject({ count: 1, next: [{ id: running.id }] });
    expect(theirs.guests).toMatchObject({ invited: 4, registered: 3, ticketHolders: 4, total: 11, rsvps: { yes: 2, no: 1, waiting: 1 } });
  });

  it('an organisation with nothing yet has zeros, not gaps', async () => {
    const org = await createOrganisation(tenantIds);
    const answer = await summary(org.admin);
    expect(Object.keys(answer).sort()).toEqual(ALL);
    expect(answer.events).toEqual({ byStatus: { DRAFT: 0, PUBLISHED: 0, COMPLETED: 0, CANCELLED: 0 }, upcoming: { count: 0, next: [] } });
    expect(answer.guests).toEqual({ invited: 0, registered: 0, ticketHolders: 0, total: 0, rsvps: { yes: 0, no: 0, waiting: 0 }, checkIns: { expected: 0, checkedIn: 0, walkIns: 0 } });
    expect(answer.finances.totals.balance).toBe(0);
  });

  it('without the calendar on the plan nobody has activities or finances', async () => {
    const org = await createOrganisation(tenantIds, 'FREE');
    expect(await sections(org.admin)).toEqual(without('activities', 'finances'));
    expect(await sections(await createActor('EVENT_VENDOR', org.tenantId))).toEqual([]);
  });

  it("a switched-off feature's section or credit is absent", async () => {
    try {
      vi.stubEnv('FEATURES_DISABLED', 'vendors,teamMembers,eventCalendar,sms,announcements');
      expect(await sections(admin)).toEqual(['credits', 'events', 'guests']);
      expect(Object.keys((await summary(admin)).credits)).toEqual(['email', 'reminderRounds']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('is for signed-in people of an organisation, and never kept by a browser', async () => {
    expect((await get(await createActor('SUPER_ADMIN', tenantId), '/api/dashboard/summary')).status).toBe(403);
    expect((await get({ ...admin, firebaseUid: 'nobody' }, '/api/dashboard/summary')).status).toBe(401);
    expect((await get(admin, '/api/dashboard/summary')).headers['cache-control']).toBe('no-store');
  });
});

describe('the cache', () => {
  afterAll(() => vi.restoreAllMocks());

  it('a second call within a minute runs no aggregate query; another user, and a minute later, run their own', async () => {
    let first: unknown;
    let second: unknown;
    expect(aggregates(await recordSql(async () => (first = await summary(admin)))).length).toBeGreaterThan(0);
    expect(aggregates(await recordSql(async () => (second = await summary(admin))))).toEqual([]);
    expect(second).toEqual(first);

    let theirs: unknown;
    expect(aggregates(await recordSql(async () => (theirs = await summary(unlocked)))).length).toBeGreaterThan(0);
    expect(Object.keys(theirs as object)).not.toContain('team');
    expect(aggregates(await recordSql(() => summary(admin)))).toEqual([]);

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + DASHBOARD_CACHE_MS + 1000);
    expect(aggregates(await recordSql(() => summary(admin))).length).toBeGreaterThan(0);
    clock.mockRestore();
  });

  it('what someone may see is asked every time: a change counts at once', async () => {
    const eventAdmin = await createActor('EVENT_ADMIN', tenantId);
    expect((await summary(eventAdmin)).events.byStatus.PUBLISHED).toBe(6);
    await assign(tenantId, eventAdmin.id, running.id, admin.id);
    expect((await summary(eventAdmin)).events.byStatus.PUBLISHED).toBe(1);
    await prisma.activityMoneyAccess.deleteMany({ where: { activityId: grantedActivity, userId: granted.id } });
    await prisma.activityMoneyAccess.create({ data: { activityId: grantedActivity, userId: granted.id, grantedByUserId: admin.id } });
    expect(await sections(granted)).toContain('finances');
    await prisma.activityMoneyAccess.deleteMany({ where: { activityId: grantedActivity, userId: granted.id } });
    expect(await sections(granted)).not.toContain('finances');
    await prisma.activityMoneyAccess.create({ data: { activityId: grantedActivity, userId: granted.id, grantedByUserId: admin.id } });
  });

  it('two calls at once share one read, and a failed one is forgotten', async () => {
    const compute = vi.fn(async () => 1);
    await Promise.all([cachedForUser('u', 'a', compute), cachedForUser('u', 'a', compute)]);
    expect(compute).toHaveBeenCalledTimes(1);
    await expect(cachedForUser('v', 'a', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await cachedForUser('v', 'a', async () => 2)).toBe(2);
  });
});

describe('speed', () => {
  it('sends the same number of queries however many events there are', async () => {
    const org = await createOrganisation(tenantIds);
    const eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
    const add = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const event = await makeEvent(org.tenantId, org.admin.id, `Event ${i}`, [{ date: day(i % 20) }]);
        await makeGuest(event, 'ACCEPTED', { yes: [0] });
        await makeGuest(event, 'ACCEPTED', { yes: [0], guest: { selfRegisteredAt: new Date() } });
        await makeOrder(event, {});
      }
    };
    const count = async (actor: Actor) => {
      clearDashboardCache();
      return (await recordSql(() => summary(actor))).length;
    };
    await add(3);
    const before = [await count(org.admin), await count(eventAdmin)];
    await add(25);
    expect([await count(org.admin), await count(eventAdmin)]).toEqual(before);
    expect((await summary(org.admin)).guests).toMatchObject({ invited: 28, registered: 28, ticketHolders: 28, total: 84 });
  });
});
