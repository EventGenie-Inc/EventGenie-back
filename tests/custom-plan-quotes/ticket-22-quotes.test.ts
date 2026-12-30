import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type CustomPlanPrice } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { withPaymentContext } from '../../src/modules/payment-webhook/payment-context.util.js';
import { customPlanQuoteService } from '../../src/modules/custom-plan-quote/custom-plan-quote.service.js';
import { customPlanQuotePaymentService } from '../../src/modules/custom-plan-quote/custom-plan-quote-payment.service.js';
import { calculateLineItems } from '../../src/modules/custom-plan-quote/custom-plan-calculator.util.js';
import { nextDocumentNumber, sastYearOf } from '../../src/shared/utils/document-number.util.js';
import { resolvePlanIdentity, resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { addCalendarMonths, resolveCreditPeriod } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { paymentMaintenanceService } from '../../src/modules/payment-reconciliation/payment-maintenance.service.js';
import { expectSafeToRepeat } from '../payments/safe-to-repeat.js';

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//  Ticket 22, Round 1: CUSTOM PLAN QUOTES
//
//  - the request takes ticked features and wanted limits; old requests load;
//  - the price list, audited; the calculator (subtotals, unpriced and
//    unlimited lines, the adjusted price needing a reason);
//  - quote numbers gap-free (concurrency, a rollback, the counter's lock);
//  - every state change, and who may make it;
//  - accept and pay with the fake Paystack: a duplicate webhook, an expired
//    quote, a late payment, a withdrawn one, a second payment, a refund;
//  - the custom tier for exactly a month, its SMS held until replenished.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const ADMIN_ADDRESS = 'admin@e-velope.co.za';
const DAY = 24 * 60 * 60 * 1000;
const tenantIds: string[] = [];
const extraUsers: string[] = [];
let superAdmin: Actor;
let savedPrices: CustomPlanPrice[] = [];
let restoreTiers: () => Promise<void>;
const startedAt = new Date();

interface Org {
  tenantId: string;
  admin: Actor;
  eventAdmin: Actor;
  vendorAdmin: Actor;
}

const org = async (name = `Quotes ${randomUUID().slice(0, 8)}`): Promise<Org> => {
  const tenant = await createTenant(name);
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  // On Free (createTenant makes an Elevate one).
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id, subscriptionTier: 'FREE' } });
  return { tenantId: tenant.id, admin, eventAdmin: await createActor('EVENT_ADMIN', tenant.id), vendorAdmin: await createActor('EVENT_VENDOR', tenant.id) };
};

const as = (actor: Actor) => headersFor(actor);
const setPrices = (prices: object[]) => request(app).put('/api/admin/custom-plan-prices').set(as(superAdmin)).send({ prices });
const calc = (body: object) => request(app).post('/api/admin/custom-plan-quotes/calculate').set(as(superAdmin)).send(body);
const send = (body: object) => request(app).post('/api/admin/custom-plan-quotes').set(as(superAdmin)).send(body);
const accept = (actor: Actor, id: string) => request(app).post(`/api/custom-plan-quotes/${id}/accept`).set(as(actor)).send({});
const decline = (actor: Actor, id: string, body: object = {}) => request(app).post(`/api/custom-plan-quotes/${id}/decline`).set(as(actor)).send(body);
const withdraw = (id: string, body: object = {}) => request(app).post(`/api/admin/custom-plan-quotes/${id}/withdraw`).set(as(superAdmin)).send(body);
const quoteRow = (id: string) => prisma.customPlanQuote.findUniqueOrThrow({ where: { id } });
const historyOf = async (id: string) => (await prisma.customPlanQuoteEvent.findMany({ where: { quoteId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => `${e.action}:${e.fromStatus ?? '-'}>${e.toStatus ?? '-'}`);
const auditOf = (tenantId: string, action: string) => prisma.adminAuditEntry.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });

// A sent quote from scratch for the organisation: 2 seats and SMS by default.
const sendFor = async (o: Org, body: object = {}) => {
  const res = await send({ tenantId: o.tenantId, features: ['emailEnabled', 'smsEnabled'], limits: { maxSeats: 2, maxSmsPerMonth: 300 }, finalCents: 150_000, adjustmentReason: 'Launch price', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: string; number: string; status: string };
};

const pay = async (paymentId: string, overrides: { amount?: number } = {}) => {
  const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: paymentId } });
  const data = fakePaystack.pay(payment.paymentRef!, overrides);
  expect((await sendWebhook('charge.success', data)).status).toBe(200);
  return { data, payment: await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: paymentId } }) };
};

const orgName = async (o: Org) => (await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).name;

// Exactly one alert to ADMIN_EMAIL about this payment: "Refund needed", the
// organisation, the quote, the amount and Paystack's reference.
const expectRefundEmail = (organisation: string, number: string, reference: string, why: RegExp) => {
  const alerts = sentEmails().filter((m) => m.to === ADMIN_ADDRESS && m.subject.startsWith('[e-velope payments]') && m.text.includes(reference));
  expect(alerts.map((m) => m.subject)).toEqual([`[e-velope payments] Refund needed: custom plan quote ${number} (${organisation})`]);
  const [mail] = alerts;
  for (const fact of ['Refund needed.', `Organisation: ${organisation}`, `Quote: ${number}`, 'Amount: R1,500.00', `Paystack reference: ${reference}`]) {
    expect(mail!.text).toContain(fact);
  }
  expect(mail!.text).toMatch(why);
  return mail!;
};

const acceptAndPay = async (o: Org, quoteId: string) => {
  const res = await accept(o.admin, quoteId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return pay(res.body.data.paymentId as string);
};

beforeAll(async () => {
  acceptAllEmails();
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUsers.push(superAdmin.id);
  savedPrices = await prisma.customPlanPrice.findMany();
  await prisma.customPlanPrice.deleteMany();
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  clearSentEmails();
  restoreTiers = await saveTierConfigs(['FREE']);
  await writeTierConfig('FREE', { maxSeats: 3, maxEvents: 1, smsEnabled: false, maxSmsPerMonth: 0, emailCredits: 50 });
  await prisma.customPlanPrice.deleteMany();
}, 60_000);

afterEach(async () => {
  acceptAllEmails();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await restoreTiers();
}, 60_000);

afterAll(async () => {
  await prisma.customPlanPrice.deleteMany();
  if (savedPrices.length) await prisma.customPlanPrice.createMany({ data: savedPrices });
  const tiers = await prisma.customPlanQuote.findMany({ where: { tenantId: { in: tenantIds }, customTierId: { not: null } }, select: { customTierId: true } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: { in: extraUsers } } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await prisma.fulfilmentRequest.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.customPlanQuote.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds: tiers.map((t) => t.customTierId!) });
  await deleteTenantsDeep(tenantIds);
  await prisma.termsAcceptance.deleteMany({ where: { userId: { in: extraUsers } } });
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 180_000);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

describe('the migration', () => {
  it('is additive only', () => {
    const sql = readFileSync('prisma/migrations/20261224210000_ticket_22_quotes/migration.sql', 'utf8');
    for (const line of sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'))) {
      expect(line).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|INSERT|UPDATE)\b|\b(DROP COLUMN|DROP TABLE|RENAME|ALTER COLUMN)\b/i);
    }
    expect(sql).toContain('CREATE TABLE "CustomPlanQuote"');
    expect(sql).toContain('"CustomPlanQuote_open_per_request_key"');
  });
});

