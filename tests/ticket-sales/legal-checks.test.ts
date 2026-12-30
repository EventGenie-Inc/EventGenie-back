import { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock, createActor, type Actor } from '../helpers/team.js';
import { sentEmails, clearSentEmails } from '../helpers/sent-emails.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { buildPassPayload } from '../../src/modules/check-in-pass/check-in-pass-token.util.js';
import { TICKET_CHECKOUTS_PER_IP_PER_15_MIN } from '../../src/shared/middleware/rate-limit.middleware.js';
import { payoutAccountWorker } from '../../src/modules/payment-account/payment-account.worker.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { HOSTING_CONFIRMATION_VERSION, TICKETING_TERMS_VERSION } from '../../src/modules/ticketing-terms/ticketing-terms.config.js';
import {
  ACCOUNT_NUMBER,
  OTHER_ACCOUNT_NUMBER,
  PAYOUT_URL,
  FIXTURE_REFUND_POLICY,
  acceptTicketingTermsDirectly,
  cleanupTicketSalesFixtures,
  createOrg,
  createTicketedEvent,
  createType,
  givePayoutAccount,
  salesUrl,
  setSales,
  withoutTicketingTerms,
  type Org,
} from './helpers.js';
import { buyAndPay, checkout, fakePaystack, latestReference, orderStatus, sellingEvent, prisma, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  WHAT THE LAWYER REQUIRES, AND D10 / D12 (Ticket 9, Round B;
//  docs/changelog/2026-12-06-1529-ticket-9-round-b.md)
//
//  The Ticketing Terms, the hosting confirmation and the refund policy
//  before sales go on; what the buyer is shown (seller, all-in price,
//  policy, fees not refundable) and kept on the order; refund records; the
//  super admin's pause / block / restrict; a ticket holder can't be
//  removed; ticket labels in the export and the admin console.
//
//  The fixtures (helpers.ts) meet the three new requirements by default;
//  each test here takes away what it is about.
// ─────────────────────────────────────────

let superAdmin: Actor;

beforeAll(async () => {
  installFirebaseMock();
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 60_000);

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  await cleanupTicketSalesFixtures();
});

const DECLARATIONS = { bankingDetailsAccurate: true, responsibleForRefundsAndDisputes: true, meetsCpaAndPopiaDuties: true, keepsRefundRecords: true };
const accept = (actor: Actor, body: Record<string, unknown> = { version: TICKETING_TERMS_VERSION, declarations: DECLARATIONS }) =>
  request(app).post('/api/ticketing-terms/accept').set(headersFor(actor)).set('X-Forwarded-For', '203.0.113.9').send(body);
const salesView = (actor: Actor, eventId: string) => request(app).get(salesUrl(eventId)).set(headersFor(actor));
const setPolicy = (actor: Actor, eventId: string, text: unknown) => request(app).put(`${salesUrl(eventId)}/refund-policy`).set(headersFor(actor)).send({ text });
const confirmHosting = (actor: Actor, eventId: string, body: Record<string, unknown> = { confirmed: true, version: HOSTING_CONFIRMATION_VERSION }) =>
  request(app).post(`${salesUrl(eventId)}/hosting-confirmation`).set(headersFor(actor)).set('X-Forwarded-For', '203.0.113.7').send(body);
const control = (tenantId: string, name: string, body: Record<string, unknown>) =>
  request(app).put(`/api/admin/tenants/${tenantId}/ticketing-controls/${name}`).set(headersFor(superAdmin)).send(body);
const auditOf = (tenantId: string, action: string) =>
  prisma.adminAuditEntry.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
const emailsTo = (to: string) => sentEmails().filter((e) => e.to === to);
const ticketingOf = async (eventId: string) => (await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).ticketing;

// An event ready to switch on: a payout account and a type on sale.
const ready = async (org?: Org) => {
  const o = org ?? (await createOrg());
  await givePayoutAccount(o.tenantId);
  const ev = await createTicketedEvent(o);
  expect((await createType(o.admin, ev.eventId)).status).toBe(201);
  return { org: o, ev };
};

const tenantName = async (tenantId: string) => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).name;

