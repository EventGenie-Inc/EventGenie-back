import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { installFirebaseMock } from '../helpers/team.js';
import { sentEmails, clearSentEmails, acceptAllEmails, type SentEmail } from '../helpers/sent-emails.js';
import { mockResendSend } from '../setup.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { ticketOrderJobWorker } from '../../src/modules/ticket-order/ticket-order-job.worker.js';
import { buyerGuestService } from '../../src/modules/ticket-order/buyer-guest.service.js';
import { ticketStatementService } from '../../src/modules/ticket-sales/ticket-statement.service.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { buyAndPay, checkout, fakePaystack, latestReference, orderStatus, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  NOBODY PAID IS LEFT WITHOUT TICKETS (EG-80, Round 2, fix 1)
//
//  The webhook never arrives in most of these: only the sweep finds the
//  payment. A hold is given back only once Paystack has said unpaid; a paid
//  order gets its tickets while there is stock, else the buyer, the
//  organisation's Tenant Admins and ADMIN_EMAIL are each told, once, that a
//  refund is due; and a payment reported four ways issues once.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  acceptAllEmails();
  await cleanupTicketSalesFixtures();
});

const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);
const sweep = (s: Selling, minutes: number) => ticketPaymentSweepService.runOnce(inMinutes(minutes), [s.ev.eventId]);
const queue = (s: Selling, minutes = 0) => ticketOrderJobWorker.runOnce({ now: () => inMinutes(minutes), eventIds: [s.ev.eventId] });
const orderOf = (id: string) => prisma.ticketOrder.findUniqueOrThrow({ where: { id }, include: { tickets: true, payments: true, jobs: true } });
const typeOf = (id: string) => prisma.ticket.findUniqueOrThrow({ where: { id }, select: { soldCount: true, heldCount: true } });
const buy = async (s: Selling, ticketTypeId: string, quantity = 1) => {
  const res = await checkout(s, [{ ticketTypeId, quantity }]);
  expect(res.status).toBe(201);
  const orderId = res.body.data.orderId as string;
  return { orderId, token: res.body.data.orderToken as string, reference: await latestReference(orderId) };
};
const alerts = () => sentEmails().filter((e) => /Refund needed/.test(e.subject));
const toBuyer = () => sentEmails().filter((e) => /will be refunded/.test(e.subject));
const toOrganiser = () => sentEmails().filter((e) => /Refund due to a buyer/.test(e.subject));
// The text with its line breaks taken out: the layout may wrap a sentence.
const flat = (e: SentEmail | undefined) => (e?.text ?? '').replace(/\s+/g, ' ');

describe('a payment whose webhook never came', () => {
  it('is found a few minutes after checkout, well before the hold runs out', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general, 2);
    fakePaystack.pay(o.reference);
    expect(await sweep(s, 2)).toEqual({ checked: 0, confirmed: 0, expired: 0 });
    expect(await sweep(s, 4)).toEqual({ checked: 1, confirmed: 1, expired: 0 });
    const order = await orderOf(o.orderId);
    expect(order).toMatchObject({ status: 'PAID', paidReference: o.reference, paymentCheckDueAt: null });
    expect(order.tickets).toHaveLength(2);
    expect(await typeOf(s.general)).toEqual({ soldCount: 2, heldCount: 0 });
    await queue(s);
    expect(sentEmails().filter((e) => /Your tickets/.test(e.subject))).toHaveLength(1);
  });

  it('is found when the hold runs out: tickets issued, the stock never given back', async () => {
    const s = await sellingEvent({ saturdayQuantity: 1 });
    const o = await buy(s, s.saturday);
    fakePaystack.pay(o.reference);
    expect(await sweep(s, 31)).toEqual({ checked: 1, confirmed: 1, expired: 0 });
    const order = await orderOf(o.orderId);
    expect(order.status).toBe('PAID');
    expect(order.tickets).toHaveLength(1);
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 1, heldCount: 0 });
  });

  it('paid only after the hold was given back: still found, and issued from what is left', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.saturday);
    expect(await sweep(s, 31)).toEqual({ checked: 1, confirmed: 0, expired: 1 });
    expect(await orderOf(o.orderId)).toMatchObject({ status: 'EXPIRED' });
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 0, heldCount: 0 });
    fakePaystack.pay(o.reference);
    expect(await sweep(s, 31 + 6)).toMatchObject({ confirmed: 1 });
    expect((await orderOf(o.orderId)).tickets).toHaveLength(1);
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 1, heldCount: 0 });
  });

  it('an earlier attempt is asked about too, after a retry made a new one', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general);
    await prisma.ticketOrderPayment.create({ data: { orderId: o.orderId, reference: `tko_later_${o.orderId}` } });
    fakePaystack.pay(o.reference);
    expect(await sweep(s, 4)).toMatchObject({ confirmed: 1 });
    expect(await orderOf(o.orderId)).toMatchObject({ status: 'PAID', paidReference: o.reference });
  });
});

