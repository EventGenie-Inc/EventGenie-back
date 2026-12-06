import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { type EventPassTier, type SubscriptionTier } from '@prisma/client';
import app from '../../src/app.js';
import { installFirebaseMock, createActor, headersFor, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { calculateTicketOrderFees } from '../../src/modules/ticket-sales/ticket-fee-calculator.js';
import { getTicketFeeConfig } from '../../src/shared/payments/payments.config.js';
import { buildOrderToken } from '../../src/modules/check-in-pass/check-in-pass-token.util.js';
import { cleanupTicketSalesFixtures, salesUrl } from './helpers.js';
import { checkout, sellingEvent, fakePaystack, prisma, pay, latestReference, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  TICKET COMMISSION PER PLAN (Ticket 9, Round A2)
//
//  e-velope's commission is a plan setting (ticketCommissionBps), resolved
//  for the event by resolveEventPlan when checkout starts, stored on the
//  order and used for everything about that order afterwards. The super
//  admin edits it on standard tiers, Event Pass tiers and custom tiers,
//  0 to 1000 basis points, audit-logged. PLATFORM_COMMISSION_PERCENT is
//  ignored.
// ─────────────────────────────────────────

const STANDARD: SubscriptionTier[] = ['SPARK', 'CELEBRATE', 'ELEVATE'];
const PASSES: EventPassTier[] = ['SMALL', 'STANDARD', 'LARGE'];

let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
let savedPasses: { passTier: EventPassTier; ticketCommissionBps: number }[] = [];
const customTierIds: string[] = [];

// A standard tier's rate. A tier with no row is written first as no row
// reads (writeTierConfig), so only the rate changes.
const setTierRate = async (tier: SubscriptionTier, bps: number) => {
  if (!(await prisma.subscriptionTierConfig.findUnique({ where: { tier } }))) await writeTierConfig(tier);
  await prisma.subscriptionTierConfig.update({ where: { tier }, data: { ticketCommissionBps: bps } });
};

const setPassRate = (passTier: EventPassTier, bps: number) =>
  prisma.eventPassTierConfig.upsert({ where: { passTier }, create: { passTier, ticketCommissionBps: bps }, update: { ticketCommissionBps: bps } });

// A custom tier that sells tickets, assigned to the organisation now.
const putOnCustomTier = async (tenantId: string, ticketCommissionBps: number | null) => {
  const tier = await prisma.customTier.create({
    data: { name: `Commission ${randomUUID().slice(0, 8)}`, publicEventsEnabled: true, paidTicketingEnabled: true, ticketCommissionBps },
  });
  customTierIds.push(tier.id);
  await prisma.tenant.update({ where: { id: tenantId }, data: { customTierId: tier.id, customTierAssignedAt: new Date() } });
  return tier;
};

const ratingOf = async (s: Selling): Promise<number> => {
  const res = await request(app).get(salesUrl(s.ev.eventId)).set(headersFor(s.org.admin));
  expect(res.status).toBe(200);
  return res.body.data.ticketCommissionBps as number;
};

const checkoutOne = async (s: Selling) => {
  const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }]);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return prisma.ticketOrder.findUniqueOrThrow({ where: { id: res.body.data.orderId as string }, include: { payments: true } });
};

beforeAll(async () => {
  installFirebaseMock();
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  restoreTiers = await saveTierConfigs(STANDARD);
  savedPasses = await prisma.eventPassTierConfig.findMany();
  // Every rate starts at the release value, 200.
  for (const tier of STANDARD) await setTierRate(tier, 200);
  for (const pass of PASSES) await setPassRate(pass, 200);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupTicketSalesFixtures();
  await prisma.customTier.deleteMany({ where: { id: { in: customTierIds.splice(0) } } });
  // This file's super admin is its own: every entry it wrote goes.
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await restoreTiers();
  await prisma.eventPassTierConfig.deleteMany({ where: { passTier: { notIn: savedPasses.map((p) => p.passTier) } } });
  for (const p of savedPasses) await setPassRate(p.passTier, p.ticketCommissionBps);
}, 120_000);