describe('switching sales on needs the terms, a refund policy and the hosting confirmation', () => {
  it('refused for each one missing, in turn; allowed once all are met', async () => {
    const { org, ev } = await ready();
    await withoutTicketingTerms(org.tenantId);
    await prisma.event.update({ where: { id: ev.eventId }, data: { ticketRefundPolicy: null } });
    await prisma.eventHostingConfirmation.deleteMany({ where: { eventId: ev.eventId } });

    const view = (await salesView(org.admin, ev.eventId)).body.data;
    expect(view.canEnable).toBe(false);
    expect(view.requirements).toMatchObject({ hasAcceptedTicketingTerms: false, hasRefundPolicy: false, hasHostingConfirmation: false });

    const noTerms = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(noTerms.status).toBe(422);
    expect(noTerms.body.code).toBe('TICKET_SALES_TERMS_REQUIRED');
    expect((await accept(org.admin)).status).toBe(200);

    const noPolicy = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(noPolicy.status).toBe(422);
    expect(noPolicy.body.code).toBe('TICKET_SALES_REFUND_POLICY_REQUIRED');
    expect((await setPolicy(org.admin, ev.eventId, FIXTURE_REFUND_POLICY)).status).toBe(200);

    const noHosting = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(noHosting.status).toBe(422);
    expect(noHosting.body.code).toBe('TICKET_SALES_HOSTING_CONFIRMATION_REQUIRED');
    expect(await ticketingOf(ev.eventId)).toBe('FREE');

    // The event admin confirms (anyone who may switch sales on): who and when.
    const before = Date.now();
    const confirmed = await confirmHosting(org.eventAdmin, ev.eventId);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.requirements).toMatchObject({ hasAcceptedTicketingTerms: true, hasRefundPolicy: true, hasHostingConfirmation: true });
    expect(confirmed.body.data.canEnable).toBe(true);
    const row = await prisma.eventHostingConfirmation.findFirstOrThrow({ where: { eventId: ev.eventId } });
    expect(row).toMatchObject({ userId: org.eventAdmin.id, userEmail: org.eventAdmin.email, role: 'EVENT_ADMIN', version: HOSTING_CONFIRMATION_VERSION, ipAddress: '203.0.113.7' });
    expect(row.confirmedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect((await auditOf(org.tenantId, 'EVENT_HOSTING_CONFIRMED')).length).toBe(1);

    const on = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(on.status).toBe(200);
    expect(await ticketingOf(ev.eventId)).toBe('PAID');
  }, 60000);

  it('the hosting confirmation needs the box ticked and the wording on screen', async () => {
    const { org, ev } = await ready();
    expect((await confirmHosting(org.admin, ev.eventId, { confirmed: false, version: HOSTING_CONFIRMATION_VERSION })).body.code).toBe('TICKET_SALES_HOSTING_CONFIRMATION_REQUIRED');
    const stale = await confirmHosting(org.admin, ev.eventId, { confirmed: true, version: 'an-old-version' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('TICKET_SALES_HOSTING_CONFIRMATION_VERSION_MISMATCH');
  }, 60000);

  it('a refund policy is 30 to 2,000 characters', async () => {
    const { org, ev } = await ready();
    for (const text of ['x'.repeat(29), 'x'.repeat(2001), '', 42, '   ' + 'y'.repeat(20) + '   ']) {
      const res = await setPolicy(org.admin, ev.eventId, text);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('TICKET_SALES_REFUND_POLICY_INVALID');
    }
    expect((await setPolicy(org.admin, ev.eventId, 'x'.repeat(30))).status).toBe(200);
    expect((await setPolicy(org.admin, ev.eventId, 'x'.repeat(2000))).status).toBe(200);
    // The database holds the same line.
    await expect(prisma.event.update({ where: { id: ev.eventId }, data: { ticketRefundPolicy: 'too short' } })).rejects.toThrow();
  }, 60000);

  it('a new terms version blocks switching on another event, never sales already running', async () => {
    const s = await sellingEvent();
    // A new version: the organisation's acceptance is of an older one now.
    await withoutTicketingTerms(s.org.tenantId);
    await acceptTicketingTermsDirectly(s.org.tenantId, s.org.admin, '2000-01-01-old');

    // Running sales: still sell, pause and resume.
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }])).status).toBe(201);
    expect((await setSales(s.org.admin, s.ev.eventId, { paused: true })).status).toBe(200);
    expect((await setSales(s.org.admin, s.ev.eventId, { paused: false })).status).toBe(200);

    // A new paid event: refused until the new version is accepted.
    const { ev: second } = await ready(s.org);
    const refused = await setSales(s.org.admin, second.eventId, { enabled: true });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('TICKET_SALES_TERMS_REQUIRED');
    expect((await accept(s.org.admin)).status).toBe(200);
    expect((await setSales(s.org.admin, second.eventId, { enabled: true })).status).toBe(200);
  }, 90000);
});