describe('the request with features and limits', () => {
  it('offers the plan settings list, without the switched-off features', async () => {
    const o = await org();
    const res = await request(app).get('/api/custom-tier-requests/options').set(as(o.admin));
    expect(res.status).toBe(200);
    const keys = res.body.data.features.map((f: { key: string }) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['emailEnabled', 'smsEnabled', 'vendorMarketplace', 'vendorPublicPage']));
    expect(res.body.data.limits).toEqual(expect.arrayContaining([{ key: 'maxSeats', label: 'Seats' }, { key: 'maxEvents', label: 'Max events' }]));

    vi.stubEnv('FEATURES_DISABLED', 'sms');
    const off = await request(app).get('/api/custom-tier-requests/options').set(as(o.admin));
    expect(off.body.data.features.map((f: { key: string }) => f.key)).not.toContain('smsEnabled');
    expect(off.body.data.limits.map((f: { key: string }) => f.key)).not.toContain('maxSmsPerMonth');
  });

  it('saves the ticked features (in the list order) and the limits, emails them, and audits who asked', async () => {
    const o = await org('Vendor Only Co');
    const res = await request(app)
      .post('/api/custom-tier-requests')
      .set(as(o.admin))
      .send({
        needs: 'Vendor features, no events.',
        contactName: 'Sipho',
        contactEmail: 'sipho@vendor.example',
        features: ['vendorPublicPage', 'vendorMarketplace', 'vendorMarketplace'],
        limits: { maxVendorSpaces: 3, maxEvents: 0, maxSeats: '' },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ wantedFeatures: ['vendorMarketplace', 'vendorPublicPage'], wantedLimits: { maxEvents: 0, maxVendorSpaces: 3, maxSeats: null } });

    const mail = sentEmails().find((m) => m.to === ADMIN_ADDRESS)!;
    expect(mail.text).toContain('Vendor marketplace');
    expect(mail.text).toContain('Vendor public page');
    expect(mail.text).toContain('Max vendor spaces: 3');
    expect(mail.text).toContain('Seats: unlimited');

    const [audit] = await auditOf(o.tenantId, 'CUSTOM_TIER_REQUEST_CREATED');
    expect(audit).toMatchObject({ actorUserId: o.admin.id, details: { requestId: res.body.data.id, wantedFeatures: ['vendorMarketplace', 'vendorPublicPage'] } });
  });

  it('refuses a feature or limit not on the list, or a bad number, and saves nothing', async () => {
    const o = await org();
    const base = { needs: 'x', contactName: 'A', contactEmail: 'a@b.example' };
    const bad = [
      [{ features: ['dragDropBuilder'] }, 'CUSTOM_TIER_REQUEST_FEATURES_INVALID'],
      [{ features: 'smsEnabled' }, 'CUSTOM_TIER_REQUEST_FEATURES_INVALID'],
      [{ limits: { maxGuestsPerEvent: 10 } }, 'CUSTOM_TIER_REQUEST_LIMITS_INVALID'],
      [{ limits: { maxSeats: -1 } }, 'CUSTOM_TIER_REQUEST_LIMITS_INVALID'],
      [{ limits: [1] }, 'CUSTOM_TIER_REQUEST_LIMITS_INVALID'],
    ] as const;
    for (const [extra, code] of bad) {
      const res = await request(app).post('/api/custom-tier-requests').set(as(o.admin)).send({ ...base, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(422);
      expect(res.body.code).toBe(code);
    }
    expect(await prisma.customTierRequest.count({ where: { tenantId: o.tenantId } })).toBe(0);
  });

  it('an old request, saved before Round 1, still loads for both sides', async () => {
    const o = await org();
    const id = `old_${randomUUID()}`;
    // Written as the old code wrote it: without the two new columns.
    await prisma.$executeRaw`INSERT INTO "CustomTierRequest" ("id", "tenantId", "requestedByUserId", "needs", "contactName", "contactEmail", "status", "updatedAt")
      VALUES (${id}, ${o.tenantId}, ${o.admin.id}, 'Old needs', 'Old', 'old@x.example', 'NEW', NOW())`;
    const own = await request(app).get('/api/custom-tier-requests').set(as(o.admin));
    expect(own.body.data.find((r: { id: string }) => r.id === id)).toMatchObject({ needs: 'Old needs', wantedFeatures: [], wantedLimits: null });
    const all = await request(app).get('/api/admin/custom-tier-requests').set(as(superAdmin));
    expect(all.body.data.find((r: { id: string }) => r.id === id)).toMatchObject({ wantedFeatures: [], wantedLimits: null });
    // And it can be quoted: nothing ticked, nothing asked.
    const c = await calc({ requestId: id });
    expect(c.status).toBe(200);
    expect(c.body.data).toMatchObject({ features: [], limits: {}, lineItems: [], subtotalCents: 0 });
  });
});

describe('the price list', () => {
  it('lists every setting on offer, unpriced at first; changes are audited with before and after', async () => {
    const list = await request(app).get('/api/admin/custom-plan-prices').set(as(superAdmin));
    expect(list.status).toBe(200);
    expect(list.body.data.find((p: { key: string }) => p.key === 'maxSmsPerMonth')).toMatchObject({ kind: 'LIMIT', unitCents: null, unitSize: 100 });
    expect(list.body.data.find((p: { key: string }) => p.key === 'smsEnabled')).toMatchObject({ kind: 'FEATURE', unitCents: null, unitSize: 1 });

    const first = await setPrices([{ key: 'smsEnabled', unitCents: 10_000 }, { key: 'maxSeats', unitCents: 5_000 }]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const second = await setPrices([{ key: 'maxSeats', unitCents: 6_000 }, { key: 'smsEnabled', unitCents: 10_000 }, { key: 'maxSmsPerMonth', unitCents: 3_000, unitSize: 50 }]);
    expect(second.status).toBe(200);
    const removed = await setPrices([{ key: 'smsEnabled', unitCents: null }]);
    expect(removed.body.data.find((p: { key: string }) => p.key === 'smsEnabled').unitCents).toBeNull();

    const audits = await prisma.adminAuditEntry.findMany({ where: { action: 'CUSTOM_PLAN_PRICES_CHANGED', actorUserId: superAdmin.id, createdAt: { gte: startedAt } }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.details)).toEqual([
      { changed: [{ key: 'smsEnabled', before: null, after: { unitCents: 10_000, unitSize: 1 } }, { key: 'maxSeats', before: null, after: { unitCents: 5_000, unitSize: 1 } }] },
      // smsEnabled unchanged: not in it.
      { changed: [{ key: 'maxSeats', before: { unitCents: 5_000, unitSize: 1 }, after: { unitCents: 6_000, unitSize: 1 } }, { key: 'maxSmsPerMonth', before: null, after: { unitCents: 3_000, unitSize: 50 } }] },
      { changed: [{ key: 'smsEnabled', before: { unitCents: 10_000, unitSize: 1 }, after: null }] },
    ]);
    expect(audits.every((a) => a.tenantId === null)).toBe(true);
  });

  it('refuses bad entries without writing any, and is the super admin\'s only', async () => {
    await setPrices([{ key: 'maxSeats', unitCents: 100 }]);
    for (const prices of [[{ key: 'nope', unitCents: 1 }], [{ key: 'maxSeats', unitCents: -1 }], [{ key: 'maxSeats', unitCents: 1.5 }], [{ key: 'smsEnabled', unitCents: 1, unitSize: 5 }], [{ key: 'maxSeats', unitCents: 1 }, { key: 'maxSeats', unitCents: 2 }], [{ key: 'maxEvents', unitCents: 5 }, { key: 'maxSeats', unitCents: 0, unitSize: 0 }]]) {
      const res = await setPrices(prices);
      expect(res.status, JSON.stringify(prices)).toBe(422);
      expect(res.body.code).toBe('CUSTOM_PLAN_PRICES_INVALID');
    }
    expect(await prisma.customPlanPrice.findMany({ select: { key: true, unitCents: true } })).toEqual([{ key: 'maxSeats', unitCents: 100 }]);

    const o = await org();
    for (const actor of [o.admin, o.eventAdmin, o.vendorAdmin]) {
      expect((await request(app).get('/api/admin/custom-plan-prices').set(as(actor))).status).toBe(404);
      expect((await request(app).put('/api/admin/custom-plan-prices').set(as(actor)).send({ prices: [{ key: 'maxSeats', unitCents: 1 }] })).status).toBe(404);
    }
    expect((await prisma.customPlanPrice.findUniqueOrThrow({ where: { key: 'maxSeats' } })).unitCents).toBe(100);
  });
});

describe('the calculator', () => {
  it('adds features and limits per unit, rounding units up', async () => {
    await setPrices([{ key: 'smsEnabled', unitCents: 10_000 }, { key: 'maxSeats', unitCents: 5_000 }, { key: 'maxSmsPerMonth', unitCents: 3_000, unitSize: 100 }]);
    const o = await org();
    const res = await calc({ tenantId: o.tenantId, features: ['smsEnabled'], limits: { maxSeats: 5, maxSmsPerMonth: 250 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.lineItems).toEqual([
      { kind: 'FEATURE', key: 'smsEnabled', label: 'SMS', quantity: null, unitSize: 1, unitCents: 10_000, units: 1, amountCents: 10_000, flag: null },
      { kind: 'LIMIT', key: 'maxSmsPerMonth', label: 'Max SMS / month', quantity: 250, unitSize: 100, unitCents: 3_000, units: 3, amountCents: 9_000, flag: null },
      { kind: 'LIMIT', key: 'maxSeats', label: 'Seats', quantity: 5, unitSize: 1, unitCents: 5_000, units: 5, amountCents: 25_000, flag: null },
    ]);
    expect(res.body.data).toMatchObject({ subtotalCents: 44_000, finalCents: 44_000, adjustmentReason: null, hasUnpricedItems: false, currency: 'ZAR' });
    // Not asked: kept as the organisation has them now (Free: 1 event, 50 emails).
    expect(res.body.data.planSettings).toMatchObject({ smsEnabled: true, emailEnabled: false, maxSeats: 5, maxSmsPerMonth: 250, maxEvents: 1, emailCredits: 50 });
    expect(res.body.data.limitsFromCurrentPlan).toContain('maxEvents');
    expect(res.body.data.limitsFromCurrentPlan).not.toContain('maxSeats');
  });

  it('counts unpriced and unlimited items as R0, flagged', async () => {
    await setPrices([{ key: 'maxEvents', unitCents: 2_000 }]);
    const o = await org();
    const res = await calc({ tenantId: o.tenantId, features: ['vendorMarketplace'], limits: { maxEvents: null, maxSeats: 4 } });
    expect(res.body.data.lineItems.map((i: { key: string; amountCents: number; flag: string | null }) => [i.key, i.amountCents, i.flag])).toEqual([
      ['vendorMarketplace', 0, 'UNPRICED'],
      ['maxEvents', 0, 'UNLIMITED'],
      ['maxSeats', 0, 'UNPRICED'],
    ]);
    expect(res.body.data).toMatchObject({ subtotalCents: 0, hasUnpricedItems: true });
  });

  it('an adjusted price needs a reason; the same price keeps none', async () => {
    await setPrices([{ key: 'maxSeats', unitCents: 1_000 }]);
    const o = await org();
    const body = { tenantId: o.tenantId, limits: { maxSeats: 3 } };
    const noReason = await calc({ ...body, finalCents: 2_500 });
    expect(noReason.status).toBe(422);
    expect(noReason.body.code).toBe('CUSTOM_PLAN_QUOTE_ADJUSTMENT_REASON_REQUIRED');
    expect((await calc({ ...body, finalCents: 2_500, adjustmentReason: '   ' })).status).toBe(422);
    const withReason = await calc({ ...body, finalCents: 2_500, adjustmentReason: 'Charity discount' });
    expect(withReason.body.data).toMatchObject({ subtotalCents: 3_000, finalCents: 2_500, adjustmentReason: 'Charity discount' });
    const same = await calc({ ...body, finalCents: 3_000, adjustmentReason: 'not needed' });
    expect(same.body.data).toMatchObject({ finalCents: 3_000, adjustmentReason: null });
    for (const finalCents of [-1, 1.5, '100', 100_000_001]) expect((await calc({ ...body, finalCents, adjustmentReason: 'x' })).body.code).toBe('CUSTOM_PLAN_QUOTE_PRICE_INVALID');
  });

  it('starts from a request, or from scratch; one of the two, never the internal organisation', async () => {
    const o = await org();
    const req = await prisma.customTierRequest.create({
      data: { tenantId: o.tenantId, requestedByUserId: o.admin.id, needs: 'x', contactName: 'A', contactEmail: 'a@b.example', wantedFeatures: ['smsEnabled', 'gone'], wantedLimits: { maxSeats: 2, bogus: 1 } },
    });
    const fromRequest = await calc({ requestId: req.id });
    expect(fromRequest.body.data).toMatchObject({ requestId: req.id, tenantId: o.tenantId, features: ['smsEnabled'], limits: { maxSeats: 2 } });
    const overridden = await calc({ requestId: req.id, features: [], limits: { maxEvents: 4 } });
    expect(overridden.body.data).toMatchObject({ features: [], limits: { maxEvents: 4 } });

    expect((await calc({})).body.code).toBe('CUSTOM_PLAN_QUOTE_TARGET_INVALID');
    expect((await calc({ requestId: req.id, tenantId: o.tenantId })).body.code).toBe('CUSTOM_PLAN_QUOTE_TARGET_INVALID');
    expect((await calc({ tenantId: 'nope' })).status).toBe(404);
    const internal = await createTenant();
    tenantIds.push(internal.id);
    await prisma.tenant.update({ where: { id: internal.id }, data: { isInternal: true } });
    expect((await calc({ tenantId: internal.id })).status).toBe(422);
    expect((await request(app).post('/api/admin/custom-plan-quotes/calculate').set(as(o.admin)).send({ tenantId: o.tenantId })).status).toBe(404);
  });

  it('the pure calculation rounds every limit up to whole units', () => {
    const prices = new Map([['emailCredits', { key: 'emailCredits', kind: 'LIMIT', unitCents: 700, unitSize: 100, updatedAt: new Date(), updatedById: null } as CustomPlanPrice]]);
    expect(calculateLineItems([], { emailCredits: 101 }, prices).subtotalCents).toBe(1_400);
    expect(calculateLineItems([], { emailCredits: 100 }, prices).subtotalCents).toBe(700);
    expect(calculateLineItems([], { emailCredits: 0 }, prices).subtotalCents).toBe(0);
  });
});

describe('quote numbers', () => {
  const year = () => sastYearOf(new Date());
  const valueOf = (n: string) => Number(n.split('-').pop());

  it('are EVL-Q-YYYY-NNNN, and gap-free when sent at once', async () => {
    const orgs = await Promise.all(Array.from({ length: 6 }, () => org()));
    const sent = await Promise.all(orgs.map((o) => customPlanQuoteService.send({ tenantId: o.tenantId, finalCents: 10_000, adjustmentReason: 'x' }, superAdmin.id)));
    for (const q of sent) expect(q.number).toMatch(new RegExp(`^EVL-Q-${year()}-\\d{4,}$`));
    const values = sent.map((q) => valueOf(q.number)).sort((a, b) => a - b);
    expect(new Set(values).size).toBe(6);
    expect(values[5]! - values[0]!).toBe(5);
  });

  it('a rolled-back write gives its number back', async () => {
    let taken = 0;
    await expect(
      prisma.$transaction(async (tx) => {
        taken = (await nextDocumentNumber(tx, 'QUOTE', new Date())).value;
        throw new Error('rolled back');
      })
    ).rejects.toThrow('rolled back');
    const o = await org();
    expect(valueOf((await sendFor(o)).number)).toBe(taken);
  });

  it('waits for the counter row held by another transaction', async () => {
    const o0 = await org();
    await sendFor(o0); // the row exists
    const o = await org();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "scope" FROM "DocumentNumberCounter" WHERE "scope" = ${`QUOTE:${year()}`} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await isLocked;
    const pending = send({ tenantId: o.tenantId, finalCents: 10_000, adjustmentReason: 'x' }).then((r) => r);
    await new Promise((r) => setTimeout(r, 700));
    expect(await prisma.customPlanQuote.count({ where: { tenantId: o.tenantId } })).toBe(0);
    release();
    await holder;
    expect((await pending).status).toBe(201);
  });
});

describe('quote states and who may change them', () => {
  it('sent: numbered, emailed to the contact, shown to the customer without the working, audited', async () => {
    await setPrices([{ key: 'maxSeats', unitCents: 10_000 }]);
    const o = await org('Hall Co');
    const req = await prisma.customTierRequest.create({
      data: { tenantId: o.tenantId, requestedByUserId: o.admin.id, needs: 'x', contactName: 'Lerato', contactEmail: 'lerato@hall.example', wantedFeatures: ['emailEnabled'], wantedLimits: { maxSeats: 4 } },
    });
    const res = await send({ requestId: req.id, finalCents: 35_000, adjustmentReason: 'Annual friend', validUntil: new Date(Date.now() + 5 * DAY).toISOString() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'SENT', subtotalCents: 40_000, finalCents: 35_000, adjustmentReason: 'Annual friend', emailed: true, requestId: req.id });

    const mail = sentEmails().find((m) => m.to === 'lerato@hall.example')!;
    expect(mail.subject).toBe(`Your custom plan quote ${res.body.data.number}`);
    expect(mail.text).toContain('R350.00 a month');
    expect(mail.text).toContain('Seats: 4');
    expect(mail.text).not.toMatch(/VAT/i);

    const mine = await request(app).get(`/api/custom-plan-quotes/${res.body.data.id}`).set(as(o.admin));
    expect(mine.status).toBe(200);
    expect(mine.body.data).toMatchObject({ number: res.body.data.number, status: 'SENT', monthlyCents: 35_000, items: [{ key: 'emailEnabled' }, { key: 'maxSeats', quantity: 4 }] });
    expect(mine.body.data).not.toHaveProperty('adjustmentReason');
    expect(mine.body.data).not.toHaveProperty('subtotalCents');
    expect((await request(app).get('/api/custom-plan-quotes').set(as(o.admin))).body.data).toHaveLength(1);

    expect(await historyOf(res.body.data.id)).toEqual(['SENT:->SENT']);
    expect((await auditOf(o.tenantId, 'CUSTOM_PLAN_QUOTE_SENT'))[0]).toMatchObject({ actorUserId: superAdmin.id, details: { number: res.body.data.number, finalCents: 35_000, adjustmentReason: 'Annual friend' } });
  });

  it('valid for 14 days unless chosen; refuses a past or far date, and less than R1', async () => {
    const o = await org();
    const q = await sendFor(o);
    const row = await quoteRow(q.id);
    expect(Math.round((row.validUntil.getTime() - row.sentAt.getTime()) / DAY)).toBe(14);
    for (const validUntil of ['2020-01-01', 'soon', new Date(Date.now() + 400 * DAY).toISOString()]) {
      expect((await send({ tenantId: o.tenantId, finalCents: 100, adjustmentReason: 'x', validUntil })).body.code).toBe('CUSTOM_PLAN_QUOTE_VALID_UNTIL_INVALID');
    }
    expect((await send({ tenantId: o.tenantId, finalCents: 99, adjustmentReason: 'x' })).body.code).toBe('CUSTOM_PLAN_QUOTE_PRICE_INVALID');
    const day = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
    const dated = await sendFor(o, { validUntil: day });
    // Round 3: the end of that South African day (21:59:59.999Z).
    expect((await quoteRow(dated.id)).validUntil.toISOString()).toBe(`${day}T21:59:59.999Z`);
  });

  it('one open quote per request: a new one replaces the old (WITHDRAWN), and the database holds it too', async () => {
    const o = await org();
    const req = await prisma.customTierRequest.create({ data: { tenantId: o.tenantId, requestedByUserId: o.admin.id, needs: 'x', contactName: 'A', contactEmail: 'a@b.example' } });
    const first = (await send({ requestId: req.id, finalCents: 10_000, adjustmentReason: 'x' })).body.data;
    const second = (await send({ requestId: req.id, finalCents: 12_000, adjustmentReason: 'x' })).body.data;
    expect(await quoteRow(first.id)).toMatchObject({ status: 'WITHDRAWN', replacedById: second.id, withdrawnById: superAdmin.id });
    expect((await quoteRow(second.id)).status).toBe('SENT');
    expect(await historyOf(first.id)).toEqual(['SENT:->SENT', 'REPLACED:SENT>WITHDRAWN']);
    expect((await auditOf(o.tenantId, 'CUSTOM_PLAN_QUOTE_WITHDRAWN'))[0]!.details).toMatchObject({ number: first.number, replacedBy: { id: second.id } });
    // From scratch: the same, per organisation.
    const a = await sendFor(o);
    const b = await sendFor(o);
    expect((await quoteRow(a.id)).status).toBe('WITHDRAWN');
    expect((await quoteRow(b.id)).status).toBe('SENT');

    const s2 = await quoteRow(second.id);
    await expect(
      prisma.customPlanQuote.create({
        data: { number: `T-${randomUUID()}`, tenantId: o.tenantId, requestId: req.id, lineItems: [], subtotalCents: 0, finalCents: 100, planSettings: {}, validUntil: s2.validUntil, sentById: superAdmin.id },
      })
    ).rejects.toThrow();
  });

  it('withdrawn by the super admin, once; nobody else reaches it', async () => {
    const o = await org();
    const q = await sendFor(o);
    for (const actor of [o.admin, o.eventAdmin, o.vendorAdmin]) {
      expect((await request(app).post(`/api/admin/custom-plan-quotes/${q.id}/withdraw`).set(as(actor)).send({})).status).toBe(404);
    }
    const res = await withdraw(q.id, { reason: 'Priced wrongly' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'WITHDRAWN', withdrawReason: 'Priced wrongly' });
    const again = await withdraw(q.id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('CUSTOM_PLAN_QUOTE_NOT_OPEN');
    expect((await accept(o.admin, q.id)).body.code).toBe('CUSTOM_PLAN_QUOTE_NOT_OPEN');
    expect(await historyOf(q.id)).toEqual(['SENT:->SENT', 'WITHDRAWN:SENT>WITHDRAWN']);
  });

  it('declined by a tenant admin of the organisation only', async () => {
    const o = await org();
    const other = await org();
    const q = await sendFor(o);
    expect((await decline(other.admin, q.id)).status).toBe(404);
    expect((await request(app).get(`/api/custom-plan-quotes/${q.id}`).set(as(other.admin))).status).toBe(404);
    expect((await decline(o.eventAdmin, q.id)).status).toBe(403);
    expect((await decline(o.vendorAdmin, q.id)).status).toBe(403);
    expect((await request(app).get('/api/custom-plan-quotes').set(as(o.eventAdmin))).status).toBe(403);
    const su = await decline(superAdmin, q.id);
    expect(su.status).toBe(403);
    expect(su.body.code).toBe('CUSTOM_PLAN_QUOTE_FORBIDDEN');
    expect((await quoteRow(q.id)).status).toBe('SENT');

    const res = await decline(o.admin, q.id, { reason: 'Too dear' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('DECLINED');
    expect(await quoteRow(q.id)).toMatchObject({ declinedById: o.admin.id, declineReason: 'Too dear' });
    expect((await auditOf(o.tenantId, 'CUSTOM_PLAN_QUOTE_DECLINED'))[0]).toMatchObject({ actorUserId: o.admin.id });
    expect((await accept(o.admin, q.id)).body.code).toBe('CUSTOM_PLAN_QUOTE_NOT_OPEN');
    expect((await decline(o.admin, q.id)).status).toBe(409);
  });

  it('accepted by a tenant admin of the organisation only', async () => {
    const o = await org();
    const other = await org();
    const q = await sendFor(o);
    expect((await accept(other.admin, q.id)).status).toBe(404);
    expect((await accept(o.eventAdmin, q.id)).status).toBe(403);
    expect((await accept(o.vendorAdmin, q.id)).status).toBe(403);
    expect((await accept(superAdmin, q.id)).status).toBe(403);
    expect(await prisma.customPlanQuotePayment.count({ where: { quoteId: q.id } })).toBe(0);
    expect((await quoteRow(q.id)).status).toBe('SENT');
  });

  it('expires once its valid-until passes: shown, settled on the next action, and by the sweep', async () => {
    const o = await org();
    const q = await sendFor(o);
    await prisma.customPlanQuote.update({ where: { id: q.id }, data: { validUntil: new Date(Date.now() - 1000) } });
    expect((await request(app).get(`/api/custom-plan-quotes/${q.id}`).set(as(o.admin))).body.data.status).toBe('EXPIRED');
    const res = await accept(o.admin, q.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CUSTOM_PLAN_QUOTE_EXPIRED');
    expect(await quoteRow(q.id)).toMatchObject({ status: 'EXPIRED' });
    expect(await prisma.customPlanQuotePayment.count({ where: { quoteId: q.id } })).toBe(0);
    const [ev] = await prisma.customPlanQuoteEvent.findMany({ where: { quoteId: q.id, action: 'EXPIRED' } });
    expect(ev).toMatchObject({ fromStatus: 'SENT', toStatus: 'EXPIRED', actorUserId: null });

    const q2 = await sendFor(await org());
    const row2 = await quoteRow(q2.id);
    await prisma.customPlanQuote.update({ where: { id: q2.id }, data: { validUntil: new Date(Date.now() - 1000) } });
    expect(await customPlanQuoteService.expireDue(new Date(), { tenantIds: [row2.tenantId] })).toBe(1);
    expect((await quoteRow(q2.id)).status).toBe('EXPIRED');
    expect(await customPlanQuoteService.expireDue(new Date(), { tenantIds: [row2.tenantId] })).toBe(0);
  });

  it('is behind customTiers for customers (a super admin passes every feature switch, as everywhere)', async () => {
    const o = await org();
    const q = await sendFor(o);
    vi.stubEnv('FEATURES_DISABLED', 'customTiers');
    expect((await request(app).get('/api/custom-plan-quotes').set(as(o.admin))).status).toBe(404);
    expect((await request(app).get(`/api/custom-plan-quotes/${q.id}`).set(as(o.admin))).status).toBe(404);
    expect((await accept(o.admin, q.id)).status).toBe(404);
    expect((await decline(o.admin, q.id)).status).toBe(404);
    expect((await request(app).get('/api/custom-tier-requests/options').set(as(o.admin))).status).toBe(404);
    expect((await quoteRow(q.id)).status).toBe('SENT');
  });
});

describe('accept and pay', () => {
  it('accepting starts the first month\'s checkout; accepting again reuses it', async () => {
    const o = await org();
    const q = await sendFor(o);
    const res = await accept(o.admin, q.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ reused: false, amountCents: 150_000, quote: { status: 'ACCEPTED' } });
    expect(res.body.data.authorizationUrl).toBeTruthy();
    const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: res.body.data.paymentId } });
    expect(payment).toMatchObject({ status: 'PENDING', amountCents: 150_000, createdById: o.admin.id, tenantId: o.tenantId });
    expect(await prisma.paymentLedgerEntry.count({ where: { tenantId: o.tenantId, type: 'CUSTOM_PLAN_PAYMENT_INITIATED' } })).toBe(1);
    expect((await auditOf(o.tenantId, 'CUSTOM_PLAN_QUOTE_ACCEPTED'))[0]).toMatchObject({ actorUserId: o.admin.id });

    const again = await accept(o.admin, q.id);
    expect(again.body.data).toMatchObject({ reused: true, paymentId: payment.id });
    // Nothing applied before payment.
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierId).toBeNull();
    expect(await historyOf(q.id)).toEqual(['SENT:->SENT', 'ACCEPTED:SENT>ACCEPTED', 'PAYMENT_STARTED:->-']);
  });

  it('is safe to repeat (EG-80)', async () => {
    const o = await org();
    const q = await sendFor(o);
    await expectSafeToRepeat({
      start: () => accept(o.admin, q.id),
      idOf: (data) => data['paymentId']!,
      count: () => prisma.customPlanQuotePayment.count({ where: { quoteId: q.id } }),
      change: (id, data) => prisma.customPlanQuotePayment.update({ where: { id }, data }),
    });
  });

  it('is refused while a Paystack subscription will renew', async () => {
    const o = await org();
    const q = await sendFor(o);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { subscriptionTier: 'SPARK', paystackSubscriptionCode: `SUB_${randomUUID()}`, subscriptionCancelAtPeriodEnd: false, subscriptionCurrentPeriodEnd: new Date(Date.now() + 10 * DAY) } });
    const res = await accept(o.admin, q.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING');
    expect(res.body.message).toBe('Your subscription renews automatically. Cancel its renewal first, then accept this quote.');
    expect((await quoteRow(q.id)).status).toBe('SENT');
    expect(await prisma.customPlanQuotePayment.count({ where: { quoteId: q.id } })).toBe(0);
    // Renewal cancelled (it runs to its period end): accepting goes ahead.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { subscriptionCancelAtPeriodEnd: true } });
    expect((await accept(o.admin, q.id)).status).toBe(200);
  });

  it('payment, and only payment, makes the custom tier with the quote\'s settings for a month; a duplicate webhook grants once', async () => {
    const o = await org();
    const q = await sendFor(o, { features: ['emailEnabled', 'vendorMarketplace'], limits: { maxSeats: 7, maxEvents: 0 } });
    const { data, payment } = await acceptAndPay(o, q.id);
    const quote = await quoteRow(q.id);
    expect(quote).toMatchObject({ status: 'PAID' });
    expect(payment).toMatchObject({ status: 'PAID', paidAfterExpiry: false, customTierId: quote.customTierId });

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    expect(tenant.customTierId).toBe(quote.customTierId);
    expect(tenant.customTierEndsAt!.getTime()).toBe(addCalendarMonths(payment.confirmedAt!, 1).getTime());
    expect(payment.periodStart!.getTime()).toBe(payment.confirmedAt!.getTime());
    expect(tenant.creditPeriodAnchorAt!.getTime()).toBe(payment.confirmedAt!.getTime());
    const plan = await resolveTenantPlan({ ...tenant }, new Date());
    expect(plan.tier).toBeNull();
    expect(plan.values).toMatchObject({ emailEnabled: true, vendorMarketplace: true, smsEnabled: false, maxSeats: 7, maxEvents: 0, emailCredits: 50 });
    expect(await prisma.customTier.findUniqueOrThrow({ where: { id: quote.customTierId! } })).toMatchObject({ name: `Custom plan ${q.number}`, maxSeats: 7, isActive: true });

    // The same delivery again, and the same success through another path.
    expect((await sendWebhook('charge.success', data)).status).toBe(200);
    const again = await withPaymentContext('verify', data, (ctx) => customPlanQuotePaymentService.confirmWithinTransaction(ctx, payment.paymentRef!));
    expect(again.outcome).toBe('already_handled');
    expect(await prisma.customTier.count({ where: { name: `Custom plan ${q.number}` } })).toBe(1);
    expect(await prisma.fulfilmentRequest.count({ where: { tenantId: o.tenantId } })).toBe(1);
    expect(await prisma.paymentLedgerEntry.count({ where: { tenantId: o.tenantId, type: 'CUSTOM_PLAN_PAYMENT_SUCCEEDED' } })).toBe(1);
    const [paidAudit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_QUOTE_PAID');
    expect(paidAudit).toMatchObject({ actorUserId: o.admin.id, details: { via: 'payment', paymentId: payment.id, customTierId: quote.customTierId, paidAfterExpiry: false } });
    // Round 3: the first month's invoice, issued as PAID, then the quote PAID.
    expect(await historyOf(q.id)).toEqual(['SENT:->SENT', 'ACCEPTED:SENT>ACCEPTED', 'PAYMENT_STARTED:->-', 'INVOICE_ISSUED_PAID:->-', 'PAID:ACCEPTED>PAID']);
    // Billing history shows it.
    const history = await request(app).get('/api/billing-history').set(as(o.admin));
    expect(history.status).toBe(200);
    expect(JSON.stringify(history.body)).toContain(`Custom plan paid: quote ${q.number}`);
  });

  it('a payment after the valid-until is still honoured, and logged as late', async () => {
    const o = await org();
    const q = await sendFor(o);
    const res = await accept(o.admin, q.id);
    await prisma.customPlanQuote.update({ where: { id: q.id }, data: { validUntil: new Date(Date.now() - 1000) } });
    const { payment } = await pay(res.body.data.paymentId);
    expect(payment).toMatchObject({ status: 'PAID', paidAfterExpiry: true });
    expect((await quoteRow(q.id)).status).toBe('PAID');
    expect(await historyOf(q.id)).toEqual(['SENT:->SENT', 'ACCEPTED:SENT>ACCEPTED', 'PAYMENT_STARTED:->-', 'EXPIRED:ACCEPTED>EXPIRED', 'INVOICE_ISSUED_PAID:->-', 'PAID:EXPIRED>PAID']);
    const row = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { tenantId: o.tenantId, type: 'CUSTOM_PLAN_PAYMENT_SUCCEEDED' } });
    expect(row.payload).toMatchObject({ paidAfterExpiry: true, number: q.number });
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierId).not.toBeNull();
  });

  it('a payment for a quote withdrawn meanwhile grants nothing and asks for a refund', async () => {
    const o = await org();
    const q = await sendFor(o);
    const res = await accept(o.admin, q.id);
    expect((await withdraw(q.id)).status).toBe(200);
    const { payment } = await pay(res.body.data.paymentId);
    expect(payment.status).toBe('UNDER_REVIEW');
    expect((await quoteRow(q.id)).status).toBe('WITHDRAWN');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierId).toBeNull();
    expect(await prisma.paymentLedgerEntry.count({ where: { tenantId: o.tenantId, type: 'PAYMENT_AMOUNT_MISMATCH', relatedId: payment.id } })).toBe(1);
    expect((await historyOf(q.id)).at(-1)).toBe('PAYMENT_NOT_GRANTED:->-');
    expectRefundEmail(await orgName(o), q.number, payment.paymentRef!, /was withdrawn before this payment arrived/);
  });

  it('a payment for a quote declined meanwhile grants nothing, and one refund email goes to the admin addresses', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'ops@test.invalid');
    const o = await org();
    const q = await sendFor(o);
    const res = await accept(o.admin, q.id);
    expect((await decline(o.admin, q.id)).status).toBe(200);
    clearSentEmails();
    const { payment } = await pay(res.body.data.paymentId);
    expect(payment.status).toBe('UNDER_REVIEW');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierId).toBeNull();
    const mail = expectRefundEmail(await orgName(o), q.number, payment.paymentRef!, /was declined before this payment arrived/);
    expect((mail as unknown as { cc?: string[] }).cc).toEqual(['ops@test.invalid']);
    // A redelivery sends nothing more.
    clearSentEmails();
    expect((await sendWebhook('charge.success', fakePaystack.pay(payment.paymentRef!))).status).toBe(200);
    expect(sentEmails()).toHaveLength(0);
  });

  it('a second payment for a quote already paid, or the wrong amount, grants nothing more', async () => {
    const o = await org();
    const q = await sendFor(o);
    const first = await accept(o.admin, q.id);
    // The first checkout left open past the reuse window: a second one.
    await prisma.customPlanQuotePayment.update({ where: { id: first.body.data.paymentId }, data: { purchasedAt: new Date(Date.now() - 40 * 60 * 1000) } });
    const second = await accept(o.admin, q.id);
    expect(second.body.data).toMatchObject({ reused: false });
    await pay(second.body.data.paymentId);
    const { payment } = await pay(first.body.data.paymentId);
    expect(payment.status).toBe('UNDER_REVIEW');
    expect(await prisma.paymentLedgerEntry.count({ where: { tenantId: o.tenantId, type: 'PAYMENT_DUPLICATE' } })).toBe(1);
    expect(await prisma.customPlanQuote.findMany({ where: { id: q.id }, select: { status: true } })).toEqual([{ status: 'PAID' }]);
    const earlier = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: second.body.data.paymentId } });
    const dup = expectRefundEmail(await orgName(o), q.number, payment.paymentRef!, /was already paid, so this second payment granted nothing/);
    expect(dup.text).toContain(`Paid earlier: ${earlier.paymentRef}`);

    const o2 = await org();
    const q2 = await sendFor(o2);
    const r2 = await accept(o2.admin, q2.id);
    const { payment: wrong } = await pay(r2.body.data.paymentId, { amount: 100 });
    expect(wrong.status).toBe('UNDER_REVIEW');
    expect((await quoteRow(q2.id)).status).toBe('ACCEPTED');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o2.tenantId } })).customTierId).toBeNull();
  });

  it('a failed charge, the callback\'s reconcile and the stale sweep go through the same rules', async () => {
    const o = await org();
    const q = await sendFor(o);
    const r = await accept(o.admin, q.id);
    const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: r.body.data.paymentId } });
    expect((await sendWebhook('charge.failed', fakePaystack.fail(payment.paymentRef!))).status).toBe(200);
    expect((await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('FAILED');
    const failed = await request(app).post(`/api/custom-plan-quotes/payments/${payment.id}/reconcile`).set(as(o.admin));
    expect(failed.body.data).toEqual({ status: 'FAILED', quoteStatus: 'ACCEPTED', customTierEndsAt: null });

    // A new checkout, paid at Paystack, confirmed by the callback page.
    const r2 = await accept(o.admin, q.id);
    const p2 = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: r2.body.data.paymentId } });
    fakePaystack.pay(p2.paymentRef!);
    const other = await org();
    expect((await request(app).post(`/api/custom-plan-quotes/payments/${p2.id}/reconcile`).set(as(other.admin))).status).toBe(404);
    const rec = await request(app).post(`/api/custom-plan-quotes/payments/${p2.id}/reconcile`).set(as(o.admin));
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    const endsAt = (await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierEndsAt!;
    const confirmed = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: p2.id } });
    expect(endsAt.getTime()).toBe(addCalendarMonths(confirmed.confirmedAt!, 1).getTime());
    expect(rec.body.data).toEqual({ status: 'PAID', quoteStatus: 'PAID', customTierEndsAt: endsAt.toISOString() });

    // A stale pending checkout, paid but never notified: the sweep confirms it.
    const o3 = await org();
    const q3 = await sendFor(o3);
    const r3 = await accept(o3.admin, q3.id);
    const p3 = await prisma.customPlanQuotePayment.update({ where: { id: r3.body.data.paymentId }, data: { purchasedAt: new Date(Date.now() - 2 * DAY) } });
    fakePaystack.pay(p3.paymentRef!);
    expect((await paymentMaintenanceService.sweepStalePending({ tenantIds: [o3.tenantId] })).confirmed).toBe(1);
    expect((await quoteRow(q3.id)).status).toBe('PAID');
  });
});

