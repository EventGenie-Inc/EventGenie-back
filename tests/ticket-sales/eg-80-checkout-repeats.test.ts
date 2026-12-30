import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { TICKET_CHECKOUTS_PER_EMAIL_PER_HOUR } from '../../src/shared/middleware/rate-limit.middleware.js';
import { installFirebaseMock } from '../helpers/team.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { buyerEmail, checkout, fakePaystack, latestReference, orderStatus, pay, prisma, referencesOf, sellingEvent, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  THE SAME CHECKOUT SENT AGAIN (EG-80, Round 3)
//
//  A browser that got a 503, or no answer at all, sends the same checkout
//  with the same key. Whatever became of the first one, there is one order,
//  its stock held once, and a way to pay it.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => installFirebaseMock());
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTicketSalesFixtures();
});

// One buyer's checkout of two General tickets, to send as often as you like.
const buying = async (opts: Parameters<typeof sellingEvent>[0] = {}) => {
  const s = await sellingEvent(opts);
  const mine = { idempotencyKey: `key-${randomUUID()}`, buyer: { name: 'Thandi Nkosi', email: buyerEmail(), phone: '082 123 4567' } };
  return { s, mine, send: () => checkout(s, [{ ticketTypeId: s.general, quantity: 2 }], mine) };
};
const stockOf = (s: Selling) => prisma.ticket.findUniqueOrThrow({ where: { id: s.general }, select: { heldCount: true, soldCount: true } });
const ordersOf = (s: Selling) => prisma.ticketOrder.findMany({ where: { eventId: s.ev.eventId }, include: { payments: { orderBy: { createdAt: 'asc' } } } });
const asked = () => fakePaystack.callsTo('POST', '/transaction/initialize').length;
const aMinuteOn = (orderId: string) => prisma.ticketOrderPayment.updateMany({ where: { orderId }, data: { createdAt: new Date(Date.now() - 61_000) } });
const LINK = expect.stringContaining('https://');
const BEING_SET_UP = [409, 'TICKET_ORDER_IN_PROGRESS'];

describe('the same key', () => {
  it('twice: one order, held once, one checkout at Paystack, and the same answer', async () => {
    const { s, send } = await buying();
    const first = await send();
    const again = await send();
    expect([first.status, again.status]).toEqual([201, 200]);
    const { orderId, orderToken, authorizationUrl } = first.body.data;
    expect(authorizationUrl).toEqual(LINK);
    expect(again.body.data).toMatchObject({ orderId, orderToken, authorizationUrl, reused: true });
    expect((await ordersOf(s)).map((o) => o.payments.length)).toEqual([1]);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
    expect([asked(), await prisma.paymentLedgerEntry.count({ where: { relatedId: orderId, type: 'TICKET_PAYMENT_INITIATED' } })]).toEqual([1, 1]);
  });

  it('five at once: one order; the others get it, or are told to wait a moment and then get it', async () => {
    const { s, send } = await buying();
    const all = await Promise.all([send(), send(), send(), send(), send()]);
    const made = all.filter((r) => r.status === 201);
    expect(made).toHaveLength(1);
    for (const r of all.filter((x) => x.status !== 201)) expect(r.status === 200 ? r.body.data.orderId : [r.status, r.body.code]).toEqual(r.status === 200 ? made[0]!.body.data.orderId : BEING_SET_UP);
    const after = await send();
    expect([after.status, after.body.data.orderId]).toEqual([200, made[0]!.body.data.orderId]);
    expect(await ordersOf(s)).toHaveLength(1);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
    expect(asked()).toBe(1);
  });
});