describe('accepting the Ticketing Terms', () => {
  it('only a Tenant Admin can accept; the record has who, role, version, time, IP and the four declarations', async () => {
    const org = await createOrg('ELEVATE', { acceptTerms: false });

    const status = await request(app).get('/api/ticketing-terms').set(headersFor(org.eventAdmin));
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({ currentVersion: TICKETING_TERMS_VERSION, accepted: false, acceptance: null, canAccept: false });
    expect(status.body.data.declarations.map((d: { key: string }) => d.key)).toEqual(Object.keys(DECLARATIONS));
    expect(status.body.data.text).toEqual(expect.any(String));

    const byEventAdmin = await accept(org.eventAdmin);
    expect(byEventAdmin.status).toBe(403);
    expect(byEventAdmin.body.code).toBe('TICKETING_TERMS_ROLE');
    expect((await accept(superAdmin)).status).toBe(400); // no organisation of its own
    expect(await prisma.ticketingTermsAcceptance.count({ where: { tenantId: org.tenantId } })).toBe(0);

    // Every declaration must be ticked; only the current version.
    const missing = await accept(org.admin, { version: TICKETING_TERMS_VERSION, declarations: { ...DECLARATIONS, keepsRefundRecords: false } });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('TICKETING_TERMS_DECLARATION_REQUIRED');
    expect(missing.body.details).toEqual({ missing: ['keepsRefundRecords'] });
    const stale = await accept(org.admin, { version: 'an-old-version', declarations: DECLARATIONS });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('TICKETING_TERMS_VERSION_MISMATCH');

    const before = Date.now();
    const ok = await accept(org.admin);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ accepted: true, canAccept: true, acceptance: { version: TICKETING_TERMS_VERSION, userEmail: org.admin.email, role: 'TENANT_ADMIN' } });
    const rows = await prisma.ticketingTermsAcceptance.findMany({ where: { tenantId: org.tenantId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      version: TICKETING_TERMS_VERSION,
      userId: org.admin.id,
      userEmail: org.admin.email,
      role: 'TENANT_ADMIN',
      ipAddress: '203.0.113.9',
      ...DECLARATIONS,
    });
    expect(rows[0]!.acceptedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    const audit = await auditOf(org.tenantId, 'TICKETING_TERMS_ACCEPTED');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorUserId).toBe(org.admin.id);

    // Accepting again keeps the first, and the record can't be rewritten.
    const otherAdmin = await createActor('TENANT_ADMIN', org.tenantId);
    expect((await accept(otherAdmin)).status).toBe(200);
    expect((await prisma.ticketingTermsAcceptance.findMany({ where: { tenantId: org.tenantId } })).map((r) => r.userId)).toEqual([org.admin.id]);
    await expect(prisma.ticketingTermsAcceptance.update({ where: { id: rows[0]!.id }, data: { ipAddress: '1.1.1.1' } })).rejects.toThrow();
  }, 60000);
});

