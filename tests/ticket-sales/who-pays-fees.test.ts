import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { sentEmails, clearSentEmails } from '../helpers/sent-emails.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { paymentReconciliationService } from '../../src/modules/payment-reconciliation/payment-reconciliation.service.js';
import { cleanupTicketSalesFixtures, createOrg, createTicketedEvent, createType, givePayoutAccount, salesUrl, setSales, ticketsUrl, updateType } from './helpers.js';
import { buyAndPay, buyerEmail, checkout, fakePaystack, latestReference, orderStatus, pay, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  WHO PAYS THE FEES (EG-63, Round 1)
//
//  Per event: GUESTS (the default, fees on top) or ORGANISER (the guest pays
//  the ticket price, the fees come out of the payout). Figures: 2% on every
//  plan; a R200 ticket is R212.24 with the guests paying, and R200.00 with
//  R4.00 + R7.82 deducted (R188.18 net) with the organiser paying. Paystack
//  is the fake at fetch: nothing leaves the machine.
// ─────────────────────────────────────────

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupTicketSalesFixtures();
});

const setPayer = (actor: Actor, eventId: string, feePayer: unknown) =>
  request(app).put(`${salesUrl(eventId)}/fee-payer`).set(headersFor(actor)).send({ feePayer });
const get = (actor: Actor, eventId: string, path: string) => request(app).get(`${salesUrl(eventId)}${path}`).set(headersFor(actor));
const orderOf = (id: string) => prisma.ticketOrder.findUniqueOrThrow({ where: { id } });
const payerOf = async (eventId: string) => (await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).ticketFeePayer;
const auditOf = (tenantId: string) => prisma.adminAuditEntry.findMany({ where: { tenantId, action: 'TICKET_FEE_PAYER_CHANGED' }, orderBy: { createdAt: 'asc' } });
const initOf = (reference: string) => fakePaystack.callsTo('POST', '/transaction/initialize').find((c) => c.body?.['reference'] === reference)!.body!;

const organiserPays = async (): Promise<Selling> => {
  const s = await sellingEvent();
  const res = await setPayer(s.org.admin, s.ev.eventId, 'ORGANISER');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return s;
};
const buyOne = async (s: Selling, overrides: Record<string, unknown> = {}) => {
  const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], overrides);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.orderId as string, token: res.body.data.orderToken as string, view: res.body.data, reference: await latestReference(res.body.data.orderId) };
};

describe('the setting', () => {
  it('GUESTS until changed; a change is saved, shown and audited once', async () => {
    const s = await sellingEvent();
    expect((await get(s.org.admin, s.ev.eventId, '')).body.data.feePayer).toBe('GUESTS');
    const res = await setPayer(s.org.admin, s.ev.eventId, 'ORGANISER');
    expect(res.body.data).toMatchObject({ feePayer: 'ORGANISER', requirements: { everyPriceCoversFees: true } });
    await setPayer(s.org.admin, s.ev.eventId, 'ORGANISER'); // no change, no entry
    const entries = await auditOf(s.org.tenantId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUserId: s.org.admin.id, details: { eventId: s.ev.eventId, from: 'GUESTS', to: 'ORGANISER', salesOn: true } });
  }, 60_000);

  it("an Event Admin may change it; another organisation's admin, a vendor admin and no sign-in may not", async () => {
    const s = await sellingEvent();
    const id = s.ev.eventId;
    expect((await setPayer(s.org.eventAdmin, id, 'ORGANISER')).status).toBe(200);
    const other = await createOrg();
    expect((await setPayer(other.admin, id, 'GUESTS')).status).toBe(404);
    expect((await get(other.admin, id, '/statement')).status).toBe(404);
    expect((await get(other.admin, id, '/price-preview?priceCents=20000')).status).toBe(404);
    const vendor = await createActor('EVENT_VENDOR', s.org.tenantId);
    expect((await setPayer(vendor, id, 'GUESTS')).status).toBe(403);
    expect((await request(app).put(`${salesUrl(id)}/fee-payer`).send({ feePayer: 'GUESTS' })).status).toBe(401);
    expect(await payerOf(id)).toBe('ORGANISER');
  }, 60_000);

  it('anything else is refused (there is no split)', async () => {
    const s = await sellingEvent();
    for (const bad of ['SPLIT', 'guests', '', null, 1, ['GUESTS']]) {
      const res = await setPayer(s.org.admin, s.ev.eventId, bad);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('TICKET_SALES_FEE_PAYER_INVALID');
    }
    expect(await payerOf(s.ev.eventId)).toBe('GUESTS');
  }, 60_000);
});

