import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { type Prisma } from '@prisma/client';
import { attendingCount } from '../../src/modules/event-day/attending-count.js';
import { attendanceService } from '../../src/modules/attendance/attendance.service.js';
import { inviteService } from '../../src/modules/invite/invite.service.js';
import { guestService } from '../../src/modules/guest/guest.service.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { eventDayRepository } from '../../src/modules/event-day/event-day.repository.js';
import { rsvpService } from '../../src/modules/rsvp/rsvp.service.js';
import { ticketStockRepository } from '../../src/modules/ticket-order/ticket-stock.repository.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { cleanupPublicEventFixtures, createPublicEvent, register, freshEmail } from '../public-events/helpers.js';
import { checkout, fakePaystack, latestReference, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  THE DAY COUNTERS STAY EXACT (EG-80, Round 3, fixes 1, 2 and 7)
//
//  EventDayTicketCount is what the event page and checkout go by, so after
//  anything that changes who is coming it must equal a full count: sold and
//  held (countTicketsByDay) and attending (countAttendingByDay). healing is
//  never called here: it would hide a path that forgets.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 120_000 });
beforeEach(() => installFirebaseMock());
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTicketSalesFixtures();
  await cleanupPublicEventFixtures();
});

const DAY1 = 0;
const DAY2 = 1;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const exact = async (dayIds: string[]): Promise<{ sold: number; held: number; attending: number }[]> => {
  const [tickets, attending, rows, days] = await Promise.all([
    eventDayRepository.countTicketsByDay(dayIds, true),
    eventDayRepository.countAttendingByDay(dayIds),
    ticketStockRepository.countsByDay(dayIds),
    prisma.eventDay.findMany({ where: { id: { in: dayIds } }, select: { id: true, capacity: true } }),
  ]);
  return dayIds.map((id) => {
    const row = rows.get(id);
    expect(row).toEqual({ ...tickets.get(id)!, attending: attending.get(id) ?? 0 });
    const capacity = days.find((d) => d.id === id)!.capacity;
    if (capacity !== null) expect(row!.sold + row!.held).toBeLessThanOrEqual(capacity);
    return row!;
  });
};

const counted = async (opts: Parameters<typeof sellingEvent>[0] = {}, capacity = 60): Promise<Selling> => {
  const s = await sellingEvent(opts);
  await prisma.eventDay.updateMany({ where: { id: { in: s.ev.dayIds } }, data: { capacity } });
  await ticketStockRepository.ensureDayCounts(s.ev.dayIds);
  return s;
};
const invited = async (s: Selling, plusOnesAllowed = 2, dayIds = s.ev.dayIds) => {
  const email = `inv-${randomUUID()}@test.invalid`;
  const { guest, invite } = await guestRepository.createWithInvite(s.ev.eventId, s.org.admin.id, { firstName: 'Lerato', surname: 'Mokoena', email, phoneNumber: null, eventDayIds: dayIds, plusOnesAllowed });
  return { guest, invite, email };
};
const reply = (token: string, dayIds: string[], plusOneNames: string[] = []) => rsvpService.submit({ token, attending: true, attendingDayIds: dayIds, plusOneNames });
const buyAs = async (s: Selling, email: string, ticketTypeId: string, quantity: number) => {
  const res = await checkout(s, [{ ticketTypeId, quantity }], { buyer: { name: 'Lerato Mokoena', email, phone: '082 123 4567' } });
  expect(res.status).toBe(201);
  return { orderId: res.body.data.orderId as string, reference: await latestReference(res.body.data.orderId) };
};
const payFor = async (reference: string) => expect((await sendWebhook('charge.success', fakePaystack.pay(reference))).status).toBe(200);
const attendingOf = async (s: Selling) => (await exact(s.ev.dayIds)).map((d) => d.attending);