describe('what the buyer sees', () => {
  it('the public page and checkout show the same all-in total as the charge, the seller, the policy and feesRefundable false', async () => {
    const s = await sellingEvent();
    const seller = await tenantName(s.org.tenantId);
    const page = await request(app).get(`/api/public-events/${s.ev.shareToken}`);
    expect(page.status).toBe(200);
    const sales = page.body.data.ticketSales;
    expect(sales).toMatchObject({ sellerName: seller, refundPolicy: FIXTURE_REFUND_POLICY, feesRefundable: false });
    const general = sales.ticketTypes.find((t: { id: string }) => t.id === s.general);

    // One ticket: the page's all-in price is the order's total and the amount Paystack is asked for.
    const one = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect(one.status).toBe(201);
    expect(one.body.data).toMatchObject({ seller: { name: seller }, refundPolicy: FIXTURE_REFUND_POLICY, feesRefundable: false });
    expect(one.body.data.amounts.totalCents).toBe(general.allInPriceCents);
    expect(one.body.data.items[0].allInUnitPriceCents).toBe(general.allInPriceCents);
    const charged = fakePaystack.transactions.get(await latestReference(one.body.data.orderId))!;
    expect(charged.amount).toBe(general.allInPriceCents);

    // A cart: the quote is the checkout's total, to the cent, and the charge.
    const cart = [{ ticketTypeId: s.general, quantity: 3 }, { ticketTypeId: s.saturday, quantity: 2 }];
    const quote = await request(app).post('/api/ticket-orders/quote').send({ shareToken: s.ev.shareToken, items: cart });
    expect(quote.status).toBe(200);
    expect(quote.body.data).toMatchObject({ seller: { name: seller }, refundPolicy: FIXTURE_REFUND_POLICY, feesRefundable: false });
    const bought = await checkout(s, cart);
    expect(bought.status).toBe(201);
    expect(bought.body.data.amounts.totalCents).toBe(quote.body.data.amounts.totalCents);
    expect(fakePaystack.transactions.get(await latestReference(bought.body.data.orderId))!.amount).toBe(quote.body.data.amounts.totalCents);
    // Nothing was held by the quote.
    expect(await prisma.ticketOrder.count({ where: { eventId: s.ev.eventId } })).toBe(2);
  }, 90000);

  it('the order keeps the policy it was sold under when the event changes it (audited)', async () => {
    const s = await sellingEvent();
    const { orderId, token, tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    const newer = 'From today, no refunds at all, unless the event is cancelled or moved.';
    expect((await setPolicy(s.org.admin, s.ev.eventId, newer)).status).toBe(200);

    expect((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).refundPolicyText).toBe(FIXTURE_REFUND_POLICY);
    expect((await orderStatus(token)).body.data.refundPolicy).toBe(FIXTURE_REFUND_POLICY);
    const { policyRef } = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
    const page = await request(app).get('/api/ticket-orders/refund-policy').query({ ref: policyRef!.toLowerCase() });
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ refundPolicy: FIXTURE_REFUND_POLICY, seller: { name: await tenantName(s.org.tenantId) }, feesRefundable: false });
    expect((await request(app).get('/api/ticket-orders/refund-policy').query({ ref: 'RP-NOPE-NOPE-NOPE' })).body.code).toBe('TICKET_ORDER_POLICY_NOT_FOUND');
    // Never by a ticket number (a door person can look one up by hand).
    expect((await request(app).get('/api/ticket-orders/refund-policy').query({ ticket: tickets[0]!.number })).status).toBe(404);
    expect((await request(app).get('/api/ticket-orders/refund-policy').query({ ref: tickets[0]!.number })).status).toBe(404);

    // A new order gets the new text; the change is audited with both texts.
    const later = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: later.orderId } })).refundPolicyText).toBe(newer);
    const audit = await auditOf(s.org.tenantId, 'TICKET_REFUND_POLICY_CHANGED');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.details).toMatchObject({ eventId: s.ev.eventId, from: FIXTURE_REFUND_POLICY, to: newer, salesOn: true });
  }, 90000);

  it('the confirmation email and every ticket say who sells it and link to the policy', async () => {
    const s = await sellingEvent();
    // Fixed and short: the ticket wraps its footer by the words' width, and
    // the fixture's random name was sometimes wide enough to break the line
    // this reads (EG-80, Round 3).
    const seller = 'Riverside Events';
    await prisma.tenant.update({ where: { id: s.org.tenantId }, data: { name: seller } });
    const email = `seller-${randomUUID()}@test.invalid`;
    const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 2 }], { buyer: { name: 'Lerato Mokoena', email } });
    const { pay } = await import('./orders-helpers.js');
    await pay(await latestReference(res.body.data.orderId));
    const tickets = await prisma.issuedTicket.findMany({ where: { orderId: res.body.data.orderId }, orderBy: { indexInOrder: 'asc' } });
    const { policyRef } = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: res.body.data.orderId } });
    expect(policyRef).toMatch(/^RP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const sent = emailsTo(email)[0]! as unknown as { html: string; text: string; attachments: { content: string }[] };
    const line = `Sold by ${seller}. e-velope provides the ticketing.`;
    expect(sent.text).toContain(line);
    expect(sent.html).toContain(`/tickets/refund-policy?ref=${policyRef}`);
    expect(sent.text).toContain(`Refund policy:\n`);
    expect(sent.text).toContain(`/tickets/refund-policy?ref=${policyRef}`);
    expect(sent.html + sent.text).not.toContain('refund-policy?ticket=');

    const pages = await pdfPagesOf(Buffer.from(sent.attachments[0]!.content, 'base64'));
    expect(pages).toHaveLength(2);
    pages.forEach((p) => {
      const text = p.text.join('\n');
      // In the footer: the ticket notice, a sentence a line, and the link.
      expect(text).toContain(`Sold by ${seller}. e-velope provides the ticketing.\nQuestions about this event or refunds: contact ${seller}.\nRefund policy: `);
      expect(text).toContain(`/tickets/refund-policy?ref=${policyRef}`);
    });
  }, 90000);

  it('the policy link carries nothing that admits anyone: the door refuses it, and the page shows no ticket or order', async () => {
    const s = await sellingEvent();
    const { orderId, token, tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    const { policyRef } = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
    const ref = policyRef!;
    const link = `https://e-velope.test/tickets/refund-policy?ref=${ref}`;
    const day = s.ev.dayIds[0]!;
    const scanAt = (payload: unknown) =>
      request(app).post(`/api/events/${s.ev.eventId}/check-in/scan`).set(headersFor(s.org.admin)).send({ eventDayId: day, payload });

    // Scanned at the door, as the reference, the link, or dressed as a pass: refused.
    for (const payload of [ref, link, `EV1.${ref}.x`, `TK1.${ref}.${ref}`]) {
      const res = await scanAt(payload);
      expect(res.body.data).toMatchObject({ result: 'RED', reason: 'INVALID', person: null });
    }
    // Not the order token (that opens the order and its QR codes), not any ticket's number or id.
    expect(ref).not.toContain(orderId);
    expect(token).not.toContain(ref);
    for (const t of tickets) {
      expect(ref).not.toBe(t.number);
      expect(ref).not.toContain(t.id);
    }
    // The door list doesn't carry it, so it can't be looked up by hand either.
    const roster = await request(app).get(`/api/events/${s.ev.eventId}/check-in/days/${day}`).set(headersFor(s.org.admin));
    expect(roster.status).toBe(200);
    expect(JSON.stringify(roster.body)).not.toContain(ref);
    // The order page doesn't open with it.
    expect((await orderStatus(ref)).status).toBe(404);
    // The policy page answers with the policy only: no ticket, order or token.
    const page = await request(app).get('/api/ticket-orders/refund-policy').query({ ref });
    expect(Object.keys(page.body.data).sort()).toEqual(['eventName', 'feesRefundable', 'refundPolicy', 'seller']);
    const body = JSON.stringify(page.body);
    for (const t of tickets) {
      expect(body).not.toContain(t.number);
      expect(body).not.toContain(t.id);
    }
    expect(body).not.toContain(orderId);
    // Still scannable by its real pass, untouched.
    expect((await scanAt(buildPassPayload({ id: tickets[0]!.id, kind: 'TICKET' }))).body.data.result).toBe('GREEN');
  }, 90000);

  it('POST /quote is rate limited per IP with checkout, on the same counter', async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
    const quote = () => request(app).post('/api/ticket-orders/quote').set('X-Forwarded-For', ip).send({});
    for (let i = 0; i < TICKET_CHECKOUTS_PER_IP_PER_15_MIN; i++) expect((await quote()).status).not.toBe(429);
    const over = await quote();
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('TICKET_ORDER_RATE_LIMITED');
    // The same counter as checkout: that network's checkout is refused too.
    const checkoutNow = await request(app).post('/api/ticket-orders/checkout').set('X-Forwarded-For', ip).send({});
    expect(checkoutNow.status).toBe(429);
    // Another network is unaffected.
    expect((await request(app).post('/api/ticket-orders/quote').set('X-Forwarded-For', '192.0.2.77').send({})).status).not.toBe(429);
  }, 120000);
});

