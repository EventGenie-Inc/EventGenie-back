import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { acceptAllEmails, clearSentEmails, sentEmails, type SentEmail } from '../helpers/sent-emails.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { ticketOrderJobWorker } from '../../src/modules/ticket-order/ticket-order-job.worker.js';
import { systemHealthService } from '../../src/modules/system-health/system-health.service.js';
import { formatGuestDate } from '../../src/shared/utils/guest-date.util.js';
import { cleanupTicketSalesFixtures, salesUrl } from './helpers.js';
import { checkout, fakePaystack, latestReference, orderStatus, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  AN ORDER PAID TWICE (EG-80, Round 3, fix 8)
//
//  The buyer tries again, then pays both attempts. Paystack pays the second
//  to the organiser too, so it is a payment of its own that they owe back:
//  recorded once however it is reported, the buyer, the Tenant Admins and
//  ADMIN_EMAIL told once each, on the payout statement, and marked as
//  refunded as in Round 2c. The order and its tickets are never touched.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
  vi.stubEnv('ADMIN_EMAIL', 'admin@test.invalid');
  vi.stubEnv('ADMIN_CC_EMAILS', 'cc@test.invalid');
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  acceptAllEmails();
  await cleanupTicketSalesFixtures();
});

const NOTE = 'EFT ref 99120';
const saDay = (days = 0) => new Date(Date.now() + 2 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const orderOf = (id: string) => prisma.ticketOrder.findUniqueOrThrow({ where: { id }, include: { tickets: true, payments: { orderBy: { createdAt: 'asc' } }, jobs: true } });
const paymentOf = (reference: string) => prisma.ticketOrderPayment.findUniqueOrThrow({ where: { reference } });
const sweep = (s: Selling, minutes: number) => ticketPaymentSweepService.runOnce(new Date(Date.now() + minutes * 60_000), [s.ev.eventId]);
const queue = (s: Selling) => ticketOrderJobWorker.runOnce({ eventIds: [s.ev.eventId] });
const get = (s: Selling, path: string) => request(app).get(`${salesUrl(s.ev.eventId)}${path}`).set(headersFor(s.org.admin));
const refunded = (s: Selling, orderId: string, body: unknown = { refundedOn: saDay(), note: NOTE }, actor: Actor = s.org.admin) =>
  request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/refunded`).set(headersFor(actor)).send(body as object);
const flat = (e: SentEmail | undefined) => (e?.text ?? '').replace(/\s+/g, ' ');
const sentBy = (data: Record<string, unknown>) => (data['fees_split'] as { subaccount: number }).subaccount;
const refundWebhook = (reference: string, amount: number) =>
  sendWebhook('refund.processed', { id: Date.now() + Math.floor(Math.random() * 1e6), transaction_reference: reference, amount, currency: 'ZAR', status: 'processed' });

// An order with two attempts (the first failed, then a retry), neither paid.
const twoAttempts = async (feesFromOrganiser = false) => {
  const s = await sellingEvent();
  if (feesFromOrganiser) await request(app).put(`${salesUrl(s.ev.eventId)}/fee-payer`).set(headersFor(s.org.admin)).send({ feePayer: 'ORGANISER' });
  const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 2 }]);
  expect(res.status).toBe(201);
  const orderId = res.body.data.orderId as string;
  const token = res.body.data.orderToken as string;
  const old = await latestReference(orderId);
  fakePaystack.fail(old);
  await sendWebhook('charge.failed', fakePaystack.webhookDataFor(old));
  expect((await request(app).post('/api/ticket-orders/retry').send({ token })).status).toBe(201);
  return { s, orderId, token, old, current: await latestReference(orderId) };
};
// ...and then both paid, both webhooks arriving.
const paidTwice = async (fees?: number) => {
  const o = await twoAttempts(fees !== undefined);
  const how = fees === undefined ? {} : { fees };
  const first = fakePaystack.pay(o.current, how);
  expect((await sendWebhook('charge.success', first)).status).toBe(200);
  const second = fakePaystack.pay(o.old, how);
  expect((await sendWebhook('charge.success', second)).status).toBe(200);
  return { ...o, first, second, paymentId: (await paymentOf(o.old)).id };
};

// Everything that records it, once.
const recordedOnce = async (o: { orderId: string; old: string }) => {
  const payment = await paymentOf(o.old);
  expect(payment).toMatchObject({ status: 'DUPLICATE', organiserRefundedOn: null, takenBackAs: null });
  expect(payment.duplicatePaidAt).not.toBeNull();
  expect(await prisma.paymentLedgerEntry.count({ where: { type: 'PAYMENT_DUPLICATE', paystackReference: o.old } })).toBe(1);
  expect(await prisma.paymentMismatch.count({ where: { kind: 'DUPLICATE_PAYMENT', paystackReference: o.old } })).toBe(1);
  const jobs = await prisma.ticketOrderJob.findMany({ where: { orderId: o.orderId, kind: { not: 'CONFIRMATION_EMAIL' } } });
  expect(jobs.map((j) => j.kind).sort()).toEqual(['PAID_TWICE_BUYER', 'PAID_TWICE_ORGANISER', 'PAID_TWICE_REFUND_ALERT']);
  const order = await orderOf(o.orderId);
  expect(order.status).toBe('PAID');
  expect(order.tickets.map((t) => t.status)).toEqual(['VALID', 'VALID']);
};
const threeEmails = () => ({
  alert: sentEmails().filter((e) => /Refund needed: a ticket order was paid for twice/.test(e.subject)),
  buyer: sentEmails().filter((e) => /You paid twice/.test(e.subject)),
  organiser: sentEmails().filter((e) => /Refund due to a buyer who paid twice/.test(e.subject)),
});

describe('recorded once', () => {
  it('two payments, then the webhook again, then the sweep: one record, one email each', async () => {
    const o = await paidTwice();
    await recordedOnce(o);
    // Paystack sends it again, and once more under another event id.
    expect((await sendWebhook('charge.success', o.second)).status).toBe(200);
    expect((await sendWebhook('charge.success', { ...o.second, id: Number(o.second['id']) + 1 })).status).toBe(200);
    await recordedOnce(o);
    await queue(o.s);
    for (const minutes of [4, 31, 120]) await sweep(o.s, minutes);
    await recordedOnce(o);
    await queue(o.s);

    const { alert, buyer, organiser } = threeEmails();
    expect([alert.length, buyer.length, organiser.length]).toEqual([1, 1, 1]);
    const order = await orderOf(o.orderId);
    const amount = `R${(order.totalCents / 100).toFixed(2)}`;
    expect(alert[0]).toMatchObject({ cc: ['cc@test.invalid'] });
    expect([alert[0]!.to].flat()).toEqual(['admin@test.invalid']);
    expect(flat(alert[0])).toContain("Don't refund it from Paystack's dashboard as well");
    expect(flat(alert[0])).toContain(o.old);
    expect(buyer[0]!.to).toBe(order.buyerEmail);
    expect(flat(buyer[0])).toContain('Your tickets are paid for by the first and stay valid.');
    expect(flat(buyer[0])).toContain(`The second, of ${amount}, bought nothing extra`);
    expect(organiser[0]!.to).toBe(o.s.org.admin.email);
    expect(flat(organiser[0])).toContain('mark the second payment as refunded in your ticket sales');
    // The old one-off alert is not sent as well.
    expect(sentEmails().filter((e) => /^Duplicate payment/.test(e.subject))).toEqual([]);
  });

  it('its webhook never came: the sweep finds it, once, though the order is long paid', async () => {
    const o = await twoAttempts();
    expect((await sendWebhook('charge.success', fakePaystack.pay(o.current))).status).toBe(200);
    const planned = (await orderOf(o.orderId)).paymentCheckDueAt;
    expect(planned).not.toBeNull();
    await sweep(o.s, 4); // not paid yet
    expect((await paymentOf(o.old)).status).toBe('FAILED');
    const late = fakePaystack.pay(o.old);
    await sweep(o.s, 15);
    await recordedOnce(o);
    expect((await sendWebhook('charge.success', late)).status).toBe(200);
    await sweep(o.s, 120);
    await recordedOnce(o);
    // Nothing is left to ask about.
    expect((await orderOf(o.orderId)).paymentCheckDueAt).toBeNull();
  });

  it('the webhook and the sweep at the same moment', async () => {
    const o = await twoAttempts();
    await sendWebhook('charge.success', fakePaystack.pay(o.current));
    const late = fakePaystack.pay(o.old);
    await Promise.all([sweep(o.s, 4), sendWebhook('charge.success', late), sendWebhook('charge.success', { ...late, id: Number(late['id']) + 1 })]);
    await recordedOnce(o);
  });

  it('an order with one attempt is not asked about again once paid', async () => {
    const s = await sellingEvent();
    const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    await sendWebhook('charge.success', fakePaystack.pay(await latestReference(res.body.data.orderId)));
    expect((await orderOf(res.body.data.orderId)).paymentCheckDueAt).toBeNull();
  });

  it('paid a third time: a payment and emails of its own', async () => {
    const o = await paidTwice();
    const third = `tko_third_${o.orderId}`;
    const order = await orderOf(o.orderId);
    await prisma.ticketOrderPayment.create({ data: { orderId: o.orderId, reference: third } });
    await sendWebhook('charge.success', { ...o.second, id: Number(o.second['id']) + 7, reference: third });
    expect(await prisma.ticketOrderJob.count({ where: { orderId: o.orderId, kind: 'PAID_TWICE_BUYER' } })).toBe(2);
    // Which one was refunded has to be said.
    expect((await refunded(o.s, o.orderId)).body.code).toBe('TICKET_REFUND_PAYMENT_REQUIRED');
    const res = await refunded(o.s, o.orderId, { refundedOn: saDay(), note: NOTE, paymentId: o.paymentId });
    expect([res.status, res.body.data.paymentId, res.body.data.amountCents]).toEqual([200, o.paymentId, order.totalCents]);
    expect((await paymentOf(third)).organiserRefundedOn).toBeNull();
  });
});

describe('mark as refunded', () => {
  it('records the refund on the second payment, audited; the order and its tickets stay; the buyer is told', async () => {
    const o = await paidTwice();
    const { totalCents } = await orderOf(o.orderId);
    const dueBefore = (await systemHealthService.getHealth()).ticketSales!.refundsDue;
    const listed = async () => ((await get(o.s, '/orders')).body.data.items as { id: string }[]).find((x) => x.id === o.orderId);
    expect(await listed()).toMatchObject({ status: 'PAID', refundDue: false, duplicatePayments: [{ paymentId: o.paymentId, reference: o.old, amountCents: totalCents, refundDue: true, organiserRefundedOn: null }] });
    const seller = (await prisma.tenant.findUniqueOrThrow({ where: { id: o.s.org.tenantId } })).name;
    const amount = `R${(totalCents / 100).toFixed(2)}`;
    expect((await orderStatus(o.token)).body.data).toMatchObject({
      status: 'PAID', refundDue: false, organiserRefund: null,
      duplicatePayments: [{ amountCents: totalCents, refundDue: true, refundedOn: null, message: `You paid twice for this order. ${seller} will refund your second payment of ${amount}.` }],
    });

    const res = await refunded(o.s, o.orderId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ orderId: o.orderId, paymentId: o.paymentId, status: 'PAID', refundDue: false, amountCents: totalCents, refundedOn: saDay(), note: NOTE, alreadyRecorded: false });
    const again = await refunded(o.s, o.orderId, { refundedOn: saDay(), note: 'Another' });
    expect(again.body.data).toEqual({ ...res.body.data, alreadyRecorded: true });
    expect(await prisma.ticketRefundRecord.findMany({ where: { orderId: o.orderId } })).toMatchObject([{ paymentId: o.paymentId, amountCents: totalCents, methodNote: NOTE }]);
    expect(await prisma.adminAuditEntry.count({ where: { tenantId: o.s.org.tenantId, action: 'TICKET_ORDER_REFUND_RECORDED' } })).toBe(1);

    const order = await orderOf(o.orderId);
    expect(order).toMatchObject({ status: 'PAID', organiserRefundedOn: null });
    expect(order.tickets.map((t) => t.status)).toEqual(['VALID', 'VALID']);
    expect((await systemHealthService.getHealth()).ticketSales!.refundsDue).toBe(dueBefore - 1);
    expect(await listed()).toMatchObject({ duplicatePayments: [{ refundDue: false, organiserRefundedOn: saDay() }] });
    const view = (await orderStatus(o.token)).body.data;
    expect(view.duplicatePayments).toMatchObject([{ refundDue: false, refundedOn: saDay(), message: `${seller} has recorded your refund of ${amount} on ${formatGuestDate(new Date(saDay()))}, for the second time you paid for this order.` }]);
    expect(JSON.stringify(view)).not.toContain(NOTE);
    // No email about it goes out any more.
    clearSentEmails();
    await queue(o.s);
    expect(Object.values(threeEmails()).flat()).toEqual([]);
  });

  it('by the same rules: who may, the note, the date, and only while it is due', async () => {
    const o = await paidTwice();
    const vendor = await createActor('EVENT_VENDOR', o.s.org.tenantId);
    expect([403, 404]).toContain((await refunded(o.s, o.orderId, undefined, vendor)).status);
    for (const [body, code] of [
      [{ refundedOn: saDay() }, 'TICKET_REFUND_NOTE_REQUIRED'],
      [{ note: NOTE }, 'TICKET_REFUND_DATE_REQUIRED'],
      [{ refundedOn: saDay(1), note: NOTE }, 'TICKET_CANCEL_REFUND_INVALID'],
      [{ refundedOn: saDay(-3), note: NOTE }, 'TICKET_CANCEL_REFUND_INVALID'],
    ] as const) expect((await refunded(o.s, o.orderId, body)).body.code).toBe(code);
    const paid = (await orderOf(o.orderId)).payments.find((p) => p.reference === o.current)!;
    // The payment that bought the tickets is never one to refund here.
    expect((await refunded(o.s, o.orderId, { refundedOn: saDay(), note: NOTE, paymentId: paid.id })).body.code).toBe('TICKET_REFUND_NOT_DUE');
    expect(await prisma.ticketRefundRecord.count({ where: { orderId: o.orderId } })).toBe(0);
  });
});

describe('the orders list, only those due a refund', () => {
  const listed = async (s: Selling, query: string) => {
    const res = await get(s, `/orders?${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ids = (res.body.data.items as { id: string }[]).map((o) => o.id);
    return { ids, total: res.body.data.total as number };
  };

  it('?refundDue=PAID_TWICE: the order until its second payment is refunded, and the total agrees', async () => {
    const o = await paidTwice();
    const once = await checkout(o.s, [{ ticketTypeId: o.s.general, quantity: 1 }]);
    fakePaystack.pay(await latestReference(once.body.data.orderId));
    expect((await listed(o.s, '')).total).toBe(2);
    expect(await listed(o.s, 'refundDue=PAID_TWICE')).toEqual({ ids: [o.orderId], total: 1 });
    expect(await listed(o.s, 'refundDue=paid_twice&status=PAID&search= ')).toEqual({ ids: [o.orderId], total: 1 });
    expect(await listed(o.s, 'refundDue=PAID_TWICE&status=PENDING')).toEqual({ ids: [], total: 0 });
    // Paid twice, not after sell-out; and another event's is not here.
    expect(await listed(o.s, 'refundDue=SOLD_OUT')).toEqual({ ids: [], total: 0 });
    expect(await listed(await sellingEvent(), 'refundDue=PAID_TWICE')).toEqual({ ids: [], total: 0 });

    expect((await refunded(o.s, o.orderId, { refundedOn: saDay(), note: NOTE, paymentId: o.paymentId })).status).toBe(200);
    expect(await listed(o.s, 'refundDue=PAID_TWICE')).toEqual({ ids: [], total: 0 });
  });

  it('two second payments on one order list it once', async () => {
    const o = await paidTwice();
    await prisma.ticketOrderPayment.create({ data: { orderId: o.orderId, reference: `third-${o.orderId}`, status: 'DUPLICATE', duplicatePaidAt: new Date() } });
    expect(await listed(o.s, 'refundDue=PAID_TWICE')).toEqual({ ids: [o.orderId], total: 1 });
  });

  it('anything else is a 400', async () => {
    const s = await sellingEvent();
    expect((await get(s, '/orders?refundDue=yes')).status).toBe(400);
  });
});