describe('the custom tier\'s end date for the customer (customTierEndsAt)', () => {
  const mine = async (o: Org, id: string) => {
    const res = await request(app).get(`/api/custom-plan-quotes/${id}`).set(as(o.admin));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { status: string; customTierEndsAt: string | null };
  };
  const reconcile = async (o: Org, paymentId: string) => (await request(app).post(`/api/custom-plan-quotes/payments/${paymentId}/reconcile`).set(as(o.admin))).body.data;

  it('null until paid; then the tier\'s end, following the organisation\'s own end date', async () => {
    const o = await org();
    const q = await sendFor(o);
    expect(await mine(o, q.id)).toMatchObject({ status: 'SENT', customTierEndsAt: null });
    const res = await accept(o.admin, q.id);
    expect(await mine(o, q.id)).toMatchObject({ status: 'ACCEPTED', customTierEndsAt: null });
    const { payment } = await pay(res.body.data.paymentId);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    expect(tenant.customTierEndsAt!.getTime()).toBe(addCalendarMonths(payment.confirmedAt!, 1).getTime());
    expect(await mine(o, q.id)).toMatchObject({ status: 'PAID', customTierEndsAt: tenant.customTierEndsAt!.toISOString() });
    expect(await reconcile(o, payment.id)).toEqual({ status: 'PAID', quoteStatus: 'PAID', customTierEndsAt: tenant.customTierEndsAt!.toISOString() });

    // Extended (as Round 3's monthly invoice will): the new end shows.
    const later = addCalendarMonths(tenant.customTierEndsAt!, 1);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: later } });
    expect((await mine(o, q.id)).customTierEndsAt).toBe(later.toISOString());
    expect((await reconcile(o, payment.id)).customTierEndsAt).toBe(later.toISOString());

    // Replaced by a later quote's tier: the first shows its own paid month's end.
    const q2 = await sendFor(o, { finalCents: 90_000 });
    // A new quote for an organisation already on a custom tier: null until paid.
    expect(await mine(o, q2.id)).toMatchObject({ status: 'SENT', customTierEndsAt: null });
    const { payment: second } = await acceptAndPay(o, q2.id);
    const paidFirst = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect((await mine(o, q.id)).customTierEndsAt).toBe(paidFirst.periodEnd!.toISOString());
    const now2 = (await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierEndsAt!;
    expect(now2.getTime()).toBe(addCalendarMonths(second.confirmedAt!, 1).getTime());
    expect((await mine(o, q2.id)).customTierEndsAt).toBe(now2.toISOString());
  });

  it('null for a payment that applied nothing, and once refunded', async () => {
    const o = await org();
    const q = await sendFor(o);
    const first = await accept(o.admin, q.id);
    await prisma.customPlanQuotePayment.update({ where: { id: first.body.data.paymentId }, data: { purchasedAt: new Date(Date.now() - 40 * 60 * 1000) } });
    const second = await accept(o.admin, q.id);
    const { payment: paid } = await pay(second.body.data.paymentId);
    const { payment: dup } = await pay(first.body.data.paymentId);
    expect(dup.status).toBe('UNDER_REVIEW');
    expect(await reconcile(o, dup.id)).toEqual({ status: 'UNDER_REVIEW', quoteStatus: 'PAID', customTierEndsAt: null });
    expect((await mine(o, q.id)).customTierEndsAt).not.toBeNull();

    const refund = { id: `rf_${randomUUID()}`, transaction_reference: paid.paymentRef, amount: paid.amountCents, currency: 'ZAR' };
    expect((await sendWebhook('refund.processed', refund)).status).toBe(200);
    expect(await reconcile(o, paid.id)).toEqual({ status: 'REFUNDED', quoteStatus: 'PAID', customTierEndsAt: null });
    expect((await mine(o, q.id)).customTierEndsAt).toBeNull();
  });
});