describe('refund records', () => {
  it('REFUNDED with an amount, date and method is saved on one record and exported', async () => {
    const s = await sellingEvent();
    const { orderId, tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 3 }]);
    const cancelUrl = `${salesUrl(s.ev.eventId)}/orders/${orderId}/cancel`;
    const h = headersFor(s.org.admin);

    // Details only with REFUNDED; checked.
    expect((await request(app).post(cancelUrl).set(h).send({ reason: 'x', refund: { amountCents: 100 } })).status).toBe(400);
    expect((await request(app).post(cancelUrl).set(h).send({ reasonCode: 'REFUNDED', refund: { amountCents: -1 } })).body.code).toBe('TICKET_CANCEL_REFUND_INVALID');
    expect((await request(app).post(cancelUrl).set(h).send({ reasonCode: 'REFUNDED', refund: { refundedOn: '2026-02-30' } })).body.code).toBe('TICKET_CANCEL_REFUND_INVALID');

    const res = await request(app).post(cancelUrl).set(h).send({
      reasonCode: 'REFUNDED',
      ticketIds: [tickets[0]!.id, tickets[1]!.id],
      refund: { amountCents: 40_000, refundedOn: '2026-12-05', methodNote: 'EFT to the buyer' },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.reasonCode).toBe('REFUNDED');
    const records = await prisma.ticketRefundRecord.findMany({ where: { orderId }, include: { tickets: true } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ amountCents: 40_000, methodNote: 'EFT to the buyer', reason: 'Refunded by the organiser', recordedByUserId: s.org.admin.id });
    expect(records[0]!.refundedOn!.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(records[0]!.tickets.map((t) => t.id).sort()).toEqual([tickets[0]!.id, tickets[1]!.id].sort());
    expect(records[0]!.tickets.every((t) => t.status === 'CANCELLED' && t.cancelReasonCode === 'REFUNDED')).toBe(true);
    // The buyer is told a refund was recorded.
    expect(sentEmails().some((e) => /recorded a refund of R400\.00/.test(e.text))).toBe(true);

    // An ordinary cancel is OTHER, with no record.
    expect((await request(app).post(cancelUrl).set(h).send({ reason: 'Wrong day' })).status).toBe(200);
    expect((await prisma.issuedTicket.findUniqueOrThrow({ where: { id: tickets[2]!.id } })).cancelReasonCode).toBe('OTHER');

    const list = await request(app).get(`${salesUrl(s.ev.eventId)}/refunds`).set(h);
    expect(list.status).toBe(200);
    expect(list.body.data.totals).toEqual({ records: 1, tickets: 2, amountCents: 40_000 });
    expect(list.body.data.items[0]).toMatchObject({
      orderId,
      amountCents: 40_000,
      refundedOn: '2026-12-05',
      methodNote: 'EFT to the buyer',
      tickets: [{ name: 'Thandi Nkosi · Ticket 1 of 3' }, { name: 'Thandi Nkosi · Ticket 2 of 3' }],
    });

    const file = await request(app).get(`${salesUrl(s.ev.eventId)}/refunds/export`).set(h).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(file.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.body as unknown as ArrayBuffer);
    const sheet = book.getWorksheet('Refunds')!;
    expect(sheet.rowCount).toBe(2);
    const row = sheet.getRow(2).values as unknown[];
    expect(row).toEqual(expect.arrayContaining([400, '2026-12-05', 'EFT to the buyer', 2]));
    expect(String(row.find((v) => typeof v === 'string' && v.includes('Ticket 1 of 3')))).toContain('Thandi Nkosi · Ticket 1 of 3');
  }, 90000);
});