describe('the payout statement', () => {
  it('has the second payment as its own row, due and then refunded, and the totals match the payout both times', async () => {
    const o = await paidTwice(829);
    const payout = sentBy(o.first) + sentBy(o.second);
    const { totalCents } = await orderOf(o.orderId);
    const read = async () => (await get(o.s, '/statement')).body.data;
    const before = await read();
    expect(before.total).toBe(2);
    expect(before.items.map((r: { kind: string }) => r.kind)).toEqual(['SALE', 'PAID_TWICE']);
    expect(before.items[1]).toMatchObject({
      orderId: o.orderId, paymentId: o.paymentId, paystackReference: o.old, tickets: 0, statusLabel: 'Paid twice: refund due', refundDue: true, refundedOn: null, guestPaidCents: totalCents, netCents: sentBy(o.second),
    });
    const part = { orders: 1, guestPaidCents: totalCents, netCents: sentBy(o.second) };
    expect(before.totals).toMatchObject({
      orders: 2, tickets: 2, netCents: payout, takenBackOrders: 0, paidTwice: { ...part, refundDueOrders: 1, refundDueCents: totalCents },
      includes: 'Includes 1 sale and 1 second payment for an order already paid. Refunds you pay buyers yourself are not taken off.',
    });
    const csv = async () => (await get(o.s, '/statement/export')).text.replace('\uFEFF', '').trim().split('\r\n');
    const due = await csv();
    expect(due).toHaveLength(4);
    expect(due[2]).toContain(',Paid twice: refund due,0,');
    expect(due[3]!.endsWith(`,${(payout / 100).toFixed(2)}`)).toBe(true);

    expect((await refunded(o.s, o.orderId)).status).toBe(200);
    const after = await read();
    expect(after.items[1]).toMatchObject({ statusLabel: `Paid twice: refunded on ${saDay()}`, refundDue: false, refundedOn: saDay(), netCents: sentBy(o.second) });
    expect(after.totals).toEqual({ ...before.totals, paidTwice: { ...part, refundDueOrders: 0, refundDueCents: 0 } });
    expect((await csv())[3]).toBe(due[3]);
  });

  it('a page at a time, the rows come in the same order as all together', async () => {
    const o = await paidTwice();
    const all = (await get(o.s, '/statement')).body.data.items;
    const paged = [];
    for (const page of [1, 2]) paged.push(...(await get(o.s, `/statement?pageSize=1&page=${page}`)).body.data.items);
    expect(paged).toEqual(all);
  });
});