describe('when the first one did not finish', () => {
  it('no database connection to keep the payment link: the buyer gets their checkout all the same', async () => {
    const { send } = await buying();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.ticketOrderPayment, 'update').mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'));
    const first = await send();
    expect([first.status, first.body.data?.authorizationUrl]).toEqual([201, LINK]);
    await pay(await latestReference(first.body.data.orderId));
    expect((await orderStatus(first.body.data.orderToken)).body.data.status).toBe('PAID');
  });

  it.each(['checkout', 'retry'])('its start died before the link was kept: %s again waits a minute, then starts the same order once more', async (how) => {
    const { s, send } = await buying();
    const first = await send();
    const { orderId, orderToken } = first.body.data;
    await prisma.ticketOrderPayment.updateMany({ where: { orderId }, data: { authorizationUrl: null } });
    const again = () => (how === 'checkout' ? send() : request(app).post('/api/ticket-orders/retry').send({ token: orderToken }));
    const soon = await again();
    expect([soon.status, soon.body.code]).toEqual(BEING_SET_UP);

    await aMinuteOn(orderId);
    const both = await Promise.all([again(), again()]);
    const started = both.filter((r) => r.status === 201);
    expect(started).toHaveLength(1);
    expect(started[0]!.body.data).toMatchObject({ orderId, orderToken, reused: false, authorizationUrl: LINK });
    const references = await referencesOf(orderId);
    expect(references).toHaveLength(2);
    expect(await ordersOf(s)).toHaveLength(1);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
    // The first attempt, if it did reach Paystack and is paid, still counts.
    await pay(references[0]!);
    expect((await ordersOf(s))[0]).toMatchObject({ status: 'PAID', paidReference: references[0] });
    expect(await stockOf(s)).toEqual({ heldCount: 0, soldCount: 2 });
  });

  it('Paystack was down: the same checkout again starts the same order, unless its tickets have gone', async () => {
    const { s, send } = await buying({ generalQuantity: 3 });
    fakePaystack.failNext('POST /transaction/initialize', 'network');
    const refused = await send();
    expect([refused.status, refused.body.code]).toEqual([503, 'PAYMENT_PROVIDER_UNAVAILABLE']);
    expect(await stockOf(s)).toEqual({ heldCount: 0, soldCount: 0 });

    await prisma.ticket.update({ where: { id: s.general }, data: { soldCount: 2 } });
    const gone = await send();
    expect([gone.status, gone.body.code, gone.body.details]).toEqual([409, 'TICKET_ORDER_NOT_ENOUGH_LEFT', { ticketTypeId: s.general, remaining: 1 }]);
    await prisma.ticket.update({ where: { id: s.general }, data: { soldCount: 0 } });

    const again = await send();
    expect([again.status, again.body.data?.authorizationUrl]).toEqual([201, LINK]);
    const orders = await ordersOf(s);
    expect(orders.map((o) => [o.id, o.status, o.payments.map((p) => p.status)])).toEqual([[again.body.data.orderId, 'PENDING', ['FAILED', 'INITIATED']]]);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
  });

  it('it expired: waited for while Paystack is asked, then started again; paid: given back as it stands', async () => {
    const { s, send } = await buying();
    const { orderId, orderToken } = (await send()).body.data;
    // Its hold is over, but it may have been paid a moment ago.
    await prisma.ticketOrder.update({ where: { id: orderId }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const between = await send();
    expect([between.status, between.body.code]).toEqual(BEING_SET_UP);
    await ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]);
    expect((await ordersOf(s))[0]!.status).toBe('EXPIRED');

    const again = await send();
    expect([again.status, again.body.data.orderId, again.body.data.authorizationUrl]).toEqual([201, orderId, LINK]);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
    await pay(await latestReference(orderId));
    const paid = await send();
    expect([paid.status, paid.body.data]).toEqual([200, expect.objectContaining({ orderId, orderToken, status: 'PAID', reused: true, authorizationUrl: null })]);
    expect(await referencesOf(orderId)).toHaveLength(2);
    expect(await ordersOf(s)).toHaveLength(1);
  });

  it('an attempt that fails late leaves the newer one, and its stock, alone', async () => {
    const { s, send } = await buying();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail: (() => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('fetch failed')); }));
    const slow = send().then((r) => r);
    await vi.waitFor(() => expect(fail).toBeDefined(), { timeout: 10_000 });
    await aMinuteOn((await ordersOf(s))[0]!.id);
    expect((await send()).status).toBe(201);
    fail!();
    expect((await slow).status).toBe(503);
    expect((await ordersOf(s)).map((o) => [o.status, o.holdReleasedAt, o.payments.map((p) => p.status)])).toEqual([['PENDING', null, ['FAILED', 'INITIATED']]]);
    expect(await stockOf(s)).toEqual({ heldCount: 2, soldCount: 0 });
  });
});

describe('the hourly limit for an email address', () => {
  const quantities = Array.from({ length: TICKET_CHECKOUTS_PER_EMAIL_PER_HOUR }, (_, i) => i + 1);

  it('counts orders, not the same one sent again or a refusal', async () => {
    const { s, mine, send } = await buying();
    const order = (quantity: number) => checkout(s, [{ ticketTypeId: s.general, quantity }], { buyer: mine.buyer });
    expect((await send()).status).toBe(201);
    for (const _ of quantities) expect((await send()).status).toBe(200);
    expect((await order(0)).status).toBe(422);
    for (const quantity of quantities.filter((q) => q !== 2)) expect((await order(quantity)).status).toBe(201);
    for (let i = 0; i < 2; i++) {
      const over = await order(1);
      expect([over.status, over.body.code]).toEqual([429, 'TICKET_ORDER_RATE_LIMITED']);
    }
  });

  it('counts an order whose buyer left before the answer', async () => {
    const { s, mine } = await buying();
    const paystack = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    for (const quantity of quantities) {
      const left = checkout(s, [{ ticketTypeId: s.general, quantity }], { buyer: mine.buyer });
      left.then(() => {}, () => {});
      await vi.waitFor(async () => expect(await ordersOf(s)).toHaveLength(quantity), { timeout: 10_000 });
      left.abort();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    paystack.mockRestore();
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 11 }], { buyer: mine.buyer })).status).toBe(429);
  });
});