describe('the super admin controls', () => {
  it('pause: checkout refused with its own code, the page shows paused, resuming refused; tickets and check-in keep working; audited, emailed, undone', async () => {
    const s = await sellingEvent();
    const { tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    clearSentEmails();

    expect((await control(s.org.tenantId, 'pause-sales', { active: true })).body.code).toBe('TICKETING_CONTROL_REASON_REQUIRED');
    // Hidden from anyone but the super admin.
    expect((await request(app).put(`/api/admin/tenants/${s.org.tenantId}/ticketing-controls/pause-sales`).set(headersFor(s.org.admin)).send({ active: true, reason: 'x' })).status).toBe(404);

    const on = await control(s.org.tenantId, 'pause-sales', { active: true, reason: 'Chargebacks under review' });
    expect(on.status).toBe(200);
    expect(on.body.data.effective).toEqual({ salesPaused: true, newPaidSalesBlocked: false, payoutChangesRefused: false });
    expect((await control(s.org.tenantId, 'pause-sales', { active: true, reason: 'again' })).body.code).toBe('TICKETING_CONTROL_UNCHANGED');

    const refused = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('TICKET_ORDER_SALES_SUSPENDED');
    expect((await request(app).get(`/api/public-events/${s.ev.shareToken}`)).body.data.ticketSales.paused).toBe(true);
    await setSales(s.org.admin, s.ev.eventId, { paused: true });
    const resume = await setSales(s.org.admin, s.ev.eventId, { paused: false });
    expect(resume.status).toBe(409);
    expect(resume.body.code).toBe('TICKET_SALES_SUSPENDED');
    await prisma.event.update({ where: { id: s.ev.eventId }, data: { salesPaused: false } });

    // The ticket sold still scans.
    const scan = await request(app)
      .post(`/api/events/${s.ev.eventId}/check-in/scan`)
      .set(headersFor(s.org.admin))
      .send({ eventDayId: s.ev.dayIds[0], payload: buildPassPayload({ id: tickets[0]!.id, kind: 'TICKET' }) });
    expect(scan.body.data.result).toBe('GREEN');

    const audit = await auditOf(s.org.tenantId, 'TICKETING_CONTROL_CHANGED');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: superAdmin.id, details: { control: 'PAUSE_SALES', active: true, reason: 'Chargebacks under review' } });
    const mail = emailsTo(s.org.admin.email);
    expect(mail.map((e) => e.subject)).toEqual(['Ticket sales paused by e-velope']);
    expect(mail[0]!.text).toContain('Chargebacks under review');

    // The tenant view shows it.
    const tenantView = await request(app).get(`/api/tenants/${s.org.tenantId}`).set(headersFor(superAdmin));
    expect(tenantView.body.data.ticketingControls.pauseSales).toMatchObject({ active: true, reason: 'Chargebacks under review', byUserId: superAdmin.id });

    // Undone: selling again, audited and emailed.
    expect((await control(s.org.tenantId, 'pause-sales', { active: false })).body.code).toBe('TICKETING_CONTROL_REASON_REQUIRED');
    const off = await control(s.org.tenantId, 'pause-sales', { active: false, reason: 'Reviewed' });
    expect(off.status).toBe(200);
    expect(off.body.data.effective.salesPaused).toBe(false);
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }])).status).toBe(201);
    expect((await auditOf(s.org.tenantId, 'TICKETING_CONTROL_CHANGED')).map((e) => (e.details as { active: boolean }).active)).toEqual([true, false]);
    expect(emailsTo(s.org.admin.email).map((e) => e.subject)).toContain('Ticket sales no longer paused');
  }, 90000);

  it('block: no switching on; events already selling keep selling; undone', async () => {
    const s = await sellingEvent();
    const { ev: second } = await ready(s.org);
    expect((await control(s.org.tenantId, 'block-paid-events', { active: true, reason: 'Unverified events' })).status).toBe(200);

    const refused = await setSales(s.org.admin, second.eventId, { enabled: true });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('TICKET_SALES_BLOCKED');
    expect((await salesView(s.org.admin, second.eventId)).body.data).toMatchObject({ canEnable: false, platformControls: { salesPaused: false, newPaidSalesBlocked: true } });
    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }])).status).toBe(201);
    expect(emailsTo(s.org.admin.email).map((e) => e.subject)).toContain('New paid events blocked by e-velope');
    expect((await auditOf(s.org.tenantId, 'TICKETING_CONTROL_CHANGED'))[0]!.details).toMatchObject({ control: 'BLOCK_PAID_EVENTS', active: true });

    expect((await control(s.org.tenantId, 'block-paid-events', { active: false, reason: 'Verified' })).status).toBe(200);
    expect((await setSales(s.org.admin, second.eventId, { enabled: true })).status).toBe(200);
  }, 90000);

  it('restrict: pause + block + payout changes refused (a waiting change held); guests, their page and check-in keep working; undone cleanly', async () => {
    const org = await createOrg();
    // A real payout account, set up through the app, then a change waiting its 24 hours.
    const account = (n: string, holder: string) => ({ settlementBank: '000', accountNumber: n, accountHolderName: holder });
    expect((await request(app).post(PAYOUT_URL).set(headersFor(org.admin)).send(account(ACCOUNT_NUMBER, 'Acme Events'))).status).toBe(201);
    const ev = await createTicketedEvent(org);
    const general = (await createType(org.admin, ev.eventId, { name: 'General', priceCents: 20_000, quantity: 100 })).body.data.id as string;
    expect((await setSales(org.admin, ev.eventId, { enabled: true })).status).toBe(200);
    const s: Selling = { org, ev, subaccountCode: '', general, saturday: general };
    const { orderId, tickets } = await buyAndPay(s, [{ ticketTypeId: general, quantity: 1 }]);
    const waiting = await request(app).put(PAYOUT_URL).set(headersFor(org.admin)).send(account(OTHER_ACCOUNT_NUMBER, 'Acme New'));
    expect([200, 202]).toContain(waiting.status);
    const effectiveAt = new Date(waiting.body.data.pendingChange.effectiveAt).getTime();
    const { ev: second } = await ready(org);

    const on = await control(org.tenantId, 'restrict', { active: true, reason: 'Suspected account takeover' });
    expect(on.status).toBe(200);
    expect(on.body.data.effective).toEqual({ salesPaused: true, newPaidSalesBlocked: true, payoutChangesRefused: true });

    expect((await checkout(s, [{ ticketTypeId: general, quantity: 1 }])).body.code).toBe('TICKET_ORDER_SALES_SUSPENDED');
    expect((await setSales(org.admin, second.eventId, { enabled: true })).body.code).toBe('TICKET_SALES_BLOCKED');
    const payout = await request(app).put(PAYOUT_URL).set(headersFor(org.admin)).send(account('55512345678', 'Someone Else'));
    expect(payout.status).toBe(403);
    expect(payout.body.code).toBe('PAYOUT_ACCOUNT_RESTRICTED');
    // The waiting change is held past its time.
    expect(await payoutAccountWorker.runOnce({ now: new Date(effectiveAt + 60_000), tenantIds: [org.tenantId] })).toMatchObject({ applied: 0 });

    // Guests aren't harmed: the buyer's guest page, the ticket's scan, the organiser's guests.
    const guestId = (await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).guestId!;
    const token = (await prisma.invite.findFirstOrThrow({ where: { guestId, isArchived: false } })).token;
    const portal = await request(app).get(`/api/rsvp/validate/${token}`);
    expect(portal.status).toBe(200);
    expect(portal.body.data.tickets.status).toBe('VALID');
    const scan = await request(app)
      .post(`/api/events/${ev.eventId}/check-in/scan`)
      .set(headersFor(org.admin))
      .send({ eventDayId: ev.dayIds[0], payload: buildPassPayload({ id: tickets[0]!.id, kind: 'TICKET' }) });
    expect(scan.body.data.result).toBe('GREEN');
    expect((await request(app).get(`/api/events/${ev.eventId}/guests`).set(headersFor(org.admin))).status).toBe(200);
    expect(emailsTo(org.admin.email).map((e) => e.subject)).toContain('Your organisation has been restricted by e-velope');

    // A separate pause outlives the undo of the restriction.
    expect((await control(org.tenantId, 'pause-sales', { active: true, reason: 'Belt and braces' })).status).toBe(200);
    const off = await control(org.tenantId, 'restrict', { active: false, reason: 'Owner verified' });
    expect(off.body.data.effective).toEqual({ salesPaused: true, newPaidSalesBlocked: false, payoutChangesRefused: false });
    expect((await checkout(s, [{ ticketTypeId: general, quantity: 1 }])).body.code).toBe('TICKET_ORDER_SALES_SUSPENDED');
    expect((await control(org.tenantId, 'pause-sales', { active: false, reason: 'Done' })).status).toBe(200);

    // Clean: selling, switching on, and the held change applies.
    expect((await checkout(s, [{ ticketTypeId: general, quantity: 1 }])).status).toBe(201);
    expect((await setSales(org.admin, second.eventId, { enabled: true })).status).toBe(200);
    expect(await payoutAccountWorker.runOnce({ now: new Date(effectiveAt + 2 * 60_000), tenantIds: [org.tenantId] })).toMatchObject({ applied: 1 });
    expect((await auditOf(org.tenantId, 'TICKETING_CONTROL_CHANGED')).map((e) => [(e.details as { control: string }).control, (e.details as { active: boolean }).active])).toEqual([
      ['RESTRICT', true], ['PAUSE_SALES', true], ['RESTRICT', false], ['PAUSE_SALES', false],
    ]);
  }, 120000);
});

