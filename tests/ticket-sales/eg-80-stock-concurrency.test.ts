import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { type Prisma } from '@prisma/client';
import { installFirebaseMock } from '../helpers/team.js';
import { ticketStockRepository } from '../../src/modules/ticket-order/ticket-stock.repository.js';
import { eventDayRepository } from '../../src/modules/event-day/event-day.repository.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { checkout, fakePaystack, latestReference, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  STOCK UNDER LOAD (EG-80, Round 2, fixes 2 and 3)
//
//  Every path takes its rows in one order (ticket-stock.repository.ts), so
//  no two wait on each other; the stock is one conditional UPDATE, so sold
//  plus held can't pass it; and nothing locks the event or its days, so
//  checkouts for one event run side by side.
//
//  A race can pass by luck, so where it matters the test holds the lock
//  itself, or keeps every buyer at the gate until all have read the stock.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => installFirebaseMock());

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTicketSalesFixtures();
});

const DAY2 = 1;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const setCapacity = (s: Selling, day: number, capacity: number) => prisma.eventDay.update({ where: { id: s.ev.dayIds[day]! }, data: { capacity } });
const typeOf = (id: string) => prisma.ticket.findUniqueOrThrow({ where: { id }, select: { soldCount: true, heldCount: true } });
const buy = async (s: Selling, items: { ticketTypeId: string; quantity: number }[]) => {
  const res = await checkout(s, items);
  expect(res.status).toBe(201);
  return latestReference(res.body.data.orderId);
};