describe('the custom tier: exactly a month, SMS held until replenished', () => {
  it('runs one calendar month from the payment (South African months), then the plan underneath', async () => {
    const o = await org();
    const q = await sendFor(o);
    const r = await accept(o.admin, q.id);
    const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: r.body.data.paymentId } });
    const data = fakePaystack.pay(payment.paymentRef!);
    // 31 January 12:00 SAST: the month ends on 28 February 12:00 SAST.
    const now = new Date('2027-01-31T10:00:00Z');
    expect((await withPaymentContext('webhook', data, (ctx) => customPlanQuotePaymentService.confirmWithinTransaction(ctx, payment.paymentRef!, now))).outcome).toBe('confirmed');
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    expect(tenant.customTierEndsAt!.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    const state = { ...tenant };
    expect(resolvePlanIdentity(state, new Date('2027-02-28T09:59:59.999Z')).kind).toBe('CUSTOM');
    // Round 3: then the grace period (5 days by default): still the plan,
    // unpaid, and the plan underneath once it ends.
    expect(tenant.customTierGraceEndsAt!.toISOString()).toBe('2027-03-05T10:00:00.000Z');
    expect(resolvePlanIdentity(state, new Date('2027-03-05T09:59:59.999Z')).kind).toBe('CUSTOM');
    expect(resolvePlanIdentity(state, new Date('2027-03-05T10:00:00.000Z'))).toMatchObject({ kind: 'STANDARD', tier: 'FREE' });
    expect(resolveCreditPeriod({ ...state, createdAt: tenant.createdAt }, new Date('2027-02-10T00:00:00Z')).start.toISOString()).toBe(now.toISOString());
  });

  it('with SMS: the request is PROCESSING and the plan SMS held until marked replenished', async () => {
    const o = await org();
    const q = await sendFor(o);
    const { payment } = await acceptAndPay(o, q.id);
    const fulfilment = await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { customPlanPaymentId: payment.id } });
    expect(fulfilment).toMatchObject({
      kind: 'CUSTOM_PLAN', status: 'PROCESSING', smsInvolved: true, smsQuantity: 300, periodStart: payment.periodStart,
      sourceKey: `custom-plan:${payment.id}`, boughtById: o.admin.id, amountCents: 150_000,
    });
    expect(sentEmails().some((e) => e.subject.startsWith('SMS to replenish') && e.text.includes(`Custom plan ${q.number}`))).toBe(true);
    const sms = async () => (await request(app).get('/api/credits').set(as(o.admin))).body.data.sms;
    expect(await sms()).toMatchObject({ planOnHold: true, available: 0 });
    // Everything else applies at once.
    expect((await resolveTenantPlan(await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } }))).values.maxSeats).toBe(2);

    const marked = await request(app).post(`/api/admin/fulfilment-requests/${fulfilment.id}/mark-replenished`).set(as(superAdmin)).send({});
    expect(marked.status).toBe(200);
    expect(await sms()).toMatchObject({ planOnHold: false, available: 300 });
  });

  it('without SMS: AUTO_APPROVED', async () => {
    const o = await org();
    const q = await sendFor(o, { features: ['emailEnabled'], limits: { maxSeats: 2 } });
    const { payment } = await acceptAndPay(o, q.id);
    expect(await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { customPlanPaymentId: payment.id } })).toMatchObject({ status: 'AUTO_APPROVED', smsInvolved: false });
  });

  it('a full refund ends the custom tier now and cancels the held request', async () => {
    const o = await org();
    const q = await sendFor(o);
    const { payment } = await acceptAndPay(o, q.id);
    const refund = { id: `rf_${randomUUID()}`, transaction_reference: payment.paymentRef, amount: payment.amountCents, currency: 'ZAR' };
    expect((await sendWebhook('refund.processed', refund)).status).toBe(200);
    expect((await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('REFUNDED');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } })).customTierId).toBeNull();
    expect((await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { customPlanPaymentId: payment.id } })).status).toBe('CANCELLED');
    const row = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { tenantId: o.tenantId, type: 'REFUND_ISSUED' } });
    expect(row.payload).toMatchObject({ effect: 'CUSTOM_PLAN_ENDED' });
  });
});