describe('what the guest sees and pays', () => {
  const publicType = async (s: Selling) => {
    const res = await request(app).get(`/api/public-events/${s.ev.shareToken}`);
    return { body: JSON.stringify(res.body), type: res.body.data.ticketSales.ticketTypes.find((t: { id: string }) => t.id === s.general) };
  };
  const quote = (s: Selling) => request(app).post('/api/ticket-orders/quote').send({ shareToken: s.ev.shareToken, items: [{ ticketTypeId: s.general, quantity: 2 }] });

  it('organiser pays: the page, the quote and the order all say the ticket price, with no fee and no word of the deduction', async () => {
    const s = await organiserPays();
    const { type, body } = await publicType(s);
    expect(type).toMatchObject({ priceCents: 20_000, allInPriceCents: 20_000, fees: { commissionCents: 0, platformFixedFeeCents: 0, processingFeeCents: 0, totalCents: 0 } });
    expect(body).not.toMatch(/feePayer|organiserNet|feesDeducted/i);
    const q = await quote(s);
    expect(q.body.data.amounts).toEqual({ subtotalCents: 40_000, commissionBps: 0, feesCents: 0, totalCents: 40_000, currency: 'ZAR' });
    expect(q.body.data.items[0].allInUnitPriceCents).toBe(20_000);

    const o = await buyOne(s);
    expect(o.view.amounts).toEqual({ subtotalCents: 20_000, commissionBps: 0, commissionCents: 0, platformFixedFeeCents: 0, processingFeeCents: 0, feesCents: 0, totalCents: 20_000, currency: 'ZAR' });
    expect(o.view.items[0].allInUnitPriceCents).toBe(20_000);
    expect(JSON.stringify(o.view)).not.toMatch(/feePayer|organiserNet|feesDeducted/i);
  }, 60_000);

  it('guests pay: the page, the quote and the order as before', async () => {
    const s = await sellingEvent();
    expect((await publicType(s)).type).toMatchObject({ priceCents: 20_000, allInPriceCents: 21_224, fees: { commissionCents: 400, processingFeeCents: 824, totalCents: 1_224 } });
    expect((await quote(s)).body.data.amounts).toMatchObject({ subtotalCents: 40_000, commissionBps: 200 });
    const o = await buyOne(s);
    expect(o.view.amounts).toMatchObject({ subtotalCents: 20_000, commissionBps: 200, commissionCents: 400, processingFeeCents: 824, feesCents: 1_224, totalCents: 21_224 });
  }, 60_000);
});

