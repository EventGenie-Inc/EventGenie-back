import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { Prisma } from '@prisma/client';
import { assign, createEventWithDay, headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { buildPassPayload } from '../../src/modules/check-in-pass/check-in-pass-token.util.js';
import { type DayRoster } from '../../src/modules/check-in/check-in.types.js';
import { DOOR_COUNTED_EVERY_MS } from '../../src/modules/check-in/door-counts.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { rsvpService } from '../../src/modules/rsvp/rsvp.service.js';
import { ticketStockRepository } from '../../src/modules/ticket-order/ticket-stock.repository.js';
import { createShortCache } from '../../src/shared/utils/short-cache.util.js';
import { cleanupTicketSalesFixtures, createOrg } from '../ticket-sales/helpers.js';
import { buyAndPay, prisma, sellingEvent, sendWebhook, type Selling } from '../ticket-sales/orders-helpers.js';

// ─────────────────────────────────────────
//  THE SCANNER'S NUMBERS (EG-80, Round 3c; door-counts.ts)
//
//  GET …/check-in/days/:dayId/counts: { arrived, expected, walkIns }, the
//  door list's own numbers for the day, counted once a second for every
//  scanner that asks. The cache runs here as it does in production.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

beforeEach(() => installFirebaseMock());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(cleanupTicketSalesFixtures);

const wait = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
const door = (eventId: string, dayId: string) => `/api/events/${eventId}/check-in/days/${dayId}`;
const get = (path: string, actor: Actor) => request(app).get(path).set(headersFor(actor));

const asked = async (s: Selling, dayId: string) => {
  const res = await get(`${door(s.ev.eventId, dayId)}/counts`, s.org.admin);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { arrived: number; expected: number; walkIns: number };
};
// The same numbers, added up by hand from the door list's rows. Its own totals
// share a query with the counts, so they are checked as well, not trusted.
const listed = async (s: Selling, dayId: string) => {
  const { counts, ticketCounts, guests, tickets } = (await get(door(s.ev.eventId, dayId), s.org.admin)).body.data as DayRoster;
  const numbers = {
    arrived: [...guests, ...tickets].filter((r) => r.checkedIn).length,
    expected: guests.filter((g) => g.rsvp === 'YES').length + tickets.length,
    walkIns: guests.filter((g) => g.checkedIn && g.rsvp !== 'YES').length,
  };
  expect({ arrived: counts.arrived + ticketCounts.arrived, expected: counts.expected + ticketCounts.valid, walkIns: counts.arrivedUnexpected }).toEqual(numbers);
  return numbers;
};

const scan = async (s: Selling, dayId: string, ticketId: string): Promise<string> => {
  const res = await request(app).post(`/api/events/${s.ev.eventId}/check-in/scan`).set(headersFor(s.org.admin)).send({ eventDayId: dayId, payload: buildPassPayload({ id: ticketId, kind: 'TICKET' }) });
  return res.body.data.result;
};
const checkInGuest = async (s: Selling, dayId: string, guestId: string) => {
  expect((await request(app).post(door(s.ev.eventId, dayId)).set(headersFor(s.org.admin)).send({ guestId })).status).toBe(201);
};
const undo = async (s: Selling, dayId: string, what: string) => {
  expect((await request(app).delete(`${door(s.ev.eventId, dayId)}/${what}`).set(headersFor(s.org.admin))).body.data.removed).toBe(true);
};

const invite = async (s: Selling, firstName: string, answer: 'yes' | 'no' | null, plusOneNames: string[] = []) => {
  const { guest, invite: made } = await guestRepository.createWithInvite(s.ev.eventId, s.org.admin.id, { firstName, surname: 'Khumalo', email: `${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: s.ev.dayIds, plusOnesAllowed: 1 });
  if (answer) await rsvpService.submit({ token: made.token, attending: answer === 'yes', attendingDayIds: answer === 'yes' ? s.ev.dayIds : [], plusOneNames });
  return guest.id;
};

// The statements that count who is in: one for each count of the day.
// The whole text, with the pieces a statement is built from.
type RawCall = [TemplateStringsArray, ...unknown[]];
const textOf = (call: RawCall): string => Prisma.sql(...call).sql;
const isCount = (call: RawCall): boolean => /'CANCELLED', 'REFUNDED', 'REVERSED'/.test(textOf(call));
const watchQueries = () => {
  const spy = vi.spyOn(prisma, '$queryRaw');
  return { counts: () => (spy.mock.calls as unknown as RawCall[]).filter(isCount).length, all: () => (spy.mock.calls as unknown as RawCall[]).map(textOf) };
};
// Counting stops until `release`; everything else goes on.
const holdCounts = () => {
  const real = prisma.$queryRaw.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
  let release = (): void => {};
  const held = new Promise<void>((r) => { release = r; });
  vi.spyOn(prisma, '$queryRaw').mockImplementation(((...args: unknown[]) => (isCount(args as RawCall) ? held.then(() => real(...args)) : real(...args))) as never);
  return release;
};

describe('the numbers', () => {
  // Day 1 has a capacity, so its sales keep a counter; Day 2 has none.
  let s: Selling;
  let tickets: { id: string }[];
  let naledi: string;
  let bongani: string;
  beforeAll(async () => {
    installFirebaseMock();
    s = await sellingEvent();
    await prisma.eventDay.update({ where: { id: s.ev.dayIds[0]! }, data: { capacity: 500 } });
    ({ tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 4 }]));
    naledi = await invite(s, 'Naledi', 'yes', ['Ayanda']);
    await invite(s, 'André', 'no');
    bongani = await invite(s, 'Bongani', null);
    expect((await prisma.eventDayTicketCount.findMany({ where: { eventDayId: { in: s.ev.dayIds } } })).map((r) => [r.eventDayId, r.soldCount, r.attendingCount])).toEqual([[s.ev.dayIds[0], 4, 2]]);
  });

  it.each([['kept in a counter', 0], ['counted afresh', 1]])('are right straight after each scan, undo and walk-in, and are the door list’s (sales %s)', async (_, i) => {
    const dayId = s.ev.dayIds[i]!;
    const steps: [string, () => Promise<unknown>, [arrived: number, walkIns: number]][] = [
      ['nobody yet', async () => {}, [0, 0]],
      ['a ticket', async () => expect(await scan(s, dayId, tickets[0]!.id)).toBe('GREEN'), [1, 0]],
      ['another', async () => expect(await scan(s, dayId, tickets[1]!.id)).toBe('GREEN'), [2, 0]],
      ['the same one again', async () => expect(await scan(s, dayId, tickets[1]!.id)).toBe('AMBER'), [2, 0]],
      ['a guest who said yes', () => checkInGuest(s, dayId, naledi), [3, 0]],
      ['a walk-in, who never answered', () => checkInGuest(s, dayId, bongani), [4, 1]],
      ['a ticket undone', () => undo(s, dayId, `tickets/${tickets[0]!.id}`), [3, 1]],
      ['the walk-in undone', () => undo(s, dayId, `guests/${bongani}`), [2, 0]],
    ];
    for (const [what, change, [arrived, walkIns]] of steps) {
      await change();
      // Asked at once: well inside the second the last count is kept for.
      expect(await asked(s, dayId), what).toEqual({ arrived, expected: 6, walkIns });
      expect(await listed(s, dayId), what).toEqual({ arrived, expected: 6, walkIns });
    }
  });

  it('leave out a ticket cancelled, refunded or charged back after its scan, and keep one whose chargeback is open', async () => {
    const [dayId] = s.ev.dayIds as [string];
    const buy = async () => {
      const { orderId, tickets: [t] } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
      expect(await scan(s, dayId, t!.id)).toBe('GREEN');
      return prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
    };
    const cancelled = await buy();
    const refunded = await buy();
    const chargedBack = await buy();
    const disputed = await buy();
    const before = await asked(s, dayId);

    expect((await request(app).post(`/api/events/${s.ev.eventId}/ticket-sales/orders/${cancelled.id}/cancel`).set(headersFor(s.org.admin)).send({ reason: 'Asked to' })).status).toBe(200);
    await sendWebhook('refund.processed', { id: 9_300_001, transaction_reference: refunded.paidReference, amount: refunded.totalCents, currency: 'ZAR', status: 'processed' });
    const dispute = (order: typeof disputed, id: number) => ({ id, transaction: { reference: order.paidReference }, amount: order.totalCents, currency: 'ZAR' });
    await sendWebhook('charge.dispute.resolve', { ...dispute(chargedBack, 9_300_002), resolution: 'merchant-accepted' });
    await sendWebhook('charge.dispute.create', dispute(disputed, 9_300_003));
    const now = await Promise.all([cancelled, refunded, chargedBack, disputed].map(({ id }) => prisma.ticketOrder.findUniqueOrThrow({ where: { id }, select: { status: true, tickets: { select: { status: true } } } })));
    expect(now.map((o) => [o.status, o.tickets[0]!.status])).toEqual([['PAID', 'CANCELLED'], ['REFUNDED', 'REFUNDED'], ['REVERSED', 'REVERSED'], ['UNDER_REVIEW', 'VALID']]);

    // Not check-ins, so nothing hurries the count: the next second's has them.
    await wait(DOOR_COUNTED_EVERY_MS);
    expect(await asked(s, dayId)).toEqual({ arrived: before.arrived - 3, expected: before.expected - 3, walkIns: before.walkIns });
    // The other day too, where none of them was scanned.
    for (const day of s.ev.dayIds) expect(await listed(s, day)).toEqual(await asked(s, day));
  });

  it('take who is expected from the day’s counter, and only count tickets and guests where there is none', async () => {
    const [kept, fresh] = s.ev.dayIds as [string, string];
    const counter = await prisma.eventDayTicketCount.findUniqueOrThrow({ where: { eventDayId: kept } });
    await prisma.eventDayTicketCount.update({ where: { eventDayId: kept }, data: { soldCount: 7000, attendingCount: 80 } });
    await wait(DOOR_COUNTED_EVERY_MS);
    try {
      const queries = watchQueries();
      expect((await asked(s, kept)).expected).toBe(7080);
      const countsEveryTicket = () => queries.all().filter((q) => /FROM "TicketOrderItem"/.test(q)).length;
      expect(countsEveryTicket()).toBe(0);
      await asked(s, fresh);
      expect(countsEveryTicket()).toBe(1);
    } finally {
      await prisma.eventDayTicketCount.update({ where: { eventDayId: kept }, data: { soldCount: counter.soldCount, attendingCount: counter.attendingCount } });
    }
  });
});

describe('one count for every scanner', () => {
  let s: Selling;
  let dayId: string;
  beforeAll(async () => {
    installFirebaseMock();
    s = await sellingEvent();
    dayId = s.ev.dayIds[0]!;
  });

  it('100 phones asking at once run one count', async () => {
    // The clock stands still, so a slow laptop can't stretch the second.
    vi.useFakeTimers({ toFake: ['Date'] });
    const queries = watchQueries();
    const answers = await Promise.all(Array.from({ length: 100 }, () => asked(s, dayId)));
    expect(queries.counts()).toBe(1);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  });

  it('a busy gate: a count a second at most, and every phone sees its own scan', async () => {
    const PHONES = 5;
    const { tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 10 }]);
    const { tickets: more } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 10 }]);
    const queue = [...tickets, ...more];
    await wait(DOOR_COUNTED_EVERY_MS);
    const queries = watchQueries();
    const started = performance.now();
    let done = 0;
    await Promise.all(Array.from({ length: PHONES }, async () => {
      for (let t = queue.pop(); t; t = queue.pop()) {
        expect(await scan(s, dayId, t.id)).toBe('GREEN');
        const inByNow = ++done;
        expect((await asked(s, dayId)).arrived).toBeGreaterThanOrEqual(inByNow);
      }
    }));
    const seconds = (performance.now() - started) / DOOR_COUNTED_EVERY_MS;
    expect(queries.counts()).toBeLessThanOrEqual(Math.floor(seconds) + 1);
    expect(queries.counts()).toBeLessThan(20); // not one for each of the 20 scans
    expect((await asked(s, dayId)).arrived).toBe(20);
  });

  it('a count that ran while a check-in was being saved is not the one its phone gets', async () => {
    const { tickets: [ticket] } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    const guestId = await invite(s, 'Naledi', 'yes');
    const before = (await asked(s, dayId)).arrived;
    vi.useFakeTimers({ toFake: ['Date'] });
    // Another phone asks in the moment before the database has it. That count
    // is then the newest, with 50 ms of its second left.
    const crossing = (table: object, write: string) => {
      const real = (table as Record<string, (...args: unknown[]) => Promise<unknown>>)[write]!;
      vi.spyOn(table as Record<string, (...args: unknown[]) => Promise<unknown>>, write).mockImplementationOnce(async (...args) => {
        vi.setSystemTime(Date.now() + DOOR_COUNTED_EVERY_MS);
        await asked(s, dayId);
        vi.setSystemTime(Date.now() + DOOR_COUNTED_EVERY_MS - 50);
        return real(...args);
      });
    };
    const steps: [string, object, string, () => Promise<unknown>, number][] = [
      ['a scan', prisma.ticketCheckIn, 'create', async () => expect(await scan(s, dayId, ticket!.id)).toBe('GREEN'), before + 1],
      ['its undo', prisma.ticketCheckIn, 'deleteMany', () => undo(s, dayId, `tickets/${ticket!.id}`), before],
      ['a guest by hand', prisma.checkIn, 'create', () => checkInGuest(s, dayId, guestId), before + 1],
      ['their undo', prisma.checkIn, 'deleteMany', () => undo(s, dayId, `guests/${guestId}`), before],
    ];
    for (const [what, table, write, change, arrived] of steps) {
      crossing(table, write);
      await change();
      expect((await asked(s, dayId)).arrived, what).toBe(arrived);
    }
  });
});

describe('scanning', () => {
  it('never waits for a count and never runs one, and a count that fails harms nothing', async () => {
    const s = await sellingEvent();
    const dayId = s.ev.dayIds[0]!;
    const { tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 3 }]);
    const guestId = await invite(s, 'Naledi', 'yes');

    const release = holdCounts();
    const stuck = asked(s, dayId); // a count that doesn't come back
    await wait(300);
    const scans = (async () => {
      expect(await scan(s, dayId, tickets[0]!.id)).toBe('GREEN');
      await checkInGuest(s, dayId, guestId);
      await undo(s, dayId, `guests/${guestId}`);
      await undo(s, dayId, `tickets/${tickets[0]!.id}`);
      return 'done';
    })();
    expect(await Promise.race([scans, wait(20_000).then(() => 'still waiting')])).toBe('done');
    release();
    await stuck;

    vi.restoreAllMocks();
    installFirebaseMock();
    const queries = watchQueries();
    expect(await scan(s, dayId, tickets[1]!.id)).toBe('GREEN');
    await wait(DOOR_COUNTED_EVERY_MS + 200);
    expect(queries.all()).toEqual([]); // not even later, on its own

    // The database fails one count. Whoever waited for it is told; the next
    // to ask gets a new one.
    vi.restoreAllMocks();
    installFirebaseMock();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('the count failed'));
    expect((await get(`${door(s.ev.eventId, dayId)}/counts`, s.org.admin)).status).toBe(500);
    expect(await scan(s, dayId, tickets[2]!.id)).toBe('GREEN');
    expect(await asked(s, dayId)).toEqual({ arrived: 2, expected: 4, walkIns: 0 });
  });
});

describe('who may ask', () => {
  it('exactly who may open the door list, whatever is kept for someone else', async () => {
    const s = await sellingEvent();
    const { eventId, dayIds } = s.ev;
    const { event: elsewhere, day: anotherDay } = await createEventWithDay(s.org.tenantId, s.org.admin.id);
    const other = await createOrg();
    const { eventAdmin } = s.org;
    // Kept, so a leak would be answered from memory.
    expect((await get(`${door(eventId, dayIds[0]!)}/counts`, eventAdmin)).status).toBe(200);

    const tries: [string, string, Actor | null, number][] = [
      ['a member not tied to any event', door(eventId, dayIds[0]!), eventAdmin, 200],
      ['signed out', door(eventId, dayIds[0]!), null, 401],
      ['another organisation', door(eventId, dayIds[0]!), other.admin, 404],
      ['a day of another event', door(eventId, anotherDay.id), s.org.admin, 404],
      ['the day under another event', door(elsewhere.id, dayIds[0]!), s.org.admin, 404],
      ['no such day', door(eventId, 'nope'), s.org.admin, 404],
    ];
    const check = async () => {
      for (const [who, path, actor, status] of tries) {
        const [list, counts] = await Promise.all([path, `${path}/counts`].map((p) => (actor ? get(p, actor) : request(app).get(p))));
        expect([list!.status, counts!.status], who).toEqual([status, status]);
        if (status !== 200) expect(counts!.body, who).toEqual(list!.body);
      }
    };
    await check();
    // A member assigned to the other event only.
    await assign(s.org.tenantId, eventAdmin.id, elsewhere.id, s.org.admin.id);
    tries[0]![3] = 404;
    await check();
    tries.shift();
    // Reading stays allowed on a draft and a cancelled event, as the list.
    for (const status of ['DRAFT', 'CANCELLED'] as const) {
      await prisma.event.update({ where: { id: eventId }, data: { status } });
      const res = await get(`${door(eventId, dayIds[0]!)}/counts`, s.org.admin);
      expect([res.status, res.headers['cache-control']], status).toEqual([200, 'no-store']);
    }
    await prisma.event.update({ where: { id: eventId }, data: { isArchived: true } });
    expect((await get(`${door(eventId, dayIds[0]!)}/counts`, s.org.admin)).status).toBe(404);
  });
});

describe('a short cache whose key has changed', () => {
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('gives whoever asks after it one load that started after it, when the time is up', async () => {
    vi.useFakeTimers();
    let loads = 0;
    const cache = createShortCache<number>(() => 1000);
    const ask = () => cache.get('day', async () => ++loads);
    expect(await ask()).toBe(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(await ask()).toBe(1); // nothing changed: the same one

    cache.changed('day');
    cache.changed('another day'); // nobody has asked about it: nothing to do
    const answers: number[] = [];
    void ask().then((n) => answers.push(n));
    await vi.advanceTimersByTimeAsync(300);
    void ask().then((n) => answers.push(n));
    await vi.advanceTimersByTimeAsync(299);
    expect([loads, answers]).toEqual([1, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect([loads, answers]).toEqual([2, [2, 2]]);
    expect(await ask()).toBe(2); // kept for its own second
  });

  it('shares the load of somebody who came just as the time was up', async () => {
    vi.useFakeTimers();
    let loads = 0;
    const cache = createShortCache<number>(() => 1000);
    const ask = () => cache.get('day', async () => ++loads);
    await ask();
    cache.changed('day');
    const waiting = ask();
    vi.setSystemTime(Date.now() + 1000); // the clock is there before the timer
    expect(await ask()).toBe(2);
    cache.changed('day'); // and again: the waiting one is still served by that load
    await vi.advanceTimersByTimeAsync(1000);
    expect(await waiting).toBe(2);
    expect(loads).toBe(2);
  });

  it('keeps no failure: the next to ask starts a load at once', async () => {
    vi.useFakeTimers();
    const cache = createShortCache<string>(() => 1000);
    await expect(cache.get('day', async () => { throw new Error('down'); })).rejects.toThrow('down');
    await settle();
    expect(await cache.get('day', async () => 'up')).toBe('up');
  });
});