describe('Paystack takes the second payment back', () => {
  it.each([
    ['a refund', false],
    ['a refund, after the organiser had recorded theirs', true],
  ])('%s: only that payment; the buyer keeps their tickets', async (_what, recordedFirst) => {
    const o = await paidTwice();
    const { totalCents } = await orderOf(o.orderId);
    if (recordedFirst) await refunded(o.s, o.orderId);
    expect((await refundWebhook(o.old, totalCents)).status).toBe(200);
    const order = await orderOf(o.orderId);
    expect(order.status).toBe('PAID');
    expect(order.tickets.map((t) => t.status)).toEqual(['VALID', 'VALID']);
    expect(await paymentOf(o.old)).toMatchObject({ takenBackAs: 'REFUNDED', organiserRefundedOn: null });
    const { items, totals } = (await get(o.s, '/statement')).body.data;
    expect(items[1]).toMatchObject({ status: 'REFUNDED', statusLabel: 'Refunded through Paystack', refundDue: false, netCents: null });
    expect(totals).toMatchObject({ orders: 1, takenBackOrders: 1, paidTwice: { orders: 0 }, includes: 'Includes 1 sale. Leaves out 1 payment refunded through Paystack or lost to a chargeback.' });
    expect((await refunded(o.s, o.orderId)).body.code).toBe('TICKET_REFUND_NOT_DUE');
  });

  it('a chargeback on it, opened and lost: the order never goes under review', async () => {
    const o = await paidTwice();
    const { totalCents } = await orderOf(o.orderId);
    const dispute = { id: Date.now() + Math.floor(Math.random() * 1e6), transaction: { reference: o.old }, refund_amount: totalCents, currency: 'ZAR' };
    await sendWebhook('charge.dispute.create', { ...dispute, status: 'awaiting-merchant-feedback' });
    expect((await orderOf(o.orderId)).status).toBe('PAID');
    await sendWebhook('charge.dispute.resolve', { ...dispute, status: 'resolved', resolution: 'merchant-accepted' });
    expect((await orderOf(o.orderId)).tickets.map((t) => t.status)).toEqual(['VALID', 'VALID']);
    expect((await paymentOf(o.old)).takenBackAs).toBe('REVERSED');
  });

  it('a refund of the payment that bought the tickets still voids them, and leaves the second one due', async () => {
    const o = await paidTwice();
    const { totalCents } = await orderOf(o.orderId);
    await refundWebhook(o.current, totalCents);
    const order = await orderOf(o.orderId);
    expect(order.status).toBe('REFUNDED');
    expect(order.tickets.map((t) => t.status)).toEqual(['REFUNDED', 'REFUNDED']);
    expect((await paymentOf(o.old)).takenBackAs).toBeNull();
  });
});