describe('the Paystack request and the order record', () => {
  it('guests pay: R212.24, e-velope charges R12.24 and pays Paystack', async () => {
    const s = await sellingEvent();
    const o = await buyOne(s);
    expect(initOf(o.reference)).toMatchObject({ amount: 21_224, subaccount: s.subaccountCode, transaction_charge: 1_224, bearer: 'account' });
    expect(await orderOf(o.id)).toMatchObject({ feePayer: 'GUESTS', subtotalCents: 20_000, bookingFeeCents: 1_224, commissionCents: 400, processingFeeCents: 824, organiserNetCents: 20_000, totalCents: 21_224 });
  }, 60_000);

  it("organiser pays: R200.00, e-velope charges only its R4.00 commission, and the organiser's subaccount pays Paystack", async () => {
    const s = await organiserPays();
    const o = await buyOne(s);
    expect(initOf(o.reference)).toMatchObject({ amount: 20_000, subaccount: s.subaccountCode, transaction_charge: 400, bearer: 'subaccount' });
    expect(await orderOf(o.id)).toMatchObject({ feePayer: 'ORGANISER', subtotalCents: 20_000, bookingFeeCents: 0, commissionCents: 400, processingFeeCents: 782, organiserNetCents: 18_818, totalCents: 20_000, transactionChargeCents: 0 });
  }, 60_000);

  it('the database refuses an order that says the organiser pays but charges the guest more', async () => {
    const s = await organiserPays();
    const o = await buyOne(s);
    await expect(prisma.ticketOrder.update({ where: { id: o.id }, data: { totalCents: 21_000, transactionChargeCents: 1_000, bookingFeeCents: 1_000 } })).rejects.toThrow(/TicketOrder_feePayer_total_check/);
    await expect(prisma.ticketOrder.update({ where: { id: o.id }, data: { bookingFeeCents: 5 } })).rejects.toThrow(/TicketOrder_bookingFeeCents_check/);
  }, 60_000);
});

describe('a change while orders are in checkout', () => {
  it('an order started before keeps its option: the same checkout again, its payment and its record; the next order takes the new one', async () => {
    const s = await sellingEvent();
    const email = buyerEmail();
    const buyer = { name: 'Thandi Nkosi', email };
    const before = await buyOne(s, { buyer });
    expect((await setPayer(s.org.admin, s.ev.eventId, 'ORGANISER')).status).toBe(200);

    const again = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer });
    expect(again.body.data).toMatchObject({ orderId: before.id, reused: true, amounts: { totalCents: 21_224, feesCents: 1_224 } });
    await pay(before.reference);
    expect(await orderOf(before.id)).toMatchObject({ status: 'PAID', feePayer: 'GUESTS', totalCents: 21_224, bookingFeeCents: 1_224, organiserNetCents: 20_000 });

    const after = await buyOne(s);
    expect(after.view.amounts.totalCents).toBe(20_000);
    await pay(after.reference);
    expect(await orderOf(after.id)).toMatchObject({ status: 'PAID', feePayer: 'ORGANISER', totalCents: 20_000 });
    // And back again: what the guest paid never changes.
    await setPayer(s.org.admin, s.ev.eventId, 'GUESTS');
    expect((await orderStatus(after.token)).body.data.amounts).toMatchObject({ totalCents: 20_000, feesCents: 0 });
  }, 60_000);

  it.each(['GUESTS', 'ORGANISER'] as const)("a retry after the change is sent to Paystack as the order's own option (%s)", async (own) => {
    const s = own === 'GUESTS' ? await sellingEvent() : await organiserPays();
    const o = await buyOne(s);
    await sendWebhook('charge.failed', fakePaystack.fail(o.reference));
    await setPayer(s.org.admin, s.ev.eventId, own === 'GUESTS' ? 'ORGANISER' : 'GUESTS');
    const res = await request(app).post('/api/ticket-orders/retry').send({ token: o.token });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const reference = await latestReference(o.id);
    expect(reference).not.toBe(o.reference);
    expect(initOf(reference)).toMatchObject(own === 'GUESTS' ? { amount: 21_224, transaction_charge: 1_224, bearer: 'account' } : { amount: 20_000, transaction_charge: 400, bearer: 'subaccount' });
    await pay(reference);
    expect((await orderOf(o.id)).status).toBe('PAID');
  }, 60_000);
});