// Runs `during` while `lock` is held by another transaction.
const whileLocked = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>, during: () => Promise<void>): Promise<void> => {
  await prisma.$transaction(
    async (tx) => {
      await lock(tx);
      await during();
    },
    { timeout: 30_000 }
  );
};
// NO KEY UPDATE, as a plain UPDATE takes: it lets the inserts naming a type
// (their foreign keys) past, so what waits is the change of its stock.
const isFree = async (table: 'Ticket' | 'EventDayTicketCount', id: string): Promise<boolean> => {
  try {
    if (table === 'Ticket') await prisma.$queryRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${id} FOR NO KEY UPDATE NOWAIT`;
    else await prisma.$queryRaw`SELECT 1 FROM "EventDayTicketCount" WHERE "eventDayId" = ${id} FOR NO KEY UPDATE NOWAIT`;
    return true;
  } catch {
    return false;
  }
};
// Some transaction is waiting for a lock now (this database is the run's own).
const untilSomeoneWaits = async (): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0) return;
    await sleep(50);
  }
  throw new Error('nothing waited for the lock');
};

// Every number the stock holds, against the orders themselves.
const booksBalance = async (s: Selling): Promise<void> => {
  const orders = await prisma.ticketOrder.findMany({ where: { eventId: s.ev.eventId }, include: { items: true, tickets: true } });
  for (const id of [s.general, s.saturday]) {
    const sold = orders.flatMap((o) => o.tickets).filter((t) => t.ticketTypeId === id && t.status === 'VALID').length;
    const held = orders.filter((o) => o.holdReleasedAt === null).flatMap((o) => o.items).filter((i) => i.ticketTypeId === id).reduce((n, i) => n + i.quantity, 0);
    expect(await typeOf(id)).toEqual({ soldCount: sold, heldCount: held });
  }
  const real = await eventDayRepository.countTicketsByDay(s.ev.dayIds, true);
  for (const row of await prisma.eventDayTicketCount.findMany({ where: { eventDayId: { in: s.ev.dayIds } } })) {
    expect({ sold: row.soldCount, held: row.heldCount }).toEqual(real.get(row.eventDayId) ?? { sold: 0, held: 0 });
  }
};

describe('one lock order', () => {
  it.each(['a checkout', 'a confirmation', 'a release'])('%s waiting for a type holds no later type and no day', async (who) => {
    const s = await sellingEvent();
    await setCapacity(s, 0, 50);
    await setCapacity(s, DAY2, 50);
    const both = [{ ticketTypeId: s.general, quantity: 1 }, { ticketTypeId: s.saturday, quantity: 1 }];
    const reference = await buy(s, both);
    const data = who === 'a confirmation' ? fakePaystack.pay(reference) : null;
    const [first, second] = [s.general, s.saturday].sort() as [string, string];

    let work: Promise<unknown> | undefined;
    await whileLocked(
      (tx) => tx.$queryRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${first} FOR NO KEY UPDATE`,
      async () => {
        work =
          who === 'a checkout'
            ? checkout(s, both).then((r) => r.status)
            : who === 'a confirmation'
              ? sendWebhook('charge.success', data!).then((r) => r.status)
              : ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]).then((r) => r.expired);
        await untilSomeoneWaits();
        expect(await isFree('Ticket', second)).toBe(true);
        for (const id of s.ev.dayIds) expect(await isFree('EventDayTicketCount', id)).toBe(true);
      }
    );
    expect(await work).toBe(who === 'a checkout' ? 201 : who === 'a confirmation' ? 200 : 1);
    await booksBalance(s);
  });

  it('a payment is confirmed while a checkout of the same event is still being written', async () => {
    const s = await sellingEvent();
    const data = fakePaystack.pay(await buy(s, [{ ticketTypeId: s.general, quantity: 1 }]));
    // What every insert naming the event holds until its transaction ends.
    await whileLocked(
      (tx) => tx.$queryRaw`SELECT 1 FROM "Event" WHERE "id" = ${s.ev.eventId} FOR KEY SHARE`,
      async () => {
        const answered = await Promise.race([sendWebhook('charge.success', data).then((r) => r.status), sleep(5000).then(() => 'still waiting')]);
        expect(answered).toBe(200);
      }
    );
  });

  it('checkouts, payments and expiries together: no deadlock, no failure, and every count right', async () => {
    const s = await sellingEvent({ generalQuantity: 200, saturdayQuantity: 200 });
    await setCapacity(s, 0, 300);
    await setCapacity(s, DAY2, 300);
    const deadlocks = async () => {
      await prisma.$executeRaw`SELECT pg_stat_clear_snapshot()`;
      return Number((await prisma.$queryRaw<{ deadlocks: bigint }[]>`SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`)[0]!.deadlocks);
    };
    const before = await deadlocks();
    // Half list the types one way round, half the other.
    const cart = (i: number) => {
      const lines = [{ ticketTypeId: s.general, quantity: 1 + (i % 3) }, { ticketTypeId: s.saturday, quantity: 1 }];
      return i % 2 ? lines : lines.reverse();
    };
    let unpaid: string[] = [];
    for (let round = 0; round < 6; round++) {
      const paying = unpaid;
      const made = await Promise.all([
        ...Array.from({ length: 6 }, (_, i) => checkout(s, cart(i))),
        ...paying.slice(0, 4).map(async (ref) => sendWebhook('charge.success', fakePaystack.pay(ref))),
        ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]),
      ]);
      const answers = made.slice(0, -1) as { status: number; body: { data?: { orderId?: string } } }[];
      expect(answers.map((a) => a.status).filter((x) => x !== 200 && x !== 201)).toEqual([]);
      unpaid = await Promise.all(answers.filter((a) => a.status === 201).map((a) => latestReference(a.body.data!.orderId!)));
    }
    await sleep(1200); // the statistics are written at most once a second
    expect((await deadlocks()) - before).toBe(0);
    await booksBalance(s);
  });
});

