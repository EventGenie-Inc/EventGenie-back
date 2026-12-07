import { randomUUID } from 'crypto';
import { createRequire } from 'module';
import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { type EventPassTier, type SubscriptionTier, type TicketOrder } from '@prisma/client';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock, createActor, type Actor } from '../helpers/team.js';
import { clearSentEmails } from '../helpers/sent-emails.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { payoutAccountWorker } from '../../src/modules/payment-account/payment-account.worker.js';
import { ACCOUNT_NUMBER, OTHER_ACCOUNT_NUMBER, PAYOUT_URL, cleanupTicketSalesFixtures, createOrg, salesUrl } from './helpers.js';
import { buyAndPay, sellingEvent, prisma, type Selling } from './orders-helpers.js';

// The test database is reached through `pg` (PRISMA_TEST_ADAPTER=pg); every
// query, pooled or in a transaction, goes through Client.prototype.query.
const pg = createRequire(import.meta.url)('pg') as { Client: { prototype: { query: (...args: unknown[]) => unknown } } };

const countQueries = async <T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> => {
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const result = await run();
    return { result, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
};

// Adds guests to a selling event straight in the database: `plain` invited
// guests, and `buyers` buyer-guests, each with a paid order copied from a
// real one (`template`, its items and tickets), so a long list costs a few
// inserts instead of hundreds of checkouts.
const addGuests = async (s: Selling, template: TicketOrder, plain: number, buyers: number) => {
  const items = await prisma.ticketOrderItem.findMany({ where: { orderId: template.id } });
  const tickets = await prisma.issuedTicket.findMany({ where: { orderId: template.id } });
  const guests: { id: string; eventId: string; firstName: string; surname: string; email: string; source?: 'TICKET_PURCHASE' }[] = [];
  const orders: TicketOrder[] = [];
  const newItems: typeof items = [];
  const newTickets: typeof tickets = [];
  for (let i = 0; i < plain; i++) {
    guests.push({ id: randomUUID(), eventId: s.ev.eventId, firstName: 'Plain', surname: `${i}`, email: `plain-${randomUUID()}@test.invalid` });
  }
  for (let i = 0; i < buyers; i++) {
    const guestId = randomUUID();
    const orderId = randomUUID();
    guests.push({ id: guestId, eventId: s.ev.eventId, firstName: 'Buyer', surname: `${i}`, email: `buyer-${randomUUID()}@test.invalid`, source: 'TICKET_PURCHASE' });
    orders.push({ ...template, id: orderId, guestId, idempotencyKey: randomUUID(), policyRef: null, paidReference: null, paystackTransactionId: null });
    const itemIds = new Map<string, string>();
    for (const item of items) {
      const id = randomUUID();
      itemIds.set(item.id, id);
      newItems.push({ ...item, id, orderId });
    }
    for (const t of tickets) {
      newTickets.push({ ...t, id: randomUUID(), orderId, orderItemId: itemIds.get(t.orderItemId)!, number: `RC-${randomUUID()}`, refundRecordId: null });
    }
  }
  await prisma.guest.createMany({ data: guests });
  await prisma.ticketOrder.createMany({ data: orders });
  await prisma.ticketOrderItem.createMany({ data: newItems });
  await prisma.issuedTicket.createMany({ data: newTickets });
};

// ─────────────────────────────────────────
//  TICKET 9, ROUND C: THREE SMALL BACKEND GAPS
//  (docs/changelog/2026-12-06-2115-ticket-9-round-c.md)
//
//  The organiser's guest list carries each guest's tickets (D12's labels);
//  the payout account says when the organisation is restricted; the public
//  plans' ticket commission rates have a public endpoint.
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
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
}, 120_000);

const control = (tenantId: string, name: string, body: Record<string, unknown>) =>
  request(app).put(`/api/admin/tenants/${tenantId}/ticketing-controls/${name}`).set(headersFor(superAdmin)).send(body);