describe('confirming a payment when the organiser pays', () => {
  const ledgerOf = (orderId: string, type: 'TICKET_PAYMENT_SUCCEEDED' | 'COMMISSION_TAKEN') => prisma.paymentLedgerEntry.findFirstOrThrow({ where: { relatedId: orderId, type } });
  // Paystack's payment data, with the reported split changed.
  const payWith = async (reference: string, change: (split: { subaccount: number; params: Record<string, unknown> }) => void) => {
    const data = fakePaystack.pay(reference);
    change(data['fees_split'] as { subaccount: number; params: Record<string, unknown> });
    await sendWebhook('charge.success', data);
  };

  it("the ledger has e-velope's whole commission and the organiser's net with Paystack's real fee", async () => {
    const s = await organiserPays();
    const o = await buyOne(s);
    await pay(o.reference, { fees: 829 }); // an international card
    expect(await orderOf(o.id)).toMatchObject({ status: 'PAID', actualFeeCents: 829, processingFeeCents: 782 });
    expect((await ledgerOf(o.id, 'TICKET_PAYMENT_SUCCEEDED')).payload).toMatchObject({ feePayer: 'ORGANISER', bookingFeeCents: 0, organiserNetCents: 18_771, netCents: 0, actualFeeCents: 829 });
    expect((await ledgerOf(o.id, 'COMMISSION_TAKEN')).amountCents).toBe(400);
  }, 60_000);

  it("Paystack's fee above e-velope's R4.00 charge is no loss of ours: no alert, no mismatch, not in the day's differences", async () => {
    const s = await organiserPays();
    const o = await buyOne(s);
    clearSentEmails();
    await pay(o.reference); // R7.82, above the R4.00 charge
    expect(sentEmails().some((e) => /fee was more than we charged/.test(e.subject))).toBe(false);
    const result = await paymentReconciliationService.reconcileDay(new Date().toISOString().slice(0, 10), { tenantIds: [s.org.tenantId] });
    expect(result.mismatches.filter((m) => m.paystackReference === o.reference)).toEqual([]);
    expect(result).toMatchObject({ ticketFeeDifferenceCount: 0, ticketFeeDifferenceTotalCents: 0 });
    expect(await prisma.paymentMismatch.count({ where: { eventId: s.ev.eventId } })).toBe(0);
  }, 60_000);

  it("the subaccount's share is accepted before or after Paystack's fee (its docs don't say which)", async () => {
    const s = await organiserPays();
    const o = await buyOne(s);
    await payWith(o.reference, (split) => { expect(split.subaccount).toBe(18_818); split.subaccount = 19_600; });
    expect((await orderOf(o.id)).status).toBe('PAID');
  }, 60_000);

  it.each([
    ['a wrong share', (x: { subaccount: number; params: Record<string, unknown> }) => { x.subaccount = 15_000; }],
    ["Paystack's fee taken from e-velope", (x: { subaccount: number; params: Record<string, unknown> }) => { x.params['bearer'] = 'account'; }],
    ['a wrong charge', (x: { subaccount: number; params: Record<string, unknown> }) => { x.params['transaction_charge'] = '1224'; }],
  ])('%s holds the order for review', async (_name, change) => {
    const s = await organiserPays();
    const o = await buyOne(s);
    await payWith(o.reference, change);
    expect(await orderOf(o.id)).toMatchObject({ status: 'UNDER_REVIEW', reviewReason: 'PAYMENT_MISMATCH' });
  }, 60_000);
});

