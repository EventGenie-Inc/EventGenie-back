import fs from 'node:fs';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { assign, createActor, headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { clearSentEmails, sentEmails } from '../helpers/sent-emails.js';
import { ticketPaymentSweepService } from '../../src/modules/ticket-order/ticket-payment-sweep.service.js';
import { ticketOrderJobWorker } from '../../src/modules/ticket-order/ticket-order-job.worker.js';
import { systemHealthService } from '../../src/modules/system-health/system-health.service.js';
import { formatGuestDate } from '../../src/shared/utils/guest-date.util.js';
import { cleanupTicketSalesFixtures, createOrg, salesUrl } from './helpers.js';
import { buyAndPay, checkout, fakePaystack, latestReference, orderStatus, payOnly, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  REFUNDING A PAYMENT THAT CAME AFTER SELL-OUT (EG-80, Round 2c)
//
//  The organiser refunds it themselves and records it: the buyer's page says
//  so, and nothing counts it as due any more. Paystack paid them for it all
//  the same, so the payout statement lists it before and after.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTicketSalesFixtures();
});

const saDay = (days = 0) => new Date(Date.now() + 2 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const NOTE = 'EFT ref 88213';

// One Saturday ticket: its first buyer's hold is given back, a second buys
// it, and then the first one's payment arrives.
const soldOut = async (fees?: number) => {
  const s = await sellingEvent({ saturdayQuantity: 1 });
  if (fees !== undefined) await request(app).put(`${salesUrl(s.ev.eventId)}/fee-payer`).set(headersFor(s.org.admin)).send({ feePayer: 'ORGANISER' });
  const res = await checkout(s, [{ ticketTypeId: s.saturday, quantity: 1 }]);
  expect(res.status).toBe(201);
  const orderId = res.body.data.orderId as string;
  const reference = await latestReference(orderId);
  await ticketPaymentSweepService.runOnce(new Date(Date.now() + 31 * 60_000), [s.ev.eventId]);
  const sale = await buyAndPay(s, [{ ticketTypeId: s.saturday, quantity: 1 }]);
  const paid = await payOnly(reference, fees === undefined ? {} : { fees });
  expect(await orderOf(orderId)).toMatchObject({ status: 'UNDER_REVIEW', reviewReason: 'SOLD_OUT', paidAt: null });
  return { s, orderId, token: res.body.data.orderToken as string, reference, paid, saleId: sale.orderId };
};
const orderOf = (id: string) => prisma.ticketOrder.findUniqueOrThrow({ where: { id } });
const refunded = (s: Selling, orderId: string, body: unknown = { refundedOn: saDay(), note: NOTE }, actor: Actor = s.org.admin) =>
  request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/refunded`).set(headersFor(actor)).send(body as object);
const get = (s: Selling, path: string) => request(app).get(`${salesUrl(s.ev.eventId)}${path}`).set(headersFor(s.org.admin));
const statementOf = async (s: Selling) => (await get(s, '/statement')).body.data;
const csvOf = async (s: Selling) => (await get(s, '/statement/export')).text.replace('\uFEFF', '').trim().split('\r\n');
const recordsOf = (orderId: string) => prisma.ticketRefundRecord.findMany({ where: { orderId } });
const auditsOf = (s: Selling) => prisma.adminAuditEntry.findMany({ where: { tenantId: s.org.tenantId, action: 'TICKET_ORDER_REFUND_RECORDED' } });
const refundsDue = async () => (await systemHealthService.getHealth()).ticketSales!.refundsDue;

describe('mark as refunded', () => {
  it('records who, when and the note, audited; the buyer is told, and nothing counts it as due', async () => {
    const { s, orderId, token } = await soldOut();
    const { totalCents } = await orderOf(orderId);
    const dueBefore = await refundsDue();
    const before = (await orderStatus(token)).body.data;
    expect(before).toMatchObject({ status: 'UNDER_REVIEW', refundDue: true, organiserRefund: null });
    const listed = async () => ((await get(s, '/orders')).body.data.items as { id: string }[]).find((o) => o.id === orderId);
    expect(await listed()).toMatchObject({ refundDue: true, organiserRefundedOn: null });
    const due = async () => ((await get(s, '/orders?refundDue=SOLD_OUT')).body.data.items as { id: string }[]).map((o) => o.id);
    expect(await due()).toEqual([orderId]);
    const calls = fakePaystack.calls.length;

    const res = await refunded(s, orderId, { refundedOn: saDay(), note: `  ${NOTE} ` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      orderId, status: 'REFUNDED', refundDue: false, amountCents: totalCents, refundedOn: saDay(), note: NOTE, recordedByUserId: s.org.admin.id, alreadyRecorded: false,
    });
    expect(fakePaystack.calls.length).toBe(calls); // no money moves

    const records = await recordsOf(orderId);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ amountCents: totalCents, methodNote: NOTE, recordedByUserId: s.org.admin.id });
    const audits = await auditsOf(s);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: s.org.admin.id, details: { orderId, amountCents: totalCents, refundedOn: saDay(), note: NOTE } });

    const seller = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.org.tenantId } })).name;
    const view = (await orderStatus(token)).body.data;
    expect(view).toMatchObject({ status: 'REFUNDED', refundDue: false, tickets: [], ticketsPdf: null });
    expect(view.organiserRefund).toEqual({
      amountCents: totalCents,
      refundedOn: saDay(),
      message: `${seller} has recorded your refund of R${(totalCents / 100).toFixed(2)} on ${formatGuestDate(new Date(saDay()))}.`,
    });
    // The note is the organiser's own.
    expect(JSON.stringify(view)).not.toContain(NOTE);
    expect(await refundsDue()).toBe(dueBefore - 1);
    expect(await listed()).toMatchObject({ status: 'REFUNDED', refundDue: false, organiserRefundedOn: saDay() });
    expect(await due()).toEqual([]);
    // With the refunds recorded by cancelling tickets.
    expect((await get(s, '/refunds')).body.data).toMatchObject({ items: [{ orderId, amountCents: totalCents, refundedOn: saDay(), methodNote: NOTE, tickets: [] }], totals: { records: 1, amountCents: totalCents } });
  });

  it('only for those who manage the event’s ticket sales', async () => {
    const { s, orderId } = await soldOut();
    const stranger = await createOrg();
    // Even one assigned to this event.
    const vendor = await createActor('EVENT_VENDOR', s.org.tenantId);
    await assign(s.org.tenantId, vendor.id, s.ev.eventId, s.org.admin.id);
    expect((await request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/refunded`).send({ refundedOn: saDay(), note: NOTE })).status).toBe(401);
    expect((await refunded(s, orderId, undefined, vendor)).status).toBe(403);
    expect([403, 404]).toContain((await refunded(s, orderId, undefined, stranger.admin)).status);
    // Another event's admin can't reach it through their own event.
    const other = await sellingEvent();
    expect((await request(app).post(`${salesUrl(other.ev.eventId)}/orders/${orderId}/refunded`).set(headersFor(other.org.admin)).send({ refundedOn: saDay(), note: NOTE })).body.code).toBe('TICKET_ORDER_NOT_FOUND');
    expect((await orderOf(orderId)).status).toBe('UNDER_REVIEW');
    expect(await recordsOf(orderId)).toHaveLength(0);
  });

  it('needs a note and a real date, from the payment to today', async () => {
    const { s, orderId } = await soldOut();
    for (const [body, code] of [
      [{ refundedOn: saDay() }, 'TICKET_REFUND_NOTE_REQUIRED'],
      [{ refundedOn: saDay(), note: '   ' }, 'TICKET_REFUND_NOTE_REQUIRED'],
      [{ note: NOTE }, 'TICKET_REFUND_DATE_REQUIRED'],
      [{ refundedOn: '2026-02-30', note: NOTE }, 'TICKET_CANCEL_REFUND_INVALID'],
      [{ refundedOn: saDay(1), note: NOTE }, 'TICKET_CANCEL_REFUND_INVALID'],
      [{ refundedOn: saDay(-3), note: NOTE }, 'TICKET_CANCEL_REFUND_INVALID'],
      [{ refundedOn: saDay(), note: 'x'.repeat(201) }, 'TICKET_CANCEL_REFUND_INVALID'],
    ] as const) {
      const res = await refunded(s, orderId, body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([422, code]);
    }
    expect((await orderOf(orderId)).status).toBe('UNDER_REVIEW');
    expect(await auditsOf(s)).toHaveLength(0);
  });

  it('only for an order whose refund is due: not a sale, nor one under review for anything else', async () => {
    const { s, orderId, saleId } = await soldOut();
    const refuse = async (id: string) => {
      const before = await orderOf(id);
      const res = await refunded(s, id);
      expect([res.status, res.body.code]).toEqual([409, 'TICKET_REFUND_NOT_DUE']);
      expect((await orderOf(id)).status).toBe(before.status);
      expect(await recordsOf(id)).toHaveLength(0);
    };
    await refuse(saleId);
    for (const data of [
      { status: 'UNDER_REVIEW', reviewReason: 'PAYMENT_MISMATCH' },
      { status: 'UNDER_REVIEW', reviewReason: 'DISPUTE' },
      { status: 'REFUNDED', reviewReason: null }, // through Paystack
    ] as const) {
      await prisma.ticketOrder.update({ where: { id: orderId }, data });
      await refuse(orderId);
    }
  });

  it('once: again, or by two people at the same moment, the first record stands', async () => {
    const { s, orderId } = await soldOut();
    const colleague = await createActor('TENANT_ADMIN', s.org.tenantId);
    const both = await Promise.all([refunded(s, orderId), refunded(s, orderId, { refundedOn: saDay(), note: 'Mine' }, colleague)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.body.data.alreadyRecorded).sort()).toEqual([false, true]);
    const first = both.find((r) => !r.body.data.alreadyRecorded)!.body.data;
    const again = await refunded(s, orderId, { refundedOn: saDay(), note: 'Another note' });
    expect(again.body.data).toEqual({ ...first, alreadyRecorded: true });
    expect(await recordsOf(orderId)).toHaveLength(1);
    expect(await auditsOf(s)).toHaveLength(1);
  });

  it('the organiser’s email says how, and none goes out once it is recorded', async () => {
    const { s, orderId } = await soldOut();
    await ticketOrderJobWorker.runOnce({ eventIds: [s.ev.eventId] });
    const email = sentEmails().find((e) => /Refund due to a buyer/.test(e.subject))!;
    expect(email.text.replace(/\s+/g, ' ')).toContain('mark the order as refunded in your ticket sales, with the date and a note');
    clearSentEmails();
    await prisma.ticketOrderJob.updateMany({ where: { orderId }, data: { status: 'QUEUED', finishedAt: null } });
    await refunded(s, orderId);
    await ticketOrderJobWorker.runOnce({ eventIds: [s.ev.eventId] });
    expect(sentEmails()).toEqual([]);
  });
});