describe('Paystack gives no answer', () => {
  it.each([
    ['a timeout', 'timeout' as const],
    ['a refused key', { status: 401 }],
    ['a rate limit', { status: 429 }],
    ['its own trouble', { status: 503 }],
  ])('%s: the hold stays past its 30 minutes, and it is asked again a minute later', async (_what, how) => {
    const s = await sellingEvent({ saturdayQuantity: 1 });
    const o = await buy(s, s.saturday);
    fakePaystack.pay(o.reference);
    fakePaystack.failNext('GET /transaction/verify', how, 50);
    expect(await sweep(s, 31)).toEqual({ checked: 1, confirmed: 0, expired: 0 });
    expect(await orderOf(o.orderId)).toMatchObject({ status: 'PENDING', holdReleasedAt: null });
    expect((await checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }])).status).toBe(409);
    fakePaystack.failures = [];
    expect(await sweep(s, 32.5)).toMatchObject({ confirmed: 1 });
    expect((await orderOf(o.orderId)).tickets).toHaveLength(1);
  });

  it('a buyer back from paying sees their order still pending, not an error, and the next sweep finds the payment', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general);
    fakePaystack.pay(o.reference);
    fakePaystack.failNext('GET /transaction/verify', 'timeout', 50);
    const page = await orderStatus(o.token, true);
    expect([page.status, page.body.data.status]).toEqual([200, 'PENDING']);
    fakePaystack.failures = [];
    expect(await sweep(s, 0.1)).toMatchObject({ confirmed: 1 }); // not minutes later
    expect((await orderStatus(o.token)).body.data.status).toBe('PAID');
  });

  it('one order failing never stops the others', async () => {
    const s = await sellingEvent();
    const [a, b] = [await buy(s, s.general), await buy(s, s.general)];
    fakePaystack.pay(a.reference);
    fakePaystack.pay(b.reference);
    fakePaystack.failNext((c) => c.path.endsWith(a.reference), 'timeout', 50);
    expect(await sweep(s, 4)).toEqual({ checked: 2, confirmed: 1, expired: 0 });
    expect((await orderOf(b.orderId)).status).toBe('PAID');
  });
});