describe('the receipt and the ticket email', () => {
  it.each(['GUESTS', 'ORGANISER'] as const)('%s: the email and PDF have no fee line; the receipt has one only when the guest paid it', async (feePayer) => {
    const s = feePayer === 'GUESTS' ? await sellingEvent() : await organiserPays();
    const { orderId, token } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    const order = await orderOf(orderId);
    const email = sentEmails().find((e) => e.to === order.buyerEmail)!;
    expect(email.subject).toMatch(/^Your tickets for /);
    expect(email.text).not.toMatch(/\bfees?\b|commission/i);
    const pdf = await pdfPagesOf(Buffer.from(email.attachments![0]!.content, 'base64'));
    expect(pdf).toHaveLength(2);
    expect(JSON.stringify(pdf)).not.toMatch(/\bfees?\b|commission/i);
    const { amounts } = (await orderStatus(token)).body.data;
    expect(amounts.subtotalCents).toBe(40_000);
    expect(amounts.subtotalCents + amounts.feesCents).toBe(amounts.totalCents);
    if (feePayer === 'GUESTS') expect(amounts.feesCents).toBeGreaterThan(0);
    else expect(amounts).toMatchObject({ feesCents: 0, totalCents: 40_000 });
  }, 60_000);
});

describe('the payout statement', () => {
  const mixed = async () => {
    const s = await sellingEvent();
    const guest = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    await setPayer(s.org.admin, s.ev.eventId, 'ORGANISER');
    const organiser = await buyOne(s, { buyer: { name: '=Evil, "Formula"', email: buyerEmail() } });
    await pay(organiser.reference, { fees: 829 });
    await buyOne(s); // never paid: in no statement
    return { s, guestId: guest.orderId, organiserId: organiser.id };
  };

  it('per order: sales, fees deducted and who paid them, net; and the totals', async () => {
    const { s, guestId, organiserId } = await mixed();
    const { data } = (await get(s.org.admin, s.ev.eventId, '/statement')).body;
    expect(data.total).toBe(2);
    expect(data.items[0]).toMatchObject({ orderId: guestId, feePayer: 'GUESTS', salesCents: 20_000, bookingFeeCents: 1_224, guestPaidCents: 21_224, feesDeductedCents: 0, netCents: 20_000, tickets: 1 });
    expect(data.items[1]).toMatchObject({ orderId: organiserId, feePayer: 'ORGANISER', salesCents: 20_000, bookingFeeCents: 0, guestPaidCents: 20_000, commissionCents: 400, processingFeeCents: 829, feesDeductedCents: 1_229, netCents: 18_771, estimated: false });
    expect(data.totals).toEqual({ orders: 2, tickets: 2, salesCents: 40_000, bookingFeeCents: 1_224, guestPaidCents: 41_224, feesDeductedCents: 1_229, netCents: 38_771, takenBackOrders: 0,
      paidAfterSellOut: { orders: 0, guestPaidCents: 0, netCents: 0, refundDueOrders: 0, refundDueCents: 0 },
      paidTwice: { orders: 0, guestPaidCents: 0, netCents: 0, refundDueOrders: 0, refundDueCents: 0 }, includes: 'Includes 2 sales.' });
    // A page's totals are still the whole event's.
    const second = (await get(s.org.admin, s.ev.eventId, '/statement?page=2&pageSize=1')).body.data;
    expect(second.items.map((i: { orderId: string }) => i.orderId)).toEqual([organiserId]);
    expect(second.totals.netCents).toBe(38_771);
    // The organiser's orders list has the same figures.
    const orders = (await get(s.org.admin, s.ev.eventId, '/orders')).body.data.items as { id: string; amounts: Record<string, unknown> }[];
    expect(orders.find((o) => o.id === organiserId)!.amounts).toMatchObject({ feePayer: 'ORGANISER', subtotalCents: 20_000, feesCents: 0, totalCents: 20_000, feesDeductedCents: 1_229, organiserNetCents: 18_771 });
    expect(orders.find((o) => o.id === guestId)!.amounts).toMatchObject({ feePayer: 'GUESTS', feesCents: 1_224, totalCents: 21_224, feesDeductedCents: 0, organiserNetCents: 20_000 });
  }, 60_000);

  it('the CSV has the columns, and what a buyer typed is never a formula', async () => {
    const { s, organiserId } = await mixed();
    const res = await get(s.org.admin, s.ev.eventId, '/statement/export');
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/-ticket-statement\.csv"/);
    const [header, first, second] = res.text.replace('\uFEFF', '').trim().split('\r\n');
    expect(header).toBe('Paid (SAST),Order,Paystack reference,Buyer,Status,Tickets,Sales (ZAR),Fees paid by,Booking fee paid by guest (ZAR),Guest paid (ZAR),e-velope commission (ZAR),Processing fee (ZAR),Fees deducted from you (ZAR),Net to you (ZAR)');
    expect(first).toMatch(/,Paid,1,200\.00,Guest,12\.24,212\.24,4\.00,8\.24,0\.00,200\.00$/);
    expect(second).toContain(organiserId);
    expect(second).toContain(`"'=Evil, ""Formula"""`);
    expect(second).toMatch(/,Paid,1,200\.00,Organiser,0\.00,200\.00,4\.00,8\.29,12\.29,187\.71$/);
  }, 60_000);

  it('a cancelled ticket changes nothing; an order refunded through Paystack has no net and is in no total', async () => {
    const { s, guestId, organiserId } = await mixed();
    await request(app).post(`${salesUrl(s.ev.eventId)}/orders/${organiserId}/cancel`).set(headersFor(s.org.admin)).send({ reasonCode: 'REFUNDED' });
    expect((await get(s.org.admin, s.ev.eventId, '/statement')).body.data.totals.netCents).toBe(38_771);
    await prisma.ticketOrder.update({ where: { id: guestId }, data: { status: 'REFUNDED' } });
    const { data } = (await get(s.org.admin, s.ev.eventId, '/statement')).body;
    expect(data.items[0]).toMatchObject({ status: 'REFUNDED', netCents: null, guestPaidCents: 21_224 });
    expect(data.totals).toMatchObject({ orders: 1, netCents: 18_771, takenBackOrders: 1 });
  }, 60_000);
});