describe("the organiser's guest list carries each guest's tickets", () => {
  it('a buyer-guest: "<buyer> · Ticket N of M" with type and status; an invited guest: []; the orders themselves are not returned', async () => {
    const s = await sellingEvent();
    const { orderId, tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    expect((await request(app).post(`${salesUrl(s.ev.eventId)}/orders/${orderId}/cancel`).set(headersFor(s.org.admin)).send({ reason: 'x', ticketIds: [tickets[1]!.id] })).status).toBe(200);
    await guestRepository.createWithInvite(s.ev.eventId, s.org.admin.id, {
      firstName: 'Lerato', surname: 'Mokoena', email: `invited-${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: [s.ev.dayIds[0]!], plusOnesAllowed: 0,
    });

    for (const actor of [s.org.admin, s.org.eventAdmin]) {
      const res = await request(app).get(`/api/events/${s.ev.eventId}/guests`).set(headersFor(actor));
      expect(res.status).toBe(200);
      const guests = res.body.data as { firstName: string; source: string | null; tickets: unknown[]; ticketOrders?: unknown }[];
      expect(guests).toHaveLength(2);
      for (const g of guests) expect(g).not.toHaveProperty('ticketOrders');
      const buyer = guests.find((g) => g.source === 'TICKET_PURCHASE')!;
      expect(buyer.tickets).toEqual([
        { ticketId: tickets[0]!.id, number: tickets[0]!.number, name: 'Thandi Nkosi · Ticket 1 of 2', typeName: 'General', status: 'VALID' },
        { ticketId: tickets[1]!.id, number: tickets[1]!.number, name: 'Thandi Nkosi · Ticket 2 of 2', typeName: 'General', status: 'CANCELLED' },
      ]);
      expect(guests.find((g) => g.firstName === 'Lerato')!.tickets).toEqual([]);
    }
  }, 90000);

  it('the same number of database queries for 20 guests as for 200, buyer-guests with tickets included', async () => {
    const s = await sellingEvent();
    const { orderId } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    const template = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
    const list = () => request(app).get(`/api/events/${s.ev.eventId}/guests`).set(headersFor(s.org.admin));
    const measure = async (expected: number) => {
      await list(); // the same warm-up before each count
      const { result, queries } = await countQueries(list);
      expect(result.status).toBe(200);
      const guests = result.body.data as { source: string | null; tickets: unknown[] }[];
      expect(guests).toHaveLength(expected);
      for (const g of guests.filter((g) => g.source === 'TICKET_PURCHASE')) expect(g.tickets).toHaveLength(2);
      return queries;
    };

    // 20: the real buyer, 4 more buyer-guests, 15 invited guests.
    await addGuests(s, template, 15, 4);
    const at20 = await measure(20);
    // 200: 50 buyer-guests (100 tickets), 150 invited guests.
    await addGuests(s, template, 135, 45);
    const at200 = await measure(200);

    expect(at20).toBeGreaterThan(0);
    expect(at200).toBe(at20);
  }, 120000);
});

describe('the payout account says when the organisation is restricted', () => {
  it('restricted: false, true once the super admin restricts, false again once lifted; a pause alone is not a restriction', async () => {
    const org = await createOrg();
    const status = async () => {
      const res = await request(app).get(PAYOUT_URL).set(headersFor(org.admin));
      expect(res.status).toBe(200);
      return res.body.data as { state: string; restricted: boolean };
    };
    expect(await status()).toMatchObject({ state: 'NONE', restricted: false });

    expect((await control(org.tenantId, 'pause-sales', { active: true, reason: 'Checking' })).status).toBe(200);
    expect((await status()).restricted).toBe(false);

    expect((await control(org.tenantId, 'restrict', { active: true, reason: 'Suspected account takeover' })).status).toBe(200);
    const restricted = await request(app).get(PAYOUT_URL).set(headersFor(org.admin));
    expect(restricted.body.data.restricted).toBe(true);
    // Nothing waiting, so nothing held.
    expect(restricted.body.data.pendingChangeHeld).toBe(false);
    // Only the flag: the reason goes to the admins by email, not in this view.
    expect(JSON.stringify(restricted.body)).not.toContain('Suspected account takeover');

    expect((await control(org.tenantId, 'restrict', { active: false, reason: 'Owner verified' })).status).toBe(200);
    expect((await status()).restricted).toBe(false);
  }, 60000);

  it('pendingChangeHeld: a waiting change is held while restricted (its effective date shown), and applies once lifted', async () => {
    const org = await createOrg();
    const account = (n: string, holder: string) => ({ settlementBank: '000', accountNumber: n, accountHolderName: holder });
    expect((await request(app).post(PAYOUT_URL).set(headersFor(org.admin)).send(account(ACCOUNT_NUMBER, 'Acme Events'))).status).toBe(201);
    const waiting = await request(app).put(PAYOUT_URL).set(headersFor(org.admin)).send(account(OTHER_ACCOUNT_NUMBER, 'Acme New'));
    expect([200, 202]).toContain(waiting.status);
    expect(waiting.body.data).toMatchObject({ state: 'CHANGE_PENDING', restricted: false, pendingChangeHeld: false });
    const effectiveAt = waiting.body.data.pendingChange.effectiveAt as string;

    type Status = { state: string; restricted: boolean; pendingChangeHeld: boolean; pendingChange: { effectiveAt: string } | null };
    const status = async (): Promise<Status> => (await request(app).get(PAYOUT_URL).set(headersFor(org.admin))).body.data as Status;

    // A pause alone holds nothing.
    expect((await control(org.tenantId, 'pause-sales', { active: true, reason: 'Checking' })).status).toBe(200);
    expect((await status()).pendingChangeHeld).toBe(false);
    expect((await control(org.tenantId, 'pause-sales', { active: false, reason: 'Done' })).status).toBe(200);

    expect((await control(org.tenantId, 'restrict', { active: true, reason: 'Suspected account takeover' })).status).toBe(200);
    expect(await status()).toMatchObject({ state: 'CHANGE_PENDING', restricted: true, pendingChangeHeld: true, pendingChange: { effectiveAt } });
    // Past its effective date: the worker leaves it, and it still reads held.
    const after = new Date(new Date(effectiveAt).getTime() + 60_000);
    expect(await payoutAccountWorker.runOnce({ now: after, tenantIds: [org.tenantId] })).toMatchObject({ applied: 0 });
    expect((await status()).pendingChangeHeld).toBe(true);

    expect((await control(org.tenantId, 'restrict', { active: false, reason: 'Owner verified' })).status).toBe(200);
    expect(await status()).toMatchObject({ restricted: false, pendingChangeHeld: false });
    expect(await payoutAccountWorker.runOnce({ now: new Date(after.getTime() + 60_000), tenantIds: [org.tenantId] })).toMatchObject({ applied: 1 });
    expect(await status()).toMatchObject({ state: 'ACTIVE', pendingChange: null, pendingChangeHeld: false });
  }, 90000);
});

describe('the public ticket commission rates', () => {
  const STANDARD: SubscriptionTier[] = ['SPARK', 'CELEBRATE', 'ELEVATE'];
  let restoreTiers: () => Promise<void>;
  let savedPasses: { passTier: EventPassTier; ticketCommissionBps: number }[] = [];
  const customTierIds: string[] = [];

  const setTierRate = async (tier: SubscriptionTier, bps: number) => {
    if (!(await prisma.subscriptionTierConfig.findUnique({ where: { tier } }))) await writeTierConfig(tier);
    await prisma.subscriptionTierConfig.update({ where: { tier }, data: { ticketCommissionBps: bps } });
  };
  const setPassRate = (passTier: EventPassTier, bps: number) =>
    prisma.eventPassTierConfig.upsert({ where: { passTier }, create: { passTier, ticketCommissionBps: bps }, update: { ticketCommissionBps: bps } });

  beforeEach(async () => {
    restoreTiers = await saveTierConfigs(STANDARD);
    savedPasses = await prisma.eventPassTierConfig.findMany();
  });

  afterEach(async () => {
    await prisma.customTier.deleteMany({ where: { id: { in: customTierIds.splice(0) } } });
    await restoreTiers();
    await prisma.eventPassTierConfig.deleteMany({ where: { passTier: { notIn: savedPasses.map((p) => p.passTier) } } });
    for (const p of savedPasses) await setPassRate(p.passTier, p.ticketCommissionBps);
  });

  it('no sign-in; each standard plan and Event Pass rate (a missing row is 200), the lowest, and never a custom tier', async () => {
    await setTierRate('SPARK', 300);
    await setTierRate('CELEBRATE', 250);
    await setTierRate('ELEVATE', 150);
    await setPassRate('SMALL', 220);
    await setPassRate('STANDARD', 180);
    await prisma.eventPassTierConfig.deleteMany({ where: { passTier: 'LARGE' } });
    // A custom tier's lower rate is a private deal: not listed, not the lowest.
    customTierIds.push((await prisma.customTier.create({ data: { name: `Private ${randomUUID().slice(0, 8)}`, ticketCommissionBps: 50 } })).id);

    const res = await request(app).get('/api/config/ticket-commission');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.data).toEqual({
      defaultBps: 200,
      plans: [
        { tier: 'SPARK', ticketCommissionBps: 300 },
        { tier: 'CELEBRATE', ticketCommissionBps: 250 },
        { tier: 'ELEVATE', ticketCommissionBps: 150 },
      ],
      eventPasses: [
        { passTier: 'SMALL', ticketCommissionBps: 220 },
        { passTier: 'STANDARD', ticketCommissionBps: 180 },
        { passTier: 'LARGE', ticketCommissionBps: 200 },
      ],
      lowestBps: 150,
    });

    // A super admin's edit shows at once.
    await setPassRate('LARGE', 100);
    expect((await request(app).get('/api/config/ticket-commission')).body.data.lowestBps).toBe(100);
  }, 60000);
});