describe("an event's rate comes from its resolved plan", () => {
  it("a subscription event uses its plan's rate: the organiser sees it, and checkout prices and splits at it", async () => {
    const s = await sellingEvent(); // Elevate
    await setTierRate('ELEVATE', 350);
    await setTierRate('CELEBRATE', 150);
    expect(await ratingOf(s)).toBe(350);

    const order = await checkoutOne(s);
    const fees = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, getTicketFeeConfig(350));
    expect(order).toMatchObject({
      commissionBps: 350,
      commissionCents: 700,
      subtotalCents: 20_000,
      totalCents: fees.totalCents,
      transactionChargeCents: fees.transactionChargeCents,
    });
    // The organiser's full price reaches the subaccount: amount − e-velope's charge.
    const init = fakePaystack.callsTo('POST', '/transaction/initialize').at(-1)!;
    expect(init.body).toMatchObject({ amount: fees.totalCents, transaction_charge: fees.transactionChargeCents, bearer: 'account' });
    expect((init.body as { amount: number }).amount - (init.body as { transaction_charge: number }).transaction_charge).toBe(20_000);
  }, 60_000);

  it("a custom tier's own rate beats its base plan; with none, the base plan's applies", async () => {
    const s = await sellingEvent();
    await setTierRate('ELEVATE', 350); // the tenant's billing-state tier: the base plan
    const tier = await putOnCustomTier(s.org.tenantId, 120);
    expect(await ratingOf(s)).toBe(120);
    expect((await checkoutOne(s)).commissionBps).toBe(120);

    await prisma.customTier.update({ where: { id: tier.id }, data: { ticketCommissionBps: null } });
    expect(await ratingOf(s)).toBe(350);
    expect((await checkoutOne(s)).commissionBps).toBe(350);
  }, 60_000);

  it("an Event Pass's own rate applies when it is the lowest; never the tier the pass maps to", async () => {
    const s = await sellingEvent();
    await setTierRate('ELEVATE', 350); // the tenant's plan, and what LARGE maps to
    await setPassRate('LARGE', 90);
    await prisma.eventPass.create({ data: { eventId: s.ev.eventId, tenantId: s.org.tenantId, passTier: 'LARGE' } });
    expect(await ratingOf(s)).toBe(90);
    expect((await checkoutOne(s)).commissionBps).toBe(90);

    // A pass dearer than the plan never raises the event's rate.
    await setPassRate('SMALL', 410);
    await prisma.eventPass.update({ where: { eventId: s.ev.eventId }, data: { passTier: 'SMALL' } });
    expect(await ratingOf(s)).toBe(350);
  }, 60_000);

  it('PLATFORM_COMMISSION_PERCENT is ignored: set to 7, the plan rate still wins', async () => {
    vi.stubEnv('PLATFORM_COMMISSION_PERCENT', '7');
    const s = await sellingEvent();
    await setTierRate('ELEVATE', 350);
    expect(await ratingOf(s)).toBe(350);
    const order = await checkoutOne(s);
    expect(order.commissionBps).toBe(350);
    expect(order.commissionCents).toBe(700);
    // And the public page's all-in price is priced at the plan's rate too.
    const page = await request(app).get(`/api/public-events/${s.ev.shareToken}`);
    const general = (page.body.data.ticketSales.ticketTypes as { id: string; allInPriceCents: number; fees: { commissionCents: number } }[]).find((t) => t.id === s.general)!;
    expect(general.fees.commissionCents).toBe(700);
    expect(general.allInPriceCents).toBe(calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, getTicketFeeConfig(350)).totalCents);
  }, 60_000);
});

// D4 as decided by Levy (2026-12-06): the LOWEST rate among the plans that
// apply to the event, "most generous wins" as for every other setting.
describe('the lowest rate among the plans that apply wins', () => {
  it('a custom tier at 100 with an Event Pass at 200 gives 100', async () => {
    const s = await sellingEvent();
    await putOnCustomTier(s.org.tenantId, 100);
    await setPassRate('STANDARD', 200);
    await prisma.eventPass.create({ data: { eventId: s.ev.eventId, tenantId: s.org.tenantId, passTier: 'STANDARD' } });
    expect(await ratingOf(s)).toBe(100);
    expect((await checkoutOne(s)).commissionBps).toBe(100);
  }, 60_000);

  it('a grant at 300 on a tenant at 200 gives 200; a grant at 100 on the same tenant gives 100', async () => {
    const s = await sellingEvent(); // Elevate, at 200
    await setTierRate('CELEBRATE', 300);
    await prisma.event.update({ where: { id: s.ev.eventId }, data: { grantedTier: 'CELEBRATE' } });
    expect(await ratingOf(s)).toBe(200);
    expect((await checkoutOne(s)).commissionBps).toBe(200);

    await setTierRate('CELEBRATE', 100);
    expect(await ratingOf(s)).toBe(100);
    expect((await checkoutOne(s)).commissionBps).toBe(100);
  }, 60_000);

  it('the stored rate never changes after checkout, even when the lowest applicable rate moves', async () => {
    const s = await sellingEvent();
    const tier = await putOnCustomTier(s.org.tenantId, 100);
    await prisma.eventPass.create({ data: { eventId: s.ev.eventId, tenantId: s.org.tenantId, passTier: 'STANDARD' } }); // at 200
    const order = await checkoutOne(s);
    expect(order).toMatchObject({ commissionBps: 100, commissionCents: 200 });

    // The custom tier goes up: the event's rate is now the pass's 200.
    await prisma.customTier.update({ where: { id: tier.id }, data: { ticketCommissionBps: 400 } });
    expect(await ratingOf(s)).toBe(200);

    // The buyer pays late: confirmed at the order's own rate.
    await pay(order.payments[0]!.reference);
    const paid = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(paid).toMatchObject({ status: 'PAID', commissionBps: 100, commissionCents: 200, totalCents: order.totalCents, transactionChargeCents: order.transactionChargeCents });
    const taken = await prisma.paymentLedgerEntry.findFirst({ where: { relatedId: order.id, type: 'COMMISSION_TAKEN' } });
    expect(taken?.amountCents).toBe(200); // 1% of R200
  }, 60_000);

});