describe("\"I've refunded the buyer\"", () => {
  it('moves no money, and the record and spreadsheet show what the guest paid', async () => {
    const s = await organiserPays();
    const { orderId } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    const calls = fakePaystack.calls.length;
    const res = await request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/cancel`).set(headersFor(s.org.admin)).send({ reasonCode: 'REFUNDED', refund: { amountCents: 20_000 } });
    expect(res.status).toBe(200);
    expect(fakePaystack.calls.length).toBe(calls);
    expect((await get(s.org.admin, s.ev.eventId, '/refunds')).body.data.items[0]).toMatchObject({ orderId, guestPaidCents: 20_000, feePayer: 'ORGANISER', amountCents: 20_000 });
    const file = await get(s.org.admin, s.ev.eventId, '/refunds/export').buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.body as unknown as ArrayBuffer);
    const sheet = book.getWorksheet('Refunds')!;
    const cell = (name: string) => sheet.getRow(2).getCell((sheet.getRow(1).values as string[]).indexOf(name)).value;
    expect([cell('Guest paid for the order (R)'), cell('Fees paid by'), cell('Amount refunded (R)')]).toEqual([200, 'Organiser', 200]);
  }, 60_000);
});

describe("a price that can't cover the fees", () => {
  // e-velope's fixed fee per order, raised so a R10 ticket can't cover it.
  const raiseFees = () => vi.stubEnv('PLATFORM_TICKET_FIXED_FEE_CENTS', '900');
  const refused = (res: { status: number; body: { code?: string; message?: string; details?: unknown } }, names: string[]) => {
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body).toMatchObject({ code: 'TICKET_SALES_PRICE_BELOW_FEES', details: { ticketTypes: names } });
  };
  const notYetSelling = async () => {
    const org = await createOrg();
    await givePayoutAccount(org.tenantId);
    const ev = await createTicketedEvent(org);
    const cheap = await createType(org.admin, ev.eventId, { name: 'Cheap', priceCents: 1_000 });
    await createType(org.admin, ev.eventId, { name: 'Fair', priceCents: 20_000 });
    return { org, ev, cheapId: cheap.body.data.id as string };
  };

  it('sales are not opened while the organiser pays, naming the type; they are once the guests pay, or the type is hidden', async () => {
    raiseFees();
    const { org, ev, cheapId } = await notYetSelling();
    expect((await setPayer(org.admin, ev.eventId, 'ORGANISER')).body.data).toMatchObject({ feePayer: 'ORGANISER', canEnable: false, requirements: { everyPriceCoversFees: false } });
    refused(await setSales(org.admin, ev.eventId, { enabled: true }), ['Cheap']);
    await updateType(org.admin, ev.eventId, cheapId, { status: 'HIDDEN' });
    expect((await setSales(org.admin, ev.eventId, { enabled: true })).status).toBe(200);

    const guests = await notYetSelling();
    expect((await setSales(guests.org.admin, guests.ev.eventId, { enabled: true })).status).toBe(200);
  }, 60_000);

  it('a selling event: the change, a new type, an edited price and the full update are all refused', async () => {
    raiseFees();
    const { org, ev, cheapId } = await notYetSelling();
    await setSales(org.admin, ev.eventId, { enabled: true });
    refused(await setPayer(org.admin, ev.eventId, 'ORGANISER'), ['Cheap']);
    expect(await payerOf(ev.eventId)).toBe('GUESTS');
    expect(await auditOf(org.tenantId)).toHaveLength(0);

    expect((await updateType(org.admin, ev.eventId, cheapId, { priceCents: 5_000 })).status).toBe(200);
    expect((await setPayer(org.admin, ev.eventId, 'ORGANISER')).status).toBe(200);
    refused(await updateType(org.admin, ev.eventId, cheapId, { priceCents: 1_000 }), ['Cheap']);
    refused(await createType(org.admin, ev.eventId, { name: 'Tiny', priceCents: 1_000 }), ['Tiny']);
    expect((await createType(org.admin, ev.eventId, { name: 'Tiny', priceCents: 1_000, status: 'HIDDEN' })).status).toBe(201);
    const saved = (await request(app).get(ticketsUrl(ev.eventId)).set(headersFor(org.admin))).body.data as { id: string }[];
    const tickets = saved.map((t) => (t.id === cheapId ? { id: t.id, priceCents: 1_000 } : { id: t.id }));
    refused(await request(app).put(`/api/events/${ev.eventId}/full`).set(headersFor(org.admin)).send({ tickets }), ['Cheap']);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: cheapId } })).priceCents).toBe(5_000);
  }, 60_000);

  it("a price being lowered at that moment is seen: the change waits for the event's lock, then is refused", async () => {
    raiseFees();
    const { org, ev, cheapId } = await notYetSelling();
    await setSales(org.admin, ev.eventId, { enabled: true });
    await updateType(org.admin, ev.eventId, cheapId, { priceCents: 5_000 });
    let change!: Promise<Awaited<ReturnType<typeof setPayer>>>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${ev.eventId} FOR UPDATE`;
      change = Promise.resolve(setPayer(org.admin, ev.eventId, 'ORGANISER'));
      await new Promise((r) => setTimeout(r, 700));
      await tx.ticket.update({ where: { id: cheapId }, data: { priceCents: 1_000 } });
    }, { timeout: 15_000 });
    refused(await change, ['Cheap']);
    expect(await payerOf(ev.eventId)).toBe('GUESTS');
  }, 60_000);

  it('fees raised since: resuming is refused, and checkout takes nothing (in the buyer\'s words)', async () => {
    const { org, ev, cheapId } = await notYetSelling();
    await setSales(org.admin, ev.eventId, { enabled: true });
    expect((await setPayer(org.admin, ev.eventId, 'ORGANISER')).status).toBe(200);
    raiseFees();
    const res = await checkout({ ev }, [{ ticketTypeId: cheapId, quantity: 1 }]);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TICKET_ORDER_PAYMENTS_UNAVAILABLE');
    expect(await prisma.ticketOrder.count({ where: { eventId: ev.eventId } })).toBe(0);
    await setSales(org.admin, ev.eventId, { paused: true });
    refused(await setSales(org.admin, ev.eventId, { paused: false }), ['Cheap']);
  }, 60_000);
});