describe('D10: a guest holding valid tickets cannot be removed', () => {
  it('refused while a ticket is valid; allowed once every ticket is voided', async () => {
    const s = await sellingEvent();
    const { orderId } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    const guestId = (await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).guestId!;
    const h = headersFor(s.org.admin);

    const refused = await request(app).delete(`/api/guests/${guestId}`).set(h);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('GUEST_HOLDS_TICKETS');
    expect((await prisma.guest.findUniqueOrThrow({ where: { id: guestId } })).isArchived).toBe(false);

    // One of two cancelled: still refused. Both: removed.
    const tickets = await prisma.issuedTicket.findMany({ where: { orderId }, orderBy: { indexInOrder: 'asc' } });
    const cancelUrl = `${salesUrl(s.ev.eventId)}/orders/${orderId}/cancel`;
    await request(app).post(cancelUrl).set(h).send({ reason: 'Asked to', ticketIds: [tickets[0]!.id] });
    expect((await request(app).delete(`/api/guests/${guestId}`).set(h)).status).toBe(409);
    await request(app).post(cancelUrl).set(h).send({ reason: 'Asked to' });
    expect((await request(app).delete(`/api/guests/${guestId}`).set(h)).status).toBe(200);
    expect((await prisma.guest.findUniqueOrThrow({ where: { id: guestId } })).isArchived).toBe(true);
  }, 90000);
});