describe('after every kind of change', () => {
  it('replies: yes with plus-ones, other days, fewer plus-ones, no, yes again', async () => {
    const s = await counted();
    const { invite } = await invited(s);
    expect(await attendingOf(s)).toEqual([0, 0]);
    await reply(invite.token, s.ev.dayIds, ['Ayanda', 'Sizwe']);
    expect(await attendingOf(s)).toEqual([3, 3]);
    await reply(invite.token, [s.ev.dayIds[DAY2]!], ['Ayanda']);
    expect(await attendingOf(s)).toEqual([0, 2]);
    await rsvpService.submit({ token: invite.token, attending: false });
    expect(await attendingOf(s)).toEqual([0, 0]);
    await reply(invite.token, [s.ev.dayIds[DAY1]!]);
    expect(await attendingOf(s)).toEqual([1, 0]);
  });

  it('the organiser: an attendance taken away and added, an invite and a guest archived and brought back', async () => {
    const s = await counted();
    const { guest, invite } = await invited(s);
    const { id: userId, tenantId } = s.org.admin;
    await reply(invite.token, s.ev.dayIds, ['Ayanda']);
    expect(await attendingOf(s)).toEqual([2, 2]);

    const attendance = await prisma.attendance.findFirstOrThrow({ where: { inviteId: invite.id, eventDayId: s.ev.dayIds[DAY1]! } });
    await attendanceService.delete(attendance.id, 'TENANT_ADMIN', tenantId);
    expect(await attendingOf(s)).toEqual([1, 2]);
    await attendanceService.create(invite.id, s.ev.dayIds[DAY1]!, 'TENANT_ADMIN', tenantId);
    expect(await attendingOf(s)).toEqual([2, 2]);

    await inviteService.archive(s.ev.eventId, invite.id, userId, 'TENANT_ADMIN', tenantId);
    expect(await attendingOf(s)).toEqual([1, 1]);
    await inviteService.reactivate(s.ev.eventId, invite.id, userId, 'TENANT_ADMIN', tenantId);
    expect(await attendingOf(s)).toEqual([2, 2]);

    await guestService.archive(guest.id, 'TENANT_ADMIN', tenantId);
    await exact(s.ev.dayIds);
    await guestService.reactivate(guest.id, 'TENANT_ADMIN', tenantId);
    await exact(s.ev.dayIds);
  });

  it('a guest who had replied buys tickets, then loses them: counted once throughout', async () => {
    const s = await counted();
    const { invite, email } = await invited(s);
    await reply(invite.token, s.ev.dayIds, ['Ayanda']);
    const { orderId, reference } = await buyAs(s, email, s.saturday, 1);
    expect(await exact(s.ev.dayIds)).toEqual([{ sold: 0, held: 0, attending: 2 }, { sold: 0, held: 1, attending: 2 }]);
    await payFor(reference);
    // Their ticket counts for them now, their reply doesn't; the plus-one stays.
    expect(await exact(s.ev.dayIds)).toEqual([{ sold: 0, held: 0, attending: 1 }, { sold: 1, held: 0, attending: 1 }]);
    const cancelled = await request(app).post(`/api/events/${s.ev.eventId}/ticket-sales/orders/${orderId}/cancel`).set(headersFor(s.org.admin)).send({ reason: 'Asked to' });
    expect(cancelled.status).toBe(200);
    expect((await exact(s.ev.dayIds))[DAY2]!.sold).toBe(0);
  });

  it('registering and being approved', async () => {
    const ev = await createPublicEvent({ days: 2, event: { registrationAutoApprove: false } });
    await prisma.eventDay.updateMany({ where: { id: { in: ev.dayIds } }, data: { capacity: 50 } });
    await ticketStockRepository.ensureDayCounts(ev.dayIds);
    const email = freshEmail();
    expect((await register(ev.shareToken, { email, dayIds: ev.dayIds })).status).toBeLessThan(300);
    expect((await exact(ev.dayIds)).map((d) => d.attending)).toEqual([0, 0]);
    const guest = await prisma.guest.findFirstOrThrow({ where: { eventId: ev.eventId, email } });
    expect((await request(app).post(`/api/events/${ev.eventId}/registrations/${guest.id}/approve`).set(headersFor(ev.organiser))).status).toBe(200);
    expect((await exact(ev.dayIds)).map((d) => d.attending)).toEqual([1, 1]);

    await prisma.event.update({ where: { id: ev.eventId }, data: { registrationAutoApprove: true } });
    expect((await register(ev.shareToken, { dayIds: [ev.dayIds[0]!] })).status).toBeLessThan(300);
    expect((await exact(ev.dayIds)).map((d) => d.attending)).toEqual([2, 1]);
  });
});