describe('the price preview', () => {
  it('what the guest pays and the organiser nets under each option, at the figures checkout uses', async () => {
    const s = await organiserPays();
    const res = await get(s.org.eventAdmin, s.ev.eventId, '/price-preview?priceCents=20000');
    expect(res.body.data).toEqual({
      priceCents: 20_000, currency: 'ZAR', ticketCommissionBps: 200, feePayer: 'ORGANISER',
      options: {
        GUESTS: { guestPaysCents: 21_224, bookingFeeCents: 1_224, commissionCents: 400, platformFixedFeeCents: 0, processingFeeCents: 824, feesDeductedCents: 0, organiserNetCents: 20_000, coversFees: true },
        ORGANISER: { guestPaysCents: 20_000, bookingFeeCents: 0, commissionCents: 400, platformFixedFeeCents: 0, processingFeeCents: 782, feesDeductedCents: 1_182, organiserNetCents: 18_818, coversFees: true },
      },
    });
    expect((await get(s.org.admin, s.ev.eventId, '/price-preview?priceCents=100')).body.data.options.ORGANISER.coversFees).toBe(false);
    for (const bad of ['', '?priceCents=', '?priceCents=0', '?priceCents=-5', '?priceCents=12.5', '?priceCents=10000001', '?priceCents=1&priceCents=2']) {
      expect((await get(s.org.admin, s.ev.eventId, `/price-preview${bad}`)).status, bad).toBe(422);
    }
  }, 60_000);
});