describe('D12: ticket labels in the guest export and the admin console', () => {
  it('a buyer-guest shows "<buyer> · Ticket N of M" with its type; a free event export has no Tickets column', async () => {
    const restore = await saveTierConfigs(['ELEVATE']);
    try {
      await writeTierConfig('ELEVATE', { guestExportEnabled: true });
      const s = await sellingEvent();
      const { orderId } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
      const tickets = await prisma.issuedTicket.findMany({ where: { orderId }, orderBy: { indexInOrder: 'asc' } });
      await request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/cancel`).set(headersFor(s.org.admin)).send({ reason: 'x', ticketIds: [tickets[1]!.id] });

      const sheetOf = async (eventId: string) => {
        const res = await request(app).get(`/api/events/${eventId}/guests/export`).set(headersFor(s.org.admin)).buffer(true).parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(res.status).toBe(200);
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(res.body as unknown as ArrayBuffer);
        return book.worksheets[0]!;
      };
      const sheet = await sheetOf(s.ev.eventId);
      const headers = (sheet.getRow(1).values as unknown[]).filter(Boolean);
      expect(headers).toContain('Tickets');
      const col = headers.indexOf('Tickets') + 1;
      expect(sheet.getRow(2).getCell(col).value).toBe('Thandi Nkosi · Ticket 1 of 2 · General; Thandi Nkosi · Ticket 2 of 2 · General (cancelled)');

      // A free event: no Tickets column.
      const free = await createTicketedEvent(s.org);
      await guestRepository.createWithInvite(free.eventId, s.org.admin.id, { firstName: 'Sipho', surname: 'Dlamini', email: `free-${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: [free.dayIds[0]!], plusOnesAllowed: 0 });
      expect((((await sheetOf(free.eventId)).getRow(1).values as unknown[]).filter(Boolean))).not.toContain('Tickets');

      // The admin console's guest list.
      const consoleList = await request(app).get(`/api/admin/events/${s.ev.eventId}/guests`).set(headersFor(superAdmin));
      expect(consoleList.status).toBe(200);
      const buyer = consoleList.body.data.items.find((g: { source: string | null }) => g.source === 'TICKET_PURCHASE');
      expect(buyer.tickets).toEqual([
        { ticketId: tickets[0]!.id, number: tickets[0]!.number, name: 'Thandi Nkosi · Ticket 1 of 2', typeName: 'General', status: 'VALID' },
        { ticketId: tickets[1]!.id, number: tickets[1]!.number, name: 'Thandi Nkosi · Ticket 2 of 2', typeName: 'General', status: 'CANCELLED' },
      ]);
    } finally {
      await restore();
    }
  }, 90000);
});