describe('all at once', () => {
  it('replies, checkouts, payments and expiries on days nearly full: exact, never oversold, no deadlock', async () => {
    const s = await counted({ generalQuantity: 40, saturdayQuantity: 40 }, 30);
    const guests = await Promise.all(Array.from({ length: 6 }, () => invited(s)));
    const deadlocks = async () => {
      await prisma.$executeRaw`SELECT pg_stat_clear_snapshot()`;
      return Number((await prisma.$queryRaw<{ deadlocks: bigint }[]>`SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`)[0]!.deadlocks);
    };
    const before = await deadlocks();
    let unpaid: string[] = [];
    for (let round = 0; round < 5; round++) {
      const work = await Promise.allSettled([
        ...guests.map(({ invite }, i) =>
          (i + round) % 3 === 0
            ? rsvpService.submit({ token: invite.token, attending: false })
            : reply(invite.token, (i + round) % 2 ? s.ev.dayIds : [s.ev.dayIds[DAY2]!], ['Plus'])
        ),
        ...guests.slice(0, 4).map(({ email }, i) =>
          checkout(s, [{ ticketTypeId: i % 2 ? s.saturday : s.general, quantity: 1 + (round % 2) }], { buyer: { name: 'Lerato', email, phone: '082 123 4567' } }).then(async (r) => {
            expect([201, 409]).toContain(r.status);
            return r.status === 201 ? latestReference(r.body.data.orderId) : null;
          })
        ),
        ...unpaid.slice(0, 3).map(payFor),
        ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]),
      ]);
      // A guest who holds tickets may be refused a reply; nothing else may fail.
      const failed = work.flatMap((w) => (w.status === 'rejected' ? [w.reason as { status?: number; statusCode?: number; message: string }] : []));
      expect(failed.filter((e) => !/ticket/i.test(e.message))).toEqual([]);
      unpaid = work.slice(6, 10).flatMap((w) => (w.status === 'fulfilled' && typeof w.value === 'string' ? [w.value] : []));
    }
    await sleep(1200); // the statistics are written at most once a second
    expect((await deadlocks()) - before).toBe(0);
    await exact(s.ev.dayIds);
    for (const id of [s.general, s.saturday]) {
      const t = await prisma.ticket.findUniqueOrThrow({ where: { id } });
      expect(t.soldCount + t.heldCount).toBeLessThanOrEqual(t.totalQuantity!);
    }
  });

  it('two answers from the same guest at the same moment add their places once', async () => {
    const s = await counted();
    const { invite } = await invited(s);
    await Promise.allSettled([reply(invite.token, s.ev.dayIds, ['A']), reply(invite.token, s.ev.dayIds, ['A']), reply(invite.token, [s.ev.dayIds[DAY1]!], ['A', 'B'])]);
    await exact(s.ev.dayIds);
  });

  it('a second change to a party reads nothing until the first is done', async () => {
    const s = await counted();
    const { invite } = await invited(s);
    const accept = async (tx: Prisma.TransactionClient) => {
      await tx.invite.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
      await tx.attendance.createMany({ data: s.ev.dayIds.map((eventDayId) => ({ inviteId: invite.id, eventDayId })), skipDuplicates: true });
    };
    let second: Promise<unknown> | undefined;
    let begun = false;
    await prisma.$transaction(async (tx) => {
      const first = await attendingCount.begin(tx, s.ev.eventId, [invite.guestId]);
      second = prisma.$transaction(async (tx2) => {
        const again = await attendingCount.begin(tx2, s.ev.eventId, [invite.guestId]);
        begun = true;
        await accept(tx2);
        await again.finish();
      }, { timeout: 30_000 });
      second.catch(() => undefined);
      await sleep(400);
      expect(begun).toBe(false);
      await accept(tx);
      await first.finish();
    }, { timeout: 30_000 });
    await second;
    expect((await exact(s.ev.dayIds)).map((d) => d.attending)).toEqual([1, 1]);
  });

  // Nothing but begin's own lock on the days makes the count wait here: an
  // invite being declined writes no attendance.
  it('a day counted for the first time while a guest is declining leaves them out', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.updateMany({ where: { id: { in: s.ev.dayIds } }, data: { capacity: 50 } });
    const { invite } = await invited(s);
    await reply(invite.token, s.ev.dayIds);
    let made: Promise<void> | undefined;
    await prisma.$transaction(async (tx) => {
      const attending = await attendingCount.begin(tx, s.ev.eventId, [invite.guestId]);
      await tx.invite.update({ where: { id: invite.id }, data: { status: 'DECLINED' } });
      made = ticketStockRepository.ensureDayCounts(s.ev.dayIds);
      made.catch(() => undefined);
      await sleep(400);
      await attending.finish();
    }, { timeout: 30_000 });
    await made;
    expect((await exact(s.ev.dayIds)).map((d) => d.attending)).toEqual([0, 0]);
  });

  it('a day counted for the first time while a reply is being written counts it', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.updateMany({ where: { id: { in: s.ev.dayIds } }, data: { capacity: 50 } });
    const { invite } = await invited(s);
    // The reply has everything but its commit when the day is counted.
    let made: Promise<void> | undefined;
    await prisma.$transaction(async (tx) => {
      const attending = await attendingCount.begin(tx, s.ev.eventId, [invite.guestId]);
      await tx.invite.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
      await tx.attendance.createMany({ data: s.ev.dayIds.map((eventDayId) => ({ inviteId: invite.id, eventDayId })) });
      made = ticketStockRepository.ensureDayCounts(s.ev.dayIds);
      await sleep(400);
      await attending.finish();
    }, { timeout: 30_000 });
    await made;
    expect((await exact(s.ev.dayIds)).map((d) => d.attending)).toEqual([1, 1]);
  });
});