describe('paid, but its tickets have sold out', () => {
  const soldOut = async () => {
    const s = await sellingEvent({ saturdayQuantity: 1 });
    const o = await buy(s, s.saturday);
    await sweep(s, 31);
    await buyAndPay(s, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    clearSentEmails();
    fakePaystack.pay(o.reference);
    return { s, o };
  };

  it('no ticket and no oversell: under review, on the super admin’s list, and ADMIN_EMAIL told to refund it, with the CC', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'second@test.invalid');
    const { s, o } = await soldOut();
    expect(await sweep(s, 37)).toMatchObject({ checked: 1 });
    const order = await orderOf(o.orderId);
    expect(order).toMatchObject({ status: 'UNDER_REVIEW', reviewReason: 'SOLD_OUT', paidReference: o.reference, paidAt: null, oversold: false });
    expect(order.tickets).toHaveLength(0);
    expect(order.jobs.map((j) => j.kind).sort()).toEqual(['SOLD_OUT_BUYER', 'SOLD_OUT_ORGANISER', 'SOLD_OUT_REFUND_ALERT']);
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 1, heldCount: 0 });
    expect(await prisma.paymentMismatch.count({ where: { paystackReference: o.reference } })).toBe(1);

    await queue(s);
    expect(alerts()).toHaveLength(1);
    const alert = alerts()[0] as SentEmail & { cc?: string[] };
    expect(alert.to).toBe('admin@e-velope.co.za');
    expect(alert.cc).toEqual(['second@test.invalid']);
    for (const fact of [o.reference, o.orderId, `R${(order.totalCents / 100).toFixed(2)}`, '1 × Saturday', 'Ticketing Terms 6.1']) expect(alert.text).toContain(fact);
    // The organiser refunds: telling e-velope to as well would pay it twice.
    expect(flat(alert)).toContain("Don't refund it from Paystack's dashboard as well");

    // The buyer's page says so; the organiser's statement lists it apart.
    expect((await orderStatus(o.token)).body.data).toMatchObject({ status: 'UNDER_REVIEW', refundDue: true, ticketsPdf: null, tickets: [] });
    const statement = await ticketStatementService.statement(s.ev.eventId, 'TENANT_ADMIN', s.org.tenantId, {});
    expect(statement.items.find((r) => r.orderId === o.orderId)).toMatchObject({ kind: 'PAID_AFTER_SELL_OUT', refundDue: true, tickets: 0 });
  });

  const parties = async (s: Selling, orderId: string) => {
    const order = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId }, include: { event: { include: { tenant: true } } } });
    const creator = await prisma.user.findUniqueOrThrow({ where: { id: order.event.createdByUserId } });
    const admins = await prisma.user.findMany({ where: { tenantId: s.org.tenantId, role: 'TENANT_ADMIN', isActive: true, isArchived: false } });
    return { order, amount: `R${(order.totalCents / 100).toFixed(2)}`, eventName: order.event.name, organiser: order.event.tenant.name, contact: creator.email, admins };
  };
  const anotherAdmin = async (s: Selling, data: { isActive?: boolean } = {}) => {
    const { id: _id, createdAt: _c, updatedAt: _u, ...like } = (await parties(s, (await prisma.ticketOrder.findFirstOrThrow({ where: { eventId: s.ev.eventId } })).id)).admins[0]!;
    const tag = `eg80-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return prisma.user.create({ data: { ...like, email: `${tag}@test.invalid`, firebaseUid: tag, ...data } as unknown as Prisma.UserUncheckedCreateInput });
  };

  it('the buyer is told who refunds them and how to reach them, through the queue', async () => {
    const { s, o } = await soldOut();
    await sweep(s, 37);
    expect(sentEmails()).toEqual([]); // nothing from the confirmation itself
    await queue(s);
    const p = await parties(s, o.orderId);
    expect(toBuyer()).toHaveLength(1);
    const email = toBuyer()[0]!;
    expect(email.to).toBe(p.order.buyerEmail);
    expect(email.replyTo).toBe(p.contact);
    expect(flat(email)).toContain(
      `Your payment of ${p.amount} for ${p.eventName} came through after the last tickets sold, so no tickets were issued. ${p.organiser} will refund you under their refund policy. Contact them at ${p.contact}.`
    );
    expect(email.text).toContain(`Order reference: ${o.orderId}`);
  });

  it('every active Tenant Admin is told, with the buyer, the order, and that the refund is theirs to pay', async () => {
    const { s, o } = await soldOut();
    const [second, left] = [await anotherAdmin(s), await anotherAdmin(s, { isActive: false })];
    await sweep(s, 37);
    await queue(s);
    const p = await parties(s, o.orderId);
    expect(p.admins).toHaveLength(2);
    expect(toOrganiser().map((e) => e.to).sort()).toEqual(p.admins.map((a) => a.email).sort());
    expect(toOrganiser().map((e) => e.to)).toContain(second.email);
    expect(sentEmails().map((e) => e.to)).not.toContain(left.email);
    for (const email of toOrganiser()) {
      for (const fact of [p.order.buyerName, p.order.buyerEmail, o.orderId, o.reference, p.amount, p.eventName, 'after the last tickets sold, so no tickets were issued', 'Refunds are yours to pay', 'Ticketing Terms 6.1']) {
        expect(flat(email)).toContain(fact);
      }
    }
  });

  it('each is sent again until it goes, and nobody is told twice: a second payment report, a sweep and a retry add nothing', async () => {
    const { s, o } = await soldOut();
    const second = await anotherAdmin(s);
    await sweep(s, 37);
    // Resend is down for one of the two admins only.
    mockResendSend.mockImplementation(async (m: { to: string }) =>
      m.to === second.email ? { data: null, error: { message: 'down', name: 'application_error', statusCode: 500 } } : { data: { id: 'ok' }, error: null }
    );
    expect(await queue(s)).toMatchObject({ sent: 3, retried: 1 });
    acceptAllEmails();
    expect((await sendWebhook('charge.success', fakePaystack.pay(o.reference))).status).toBe(200);
    await prisma.ticketOrder.update({ where: { id: o.orderId }, data: { paymentCheckDueAt: new Date(0) } });
    await sweep(s, 38);
    expect(await queue(s, 0.1)).toMatchObject({ sent: 0 }); // not before its wait
    expect(await queue(s, 2)).toMatchObject({ sent: 1 });
    expect(await queue(s, 200)).toEqual({ sent: 0, retried: 0, failed: 0, skipped: 0 });
    // Four emails, one of them tried twice, under its own key both times.
    const calls = mockResendSend.mock.calls.map((c) => ({ to: (c[0] as SentEmail).to, key: JSON.stringify(c[1]) }));
    expect(calls).toHaveLength(5);
    expect(new Set(calls.map((c) => c.key)).size).toBe(4);
    expect(calls.filter((c) => c.to === second.email)).toHaveLength(2);
    expect([toBuyer().length, alerts().length]).toEqual([1, 1]);
  });

  it('refunded before its turn came: nobody is told a refund is still due', async () => {
    const { s, o } = await soldOut();
    await sweep(s, 37);
    await prisma.ticketOrder.update({ where: { id: o.orderId }, data: { status: 'REFUNDED', reviewReason: null } });
    expect(await queue(s)).toMatchObject({ sent: 0, skipped: 3 });
    expect(sentEmails()).toEqual([]);
  });

  it('a full day refuses it too, and leaves the type’s own count alone', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.update({ where: { id: s.ev.dayIds[1]! }, data: { capacity: 1 } });
    const o = await buy(s, s.saturday);
    await sweep(s, 31);
    await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    fakePaystack.pay(o.reference);
    await sweep(s, 37);
    expect(await orderOf(o.orderId)).toMatchObject({ status: 'UNDER_REVIEW', reviewReason: 'SOLD_OUT' });
    expect(await typeOf(s.saturday)).toEqual({ soldCount: 0, heldCount: 0 });
    expect(await prisma.eventDayTicketCount.findUniqueOrThrow({ where: { eventDayId: s.ev.dayIds[1]! } })).toMatchObject({ soldCount: 1, heldCount: 0 });
  });
});

describe('one payment, however often it is reported', () => {
  const once = async (s: Selling, orderId: string) => {
    const order = await orderOf(orderId);
    expect(order.status).toBe('PAID');
    expect(order.tickets).toHaveLength(2);
    expect(order.jobs).toHaveLength(1);
    expect(await typeOf(s.general)).toEqual({ soldCount: 2, heldCount: 0 });
    const ledger = await prisma.paymentLedgerEntry.findMany({ where: { relatedId: orderId } });
    expect(ledger.filter((e) => e.type === 'TICKET_PAYMENT_SUCCEEDED')).toHaveLength(1);
    expect(ledger.filter((e) => e.type === 'COMMISSION_TAKEN')).toHaveLength(1);
    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId } })).toBe(1);
    await queue(s);
    await queue(s, 90);
    expect(sentEmails().filter((e) => /Your tickets/.test(e.subject))).toHaveLength(1);
  };
  // As if the sweep had claimed it just before it was settled.
  const makeDue = (orderId: string) => prisma.ticketOrder.update({ where: { id: orderId }, data: { paymentCheckDueAt: new Date(0) } });

  it('the webhook twice, then a verify, then the sweep: tickets once', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general, 2);
    const data = fakePaystack.pay(o.reference);
    expect((await sendWebhook('charge.success', data)).status).toBe(200);
    expect((await sendWebhook('charge.success', { ...data, log: 'sent again' })).status).toBe(200);
    expect((await orderStatus(o.token, true)).body.data.status).toBe('PAID');
    await makeDue(o.orderId);
    expect(await sweep(s, 4)).toMatchObject({ confirmed: 0, expired: 0 });
    expect((await orderOf(o.orderId)).paymentCheckDueAt).toBeNull();
    await once(s, o.orderId);
  });

  it('all of them at the same moment: tickets once', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general, 2);
    const data = fakePaystack.pay(o.reference);
    await makeDue(o.orderId);
    const [first, second, page] = await Promise.all([
      sendWebhook('charge.success', data),
      sendWebhook('charge.success', { ...data, log: 'sent again' }),
      orderStatus(o.token, true),
      sweep(s, 0),
    ]);
    expect([first.status, second.status, page.status]).toEqual([200, 200, 200]);
    await once(s, o.orderId);
  });

  it('a clash inside the confirmation is a failure Paystack sends again, never taken for a duplicate', async () => {
    const s = await sellingEvent();
    const o = await buy(s, s.general, 2);
    const data = fakePaystack.pay(o.reference);
    vi.spyOn(buyerGuestService, 'linkWithinTransaction').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' })
    );
    expect((await sendWebhook('charge.success', data)).status).toBe(500);
    expect((await orderOf(o.orderId)).status).toBe('PENDING');
    expect((await sendWebhook('charge.success', data)).status).toBe(200);
    await once(s, o.orderId);
  });
});