describe('a rate change never alters an order already started', () => {
  it('a late webhook success, and a retry, keep the rate the order was priced at', async () => {
    const s = await sellingEvent();
    const order = await checkoutOne(s); // at 200
    const firstInit = fakePaystack.callsTo('POST', '/transaction/initialize').at(-1)!.body as { amount: number; transaction_charge: number };
    expect(order.commissionBps).toBe(200);

    // The super admin raises the plan's rate while the buyer is at Paystack.
    const raised = await request(app).put('/api/subscription-tiers/ELEVATE').set(headersFor(superAdmin)).send({ ticketCommissionBps: 500 });
    expect(raised.status).toBe(200);
    expect(await ratingOf(s)).toBe(500);

    // The first attempt fails; the buyer retries. The new attempt is the same
    // order, at the same rate and amounts.
    await prisma.ticketOrderPayment.updateMany({ where: { orderId: order.id }, data: { status: 'FAILED' } });
    await prisma.ticketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
    const retry = await request(app).post('/api/ticket-orders/retry').set('X-Forwarded-For', '10.78.0.1').send({ token: buildOrderToken(order.id) });
    expect(retry.status, JSON.stringify(retry.body)).toBe(201);
    const secondInit = fakePaystack.callsTo('POST', '/transaction/initialize').at(-1)!.body as { amount: number; transaction_charge: number; reference: string };
    expect(secondInit.amount).toBe(firstInit.amount);
    expect(secondInit.transaction_charge).toBe(firstInit.transaction_charge);

    // The payment succeeds late, after the change: confirmed at 200.
    await pay(await latestReference(order.id));
    const paid = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(paid).toMatchObject({
      status: 'PAID',
      commissionBps: 200,
      commissionCents: order.commissionCents,
      totalCents: order.totalCents,
      transactionChargeCents: order.transactionChargeCents,
    });
    const taken = await prisma.paymentLedgerEntry.findFirst({ where: { relatedId: order.id, type: 'COMMISSION_TAKEN' } });
    expect(taken?.amountCents).toBe(400); // 2% of R200, not 5%

    // A new checkout uses the new rate.
    expect((await checkoutOne(s)).commissionBps).toBe(500);
  }, 90_000);
});