describe('a reply changing plus-ones takes its rows in a payment’s order (fix 7)', () => {
  const isFree = async (sql: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<boolean> => prisma.$transaction(sql).then(() => true, () => false);
  const untilSomeoneWaits = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.n > 0) return;
      await sleep(50);
    }
    throw new Error('nothing waited for the lock');
  };

  it('waiting for the event, it holds neither the guest nor their plus-ones', async () => {
    const s = await counted();
    const { guest, invite } = await invited(s);
    await reply(invite.token, s.ev.dayIds, ['Ayanda']);
    const plusOne = await prisma.guest.findFirstOrThrow({ where: { hostGuestId: guest.id, isArchived: false } });
    let work: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      // What every payment for this event holds until it commits.
      await tx.$queryRaw`SELECT 1 FROM "Event" WHERE "id" = ${s.ev.eventId} FOR KEY SHARE`;
      work = reply(invite.token, s.ev.dayIds, ['Ayanda', 'Sizwe']);
      work.catch(() => undefined);
      await untilSomeoneWaits();
      for (const id of [guest.id, plusOne.id]) {
        expect(await isFree((t) => t.$queryRaw`SELECT 1 FROM "Guest" WHERE "id" = ${id} FOR NO KEY UPDATE NOWAIT`)).toBe(true);
      }
    }, { timeout: 30_000 });
    await work;
    expect(await attendingOf(s)).toEqual([3, 3]);
  });

  it('the same guest’s reply and payment together, again and again: both succeed, and the counts are right', async () => {
    const s = await counted({}, 90);
    for (let i = 0; i < 8; i++) {
      const { invite, email } = await invited(s);
      await reply(invite.token, s.ev.dayIds, ['Ayanda']);
      const { orderId, reference } = await buyAs(s, email, s.general, 1);
      const [answer] = await Promise.allSettled([reply(invite.token, s.ev.dayIds, ['Ayanda', 'Sizwe']), payFor(reference)]);
      if (answer.status === 'rejected') expect(String(answer.reason)).toMatch(/ticket/i); // the payment came first
      expect((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('PAID');
      await exact(s.ev.dayIds);
    }
  });
});
