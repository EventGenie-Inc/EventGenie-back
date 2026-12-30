import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { installFirebaseMock } from '../helpers/team.js';
import { eventDayRepository } from '../../src/modules/event-day/event-day.repository.js';
import { eventPublicRepository } from '../../src/modules/event-public/event-public.repository.js';
import { ticketStockRepository } from '../../src/modules/ticket-order/ticket-stock.repository.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { view } from '../public-events/helpers.js';
import { checkout, prisma, sellingEvent, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  THE PUBLIC EVENT PAGE UNDER A CROWD (EG-80, Round 3, fixes 1 and 2)
//
//  Its availability comes from the counters, never from counting the
//  event's tickets and guests, and the page is shared for a few seconds.
//  What the cache may never do is show a ticket as available when there is
//  none: near sold out it is read afresh.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => installFirebaseMock());
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await cleanupTicketSalesFixtures();
});

const cached = () => vi.stubEnv('PUBLIC_EVENT_CACHE_MS', '5000');
// More than an event may be set up with today, so that the stock is kept too.
const plenty = async (s: Selling, ...typeIds: string[]) => prisma.ticket.updateMany({ where: { id: { in: typeIds } }, data: { totalQuantity: 20_000 } });
const typesOf = async (s: Selling) => {
  const res = await view(s.ev.shareToken);
  expect(res.status).toBe(200);
  return Object.fromEntries((res.body.data.ticketSales.ticketTypes as { id: string; availability: string; remaining: number | null }[]).map((t) => [t.id, [t.availability, t.remaining]]));
};

describe('no counting per view or per checkout', () => {
  it('neither the page nor a checkout counts the event’s tickets or guests', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.updateMany({ where: { id: { in: s.ev.dayIds } }, data: { capacity: 50 } });
    await ticketStockRepository.ensureDayCounts(s.ev.dayIds);
    const counts = [vi.spyOn(eventDayRepository, 'countTicketsByDay'), vi.spyOn(eventDayRepository, 'countAttendingByDay'), vi.spyOn(eventPublicRepository, 'countSeats')];
    await typesOf(s);
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 2 }])).status).toBe(201);
    await typesOf(s);
    for (const count of counts) expect(count).not.toHaveBeenCalled();
  });

  it('a guest who is coming takes a place on the page and at checkout', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.updateMany({ where: { id: { in: s.ev.dayIds } }, data: { capacity: 3 } });
    await ticketStockRepository.ensureDayCounts(s.ev.dayIds);
    await prisma.eventDayTicketCount.update({ where: { eventDayId: s.ev.dayIds[1]! }, data: { attendingCount: 2 } });
    expect((await typesOf(s))[s.general]).toEqual(['ON_SALE', 1]);
    const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    expect([res.status, res.body.code, res.body.details?.remaining ?? 1]).toEqual([409, 'TICKET_ORDER_DAY_FULL', 1]);
  });
});

describe('the few seconds it is kept', () => {
  it('a crowd shares one load of the page', async () => {
    cached();
    const s = await sellingEvent();
    await plenty(s, s.general, s.saturday);
    const loads = vi.spyOn(prisma.tenant, 'findUniqueOrThrow');
    await Promise.all(Array.from({ length: 10 }, () => typesOf(s)));
    await typesOf(s);
    expect(loads.mock.calls.filter(([a]) => (a as { where: { id?: string } }).where.id === s.org.tenantId).length).toBeLessThanOrEqual(1);
  });

  it('the last ticket goes: the very next view says sold out', async () => {
    cached();
    const s = await sellingEvent({ saturdayQuantity: 1 });
    await plenty(s, s.general);
    expect((await typesOf(s))[s.saturday]).toEqual(['ON_SALE', 1]);
    expect((await checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }])).status).toBe(201);
    expect((await typesOf(s))[s.saturday]).toEqual(['SOLD_OUT', null]);
  });

  it('a day’s last place goes, through another type: sold out at once too', async () => {
    cached();
    const s = await sellingEvent();
    await plenty(s, s.general, s.saturday);
    await prisma.eventDay.update({ where: { id: s.ev.dayIds[1]! }, data: { capacity: 2 } });
    expect((await typesOf(s))[s.saturday]).toEqual(['ON_SALE', 2]);
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 2 }])).status).toBe(201);
    expect(await typesOf(s)).toEqual({ [s.general]: ['SOLD_OUT', null], [s.saturday]: ['SOLD_OUT', null] });
  });
});