describe('never more than there is', () => {
  // Lets no buyer take stock until `n` of them have read that there is some.
  const gate = (n: number) => {
    let here = 0;
    let open: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const real = ticketStockRepository.hold;
    vi.spyOn(ticketStockRepository, 'hold').mockImplementation(async (...args) => {
      if (++here >= n) open();
      await Promise.race([opened, sleep(8000)]);
      return real(...args);
    });
    return () => here;
  };

  it('four buyers who all read “one left” of a type: one gets it, three are told it is gone', async () => {
    const s = await sellingEvent({ saturdayQuantity: 1 });
    const arrived = gate(4);
    const results = await Promise.all(Array.from({ length: 4 }, () => checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }])));
    expect(arrived()).toBeGreaterThanOrEqual(4);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(results.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(3).fill('TICKET_ORDER_NOT_ENOUGH_LEFT'));
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 0, heldCount: 1 });
    expect(await prisma.ticketOrder.count({ where: { eventId: s.ev.eventId } })).toBe(1);
  });

  it('four buyers, on two types, who all read “one place left” on a day: one gets it, and nothing of the others stays held', async () => {
    const s = await sellingEvent();
    await setCapacity(s, DAY2, 1);
    const arrived = gate(4);
    const results = await Promise.all([s.general, s.saturday, s.general, s.saturday].map((t) => checkout(s, [{ ticketTypeId: t, quantity: 1 }])));
    expect(arrived()).toBeGreaterThanOrEqual(4);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(results.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(3).fill('TICKET_ORDER_DAY_FULL'));
    expect((await typeOf(s.general)).heldCount + (await typeOf(s.saturday)).heldCount).toBe(1);
    await booksBalance(s);
  });

  it('a late payment and a new buyer after the last ticket: one of them, never both', async () => {
    const s = await sellingEvent({ saturdayQuantity: 1 });
    const reference = await buy(s, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    await ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]);
    const [bought, paid] = await Promise.all([checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }]), sendWebhook('charge.success', fakePaystack.pay(reference))]);
    expect(paid.status).toBe(200);
    const late = (await prisma.ticketOrderPayment.findUniqueOrThrow({ where: { reference }, include: { order: true } })).order.status;
    expect([[201, 'UNDER_REVIEW'], [409, 'PAID']]).toContainEqual([bought.status, late]);
    const { soldCount, heldCount } = await typeOf(s.saturday);
    expect(soldCount + heldCount).toBe(1);
  });
});

describe('checkouts for one event run side by side', () => {
  it('a buyer finishes while another is still halfway through their own checkout for the same day', async () => {
    const s = await sellingEvent();
    await setCapacity(s, DAY2, 50);
    const real = ticketStockRepository.hold;
    let slowIsIn: () => void;
    let letSlowGo: () => void;
    const waiting = new Promise<void>((resolve) => (slowIsIn = resolve));
    const go = new Promise<void>((resolve) => (letSlowGo = resolve));
    vi.spyOn(ticketStockRepository, 'hold').mockImplementationOnce(async (...args) => {
      slowIsIn();
      await go;
      return real(...args);
    });
    const slow = checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }]).then((r) => r.status);
    await waiting;
    const quick = await Promise.race([checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }]).then((r) => r.status), sleep(6000).then(() => 'waited for the other buyer')]);
    letSlowGo!();
    expect(quick).toBe(201);
    expect(await slow).toBe(201);
    await booksBalance(s);
  });
});

describe('the day counters', () => {
  it('the first buyers of a day, all at once, count it once, and right', async () => {
    const s = await sellingEvent();
    await sendWebhook('charge.success', fakePaystack.pay(await buy(s, [{ ticketTypeId: s.general, quantity: 3 }])));
    await setCapacity(s, DAY2, 10);
    const id = s.ev.dayIds[DAY2]!;
    const real = eventDayRepository.countTicketsByDay;
    const counted = vi.spyOn(eventDayRepository, 'countTicketsByDay').mockImplementation(async (...args) => {
      await sleep(500); // the others arrive meanwhile
      return real(...args);
    });
    await Promise.all(Array.from({ length: 4 }, () => ticketStockRepository.ensureDayCounts([id])));
    expect(counted).toHaveBeenCalledTimes(1);
    expect(await prisma.eventDayTicketCount.findUnique({ where: { eventDayId: id } })).toMatchObject({ soldCount: 3, heldCount: 0 });
  });

  it('are made from the real count, and put right when they differ from it', async () => {
    const s = await sellingEvent();
    await sendWebhook('charge.success', fakePaystack.pay(await buy(s, [{ ticketTypeId: s.general, quantity: 3 }])));
    const id = s.ev.dayIds[DAY2]!;
    expect(await prisma.eventDayTicketCount.findUnique({ where: { eventDayId: id } })).toBeNull(); // no capacity, no row
    await setCapacity(s, DAY2, 10);
    await buy(s, [{ ticketTypeId: s.saturday, quantity: 2 }]);
    expect(await prisma.eventDayTicketCount.findUnique({ where: { eventDayId: id } })).toMatchObject({ soldCount: 3, heldCount: 2 });
    expect(await ticketStockRepository.healDayCounts(new Date(), [s.ev.eventId])).toEqual([]);
    await prisma.eventDayTicketCount.update({ where: { eventDayId: id }, data: { soldCount: 9, heldCount: 0 } });
    expect(await ticketStockRepository.healDayCounts(new Date(), [s.ev.eventId])).toEqual([id]);
    await booksBalance(s);
  });
});