describe('events that sell nothing', () => {
  it('a free event has no ticket prices whatever the setting, and still takes no orders', async () => {
    const org = await createOrg();
    const ev = await createTicketedEvent(org);
    expect((await setPayer(org.admin, ev.eventId, 'ORGANISER')).status).toBe(200);
    const page = await request(app).get(`/api/public-events/${ev.shareToken}`);
    expect(page.body.data.ticketSales).toBeNull();
    expect((await prisma.event.findUniqueOrThrow({ where: { id: ev.eventId } })).ticketing).toBe('FREE');
    const res = await checkout({ ev }, [{ ticketTypeId: 'none', quantity: 1 }]);
    expect(res.body.code).toBe('TICKET_ORDER_NOT_ON_SALE');
  }, 60_000);
});

describe('the backfill', () => {
  it("the migration's own statement: existing orders become guests-pay with their fee and net, and nothing they were charged changes", async () => {
    const s = await sellingEvent();
    const o = await buyOne(s);
    // As the release before wrote it: only the column default.
    await prisma.ticketOrder.update({ where: { id: o.id }, data: { bookingFeeCents: null, organiserNetCents: null } });
    const before = await orderOf(o.id);
    const statements = readFileSync('prisma/migrations/20261229150000_eg_63_who_pays_fees/migration.sql', 'utf8')
      .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((x) => x.trim());
    const updates = statements.filter((x) => x.startsWith('UPDATE'));
    expect(updates).toHaveLength(1);
    // Scoped to this order: never a migration's SQL over whole tables.
    expect(await prisma.$executeRawUnsafe(`${updates[0]} AND "id" = '${o.id}'`)).toBe(1);
    const { updatedAt: _u, ...after } = await orderOf(o.id);
    const { updatedAt: _v, ...expected } = before;
    expect(after).toEqual({ ...expected, feePayer: 'GUESTS', bookingFeeCents: 1_224, organiserNetCents: 20_000 });
  }, 60_000);
});