describe('the rest of a buyer’s way (fix 6)', () => {
  const quote = (s: Selling) => request(app).post('/api/ticket-orders/quote').send({ shareToken: s.ev.shareToken, items: [{ ticketTypeId: s.general, quantity: 1 }] });

  it('a crowd’s quotes share one load; checkout reads everything afresh, so a new price or a pause counts at once', async () => {
    cached();
    const s = await sellingEvent();
    const loads = vi.spyOn(prisma.event, 'findFirst');
    const [first] = await Promise.all(Array.from({ length: 10 }, () => quote(s)));
    expect(first!.status).toBe(200);
    expect((await quote(s)).body).toEqual(first!.body);
    expect(loads.mock.calls.filter(([a]) => (a as { where?: { shareToken?: string } } | undefined)?.where?.shareToken === s.ev.shareToken)).toHaveLength(1);

    const { priceCents } = await prisma.ticket.findUniqueOrThrow({ where: { id: s.general } });
    await prisma.ticket.update({ where: { id: s.general }, data: { priceCents: priceCents + 5000 } });
    const bought = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect([bought.status, bought.body.data.amounts.subtotalCents]).toEqual([201, priceCents + 5000]);
    await prisma.event.update({ where: { id: s.ev.eventId }, data: { salesPaused: true } });
    const refused = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect([refused.status, refused.body.code]).toEqual([409, 'TICKET_ORDER_SALES_PAUSED']);
  });

  it('sold out is said without opening a transaction; the buyer who has the last ticket gets their order back', async () => {
    const s = await sellingEvent();
    await prisma.ticket.update({ where: { id: s.general }, data: { totalQuantity: 1 } });
    const mine = { idempotencyKey: `key-last-${s.ev.eventId}`, buyer: { name: 'Thandi Nkosi', email: `last-${s.ev.eventId}@test.invalid`, phone: '082 123 4567' } };
    const bought = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], mine);
    expect(bought.status).toBe(201);

    const transactions = vi.spyOn(prisma, '$transaction');
    const refused = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect([refused.status, refused.body.code, refused.body.details.remaining]).toEqual([409, 'TICKET_ORDER_NOT_ENOUGH_LEFT', 0]);
    expect(transactions).not.toHaveBeenCalled();

    const again = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], mine);
    expect([again.body.data?.orderId, again.body.data?.orderToken, again.body.data?.reused]).toEqual([bought.body.data.orderId, bought.body.data.orderToken, true]);
  });

  it('a crowd checking out for a type that is gone is refused from one look, for a statement each; a ticket given back is on sale within a second', async () => {
    cached();
    const s = await sellingEvent();
    await prisma.ticket.update({ where: { id: s.general }, data: { totalQuantity: 1, soldCount: 1 } });
    const all = [{ ticketTypeId: s.general, quantity: 1 }];
    const stock = vi.spyOn(prisma.ticket, 'findMany');
    const events = vi.spyOn(prisma.event, 'findFirst');
    const refused = await Promise.all(Array.from({ length: 12 }, () => checkout(s, all)));
    for (const res of refused) expect([res.status, res.body.code, res.body.details]).toEqual([409, 'TICKET_ORDER_NOT_ENOUGH_LEFT', { ticketTypeId: s.general, remaining: 0 }]);
    expect(stock.mock.calls.length).toBeLessThanOrEqual(2); // the look, and the kept types
    expect(events.mock.calls.length).toBeLessThanOrEqual(1);
    await prisma.ticket.update({ where: { id: s.general }, data: { soldCount: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 1050));
    expect((await checkout(s, all)).status).toBe(201);
  });

  it('looking at an order reads it once, and its event once for everyone looking', async () => {
    cached();
    const s = await sellingEvent();
    const { body } = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    const orders = vi.spyOn(prisma.ticketOrder, 'findUnique');
    const events = vi.spyOn(prisma.event, 'findUniqueOrThrow');
    for (let i = 0; i < 3; i++) expect((await request(app).post('/api/ticket-orders/status').send({ token: body.data.orderToken })).body.data.status).toBe('PENDING');
    expect(orders).toHaveBeenCalledTimes(3);
    expect(events).toHaveBeenCalledTimes(1);
  });
});