describe('the payout statement', () => {
  // What Paystack's split says it sent to the organiser.
  const sentBy = (data: Record<string, unknown>) => (data['fees_split'] as { subaccount: number }).subaccount;

  it('lists the payment as its own row, due and then refunded, and the totals match the payout both times', async () => {
    const { s, orderId, saleId, paid } = await soldOut();
    const order = await orderOf(orderId);
    const sale = await orderOf(saleId);
    const payout = sale.subtotalCents + sentBy(paid);
    const row = async () => ((await statementOf(s)).items as { orderId: string }[]).find((r) => r.orderId === orderId);
    const same = {
      kind: 'PAID_AFTER_SELL_OUT', tickets: 0, salesCents: 15_000, bookingFeeCents: order.totalCents - 15_000, guestPaidCents: order.totalCents,
      commissionCents: 300, feesDeductedCents: 0, netCents: sentBy(paid), paystackReference: order.paidReference,
    };
    const late = { orders: 1, guestPaidCents: order.totalCents, netCents: 15_000 };

    expect(await row()).toMatchObject({ ...same, status: 'UNDER_REVIEW', statusLabel: 'Paid after sell-out: refund due', refundDue: true, refundedOn: null });
    const before = await statementOf(s);
    expect(before.items.map((r: { kind: string }) => r.kind).sort()).toEqual(['PAID_AFTER_SELL_OUT', 'SALE']);
    expect(before.totals).toMatchObject({
      orders: 2, tickets: 1, salesCents: 30_000, netCents: payout, takenBackOrders: 0,
      paidAfterSellOut: { ...late, refundDueOrders: 1, refundDueCents: order.totalCents },
      includes: 'Includes 1 sale and 1 payment received after sell-out. Refunds you pay buyers yourself are not taken off.',
    });

    expect((await refunded(s, orderId)).status).toBe(200);
    expect(await row()).toMatchObject({ ...same, status: 'REFUNDED', statusLabel: `Paid after sell-out: refunded on ${saDay()}`, refundDue: false, refundedOn: saDay() });
    const after = await statementOf(s);
    expect(after.totals).toEqual({ ...before.totals, paidAfterSellOut: { ...late, refundDueOrders: 0, refundDueCents: 0 } });
  });

  it('the CSV has the row and a last line of totals', async () => {
    const { s, orderId } = await soldOut();
    const find = (lines: string[]) => lines.find((l) => l.includes(orderId))!;
    const total = `Total,,,,Includes 1 sale and 1 payment received after sell-out. Refunds you pay buyers yourself are not taken off.,1,300.00,,`;
    const due = await csvOf(s);
    expect(due).toHaveLength(4);
    expect(find(due)).toMatch(/,Paid after sell-out: refund due,0,150\.00,Guest,.*,3\.00,.*,0\.00,150\.00$/);
    expect(due[3]!.startsWith(total)).toBe(true);
    // Each money column of the last line is the sum of the rows above it.
    const cells = due.map((l) => l.split(','));
    for (const c of [5, 6, 8, 9, 10, 11, 12, 13]) {
      expect(Number(cells[3]![c]), cells[0]![c]).toBeCloseTo(Number(cells[1]![c]) + Number(cells[2]![c]), 2);
    }
    await refunded(s, orderId);
    const done = await csvOf(s);
    expect(find(done)).toContain(`,Paid after sell-out: refunded on ${saDay()},0,150.00,`);
    expect(done[3]).toBe(due[3]);
  });

  it('the organiser paying the fees: its net is after them, with Paystack’s real fee', async () => {
    const { s, orderId } = await soldOut(829);
    const { items } = await statementOf(s);
    expect((items as { orderId: string }[]).find((r) => r.orderId === orderId)).toMatchObject({
      feePayer: 'ORGANISER', guestPaidCents: 15_000, commissionCents: 300, processingFeeCents: 829, feesDeductedCents: 1_129, netCents: 13_871, estimated: false,
    });
  });

  it.each([
    ['before the organiser recorded a refund', false],
    ['even after they had', true],
  ])('refunded through Paystack %s: the money went back, so it is in no total', async (_when, recordedFirst) => {
    const { s, orderId, token, reference } = await soldOut();
    if (recordedFirst) await refunded(s, orderId);
    const { totalCents } = await orderOf(orderId);
    await sendWebhook('refund.processed', { id: Date.now() + Math.floor(Math.random() * 1e6), transaction_reference: reference, amount: totalCents, currency: 'ZAR', status: 'processed' });
    const { items, totals } = await statementOf(s);
    expect((items as { orderId: string }[]).find((r) => r.orderId === orderId)).toMatchObject({ status: 'REFUNDED', statusLabel: 'Refunded through Paystack', refundDue: false, refundedOn: null, netCents: null });
    expect(totals).toMatchObject({ orders: 1, netCents: 15_000, takenBackOrders: 1, paidAfterSellOut: { orders: 0 }, includes: 'Includes 1 sale. Leaves out 1 payment refunded through Paystack or lost to a chargeback.' });
    expect((await orderStatus(token)).body.data.organiserRefund).toBeNull();
    expect((await refunded(s, orderId)).body.code).toBe('TICKET_REFUND_NOT_DUE');
  });

  it('the migration finds the payments from before it', async () => {
    const { s, orderId, saleId } = await soldOut();
    const { soldOutPaidAt } = await orderOf(orderId);
    expect(soldOutPaidAt).not.toBeNull();
    await prisma.ticketOrder.update({ where: { id: orderId }, data: { soldOutPaidAt: null } });
    expect((await statementOf(s)).total).toBe(1);
    const sql = fs.readFileSync('prisma/migrations/20261230130000_eg_80_sold_out_refunds/migration.sql', 'utf8');
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE ')));
    expect(Math.abs((await orderOf(orderId)).soldOutPaidAt!.getTime() - soldOutPaidAt!.getTime())).toBeLessThan(60_000);
    expect((await orderOf(saleId)).soldOutPaidAt).toBeNull();
    expect((await statementOf(s)).total).toBe(2);
  });
});