describe('the super admin sets it, 0 to 1000, audit-logged', () => {
  const asSuper = () => headersFor(superAdmin);
  const commissionEntries = () =>
    prisma.adminAuditEntry.findMany({ where: { actorUserId: superAdmin.id, action: 'TICKET_COMMISSION_CHANGED' }, orderBy: { createdAt: 'asc' } });

  it('out-of-range or non-whole values are refused with TICKET_COMMISSION_OUT_OF_RANGE, and nothing changes', async () => {
    const custom = await prisma.customTier.create({ data: { name: `Range ${randomUUID().slice(0, 8)}`, ticketCommissionBps: 200 } });
    customTierIds.push(custom.id);
    for (const bad of [1001, -1, 2.5, '200', null, true]) {
      const tier = await request(app).put('/api/subscription-tiers/ELEVATE').set(asSuper()).send({ ticketCommissionBps: bad });
      expect(tier.status, `tier ${String(bad)}`).toBe(422);
      expect(tier.body.code).toBe('TICKET_COMMISSION_OUT_OF_RANGE');
      const pass = await request(app).put('/api/admin/event-pass-tiers/LARGE').set(asSuper()).send({ ticketCommissionBps: bad });
      expect(pass.status, `pass ${String(bad)}`).toBe(422);
      expect(pass.body.code).toBe('TICKET_COMMISSION_OUT_OF_RANGE');
      if (bad !== null) {
        const ct = await request(app).put(`/api/admin/custom-tiers/${custom.id}`).set(asSuper()).send({ ticketCommissionBps: bad });
        expect(ct.status, `custom ${String(bad)}`).toBe(422);
        expect(ct.body.code).toBe('TICKET_COMMISSION_OUT_OF_RANGE');
      }
    }
    const created = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Range new ${randomUUID().slice(0, 8)}`, ticketCommissionBps: 1001 });
    expect(created.status).toBe(422);
    expect((await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'ELEVATE' } })).ticketCommissionBps).toBe(200);
    expect((await prisma.eventPassTierConfig.findUniqueOrThrow({ where: { passTier: 'LARGE' } })).ticketCommissionBps).toBe(200);
    expect((await prisma.customTier.findUniqueOrThrow({ where: { id: custom.id } })).ticketCommissionBps).toBe(200);
    expect(await commissionEntries()).toHaveLength(0);
    // The edges are allowed.
    expect((await request(app).put('/api/admin/event-pass-tiers/LARGE').set(asSuper()).send({ ticketCommissionBps: 0 })).status).toBe(200);
    expect((await request(app).put('/api/admin/event-pass-tiers/LARGE').set(asSuper()).send({ ticketCommissionBps: 1000 })).status).toBe(200);
  }, 60_000);

  it('a change on a plan, an Event Pass tier and a custom tier writes who, old value, new value and when', async () => {
    const before = new Date();
    const custom = await prisma.customTier.create({ data: { name: `Audit ${randomUUID().slice(0, 8)}`, ticketCommissionBps: 200 } });
    customTierIds.push(custom.id);

    expect((await request(app).put('/api/subscription-tiers/CELEBRATE').set(asSuper()).send({ ticketCommissionBps: 250 })).status).toBe(200);
    const pass = await request(app).put('/api/admin/event-pass-tiers/STANDARD').set(asSuper()).send({ ticketCommissionBps: 300 });
    expect(pass.status).toBe(200);
    expect(pass.body.data).toMatchObject({ passTier: 'STANDARD', ticketCommissionBps: 300, featuresFromTier: 'CELEBRATE' });
    const ct = await request(app).put(`/api/admin/custom-tiers/${custom.id}`).set(asSuper()).send({ ticketCommissionBps: null });
    expect(ct.status).toBe(200);
    expect(ct.body.data.ticketCommissionBps).toBeNull();
    // An edit that doesn't change the rate writes no commission entry.
    expect((await request(app).put('/api/subscription-tiers/CELEBRATE').set(asSuper()).send({ ticketCommissionBps: 250 })).status).toBe(200);

    const entries = await commissionEntries();
    expect(entries.map((e) => e.details)).toEqual([
      { plan: { kind: 'STANDARD', id: 'CELEBRATE' }, from: 200, to: 250 },
      { plan: { kind: 'EVENT_PASS', id: 'STANDARD' }, from: 200, to: 300 },
      { plan: { kind: 'CUSTOM', id: custom.id, name: custom.name }, from: 200, to: null },
    ]);
    for (const e of entries) {
      expect(e.actorUserId).toBe(superAdmin.id);
      expect(e.actorEmail).toBe(superAdmin.email);
      expect(e.tenantId).toBeNull();
      expect(e.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    }
    const list = await request(app).get('/api/admin/event-pass-tiers').set(asSuper());
    expect(list.body.data.map((p: { passTier: string; ticketCommissionBps: number }) => [p.passTier, p.ticketCommissionBps])).toEqual([
      ['SMALL', 200],
      ['STANDARD', 300],
      ['LARGE', 200],
    ]);
  }, 60_000);

  it('only the super admin can read or edit Event Pass tier settings', async () => {
    const s = await sellingEvent();
    expect((await request(app).get('/api/admin/event-pass-tiers').set(headersFor(s.org.admin))).status).toBe(404);
    expect((await request(app).put('/api/admin/event-pass-tiers/LARGE').set(headersFor(s.org.admin)).send({ ticketCommissionBps: 0 })).status).toBe(404);
    expect((await request(app).put('/api/admin/event-pass-tiers/HUGE').set(asSuper()).send({ ticketCommissionBps: 0 })).status).toBe(404);
  }, 60_000);
});
