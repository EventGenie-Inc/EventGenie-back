import { randomUUID } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures, TRIAL_VALUES } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { fakePaystack, type FakeSubscription } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import {
  createPaymentsTenant,
  cleanupPayments,
  usePlanCodes,
  installAuth,
  trackedReferences,
  headersFor as paymentsHeadersFor,
  type PaymentsTenant,
} from '../payments/payments-fixtures.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { messageCreditService } from '../../src/modules/message-credit/message-credit.service.js';
import { resolveCreditPeriod } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { fulfilmentRequestService } from '../../src/modules/fulfilment-request/fulfilment-request.service.js';
import { buildFulfilmentRequestEmail } from '../../src/modules/fulfilment-request/fulfilment-request-email.util.js';
import { buildCustomTierRequestEmail } from '../../src/modules/custom-tier/custom-tier-email.util.js';
import { buildVendorRestoreRequestEmail } from '../../src/modules/vendor/vendor-restore-email.util.js';
import { buildPaymentAlertEmail, paymentAlertService } from '../../src/modules/payment-alert/payment-alert.service.js';
import { parseAdminEmails, logAdminEmailConfig, resetAdminEmailWarnings } from '../../src/shared/messaging/admin-recipients.util.js';
import { SUBSCRIPTION_PRICES_CENTS } from '../../src/modules/subscription/subscription-plans.config.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 7b: SMS FULFILMENT REQUESTS, and admin emails copied to
//  ADMIN_CC_EMAILS (ticket 17, EG-72)
//
//  - a credit purchase with no SMS: AUTO_APPROVED, credited, emailed,
//    recorded;
//  - with SMS: PROCESSING, its SMS shown as processing and not usable, the
//    rest usable, emailed;
//  - mark-replenished: releases once, audited, super admin only;
//  - a subscribe and an upgrade hold that period's plan SMS until
//    fulfilled; the next period's refill isn't held;
//  - renewals and downgrades create no request;
//  - a refund cancels and removes the pending SMS;
//  - every admin notification goes to ADMIN_EMAIL with ADMIN_CC_EMAILS in
//    CC, alone when it is empty; a malformed address is skipped.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const extraUsers: string[] = [];

type TierValues = { [K in keyof typeof TRIAL_VALUES]?: number | boolean | null };
type TierOverrides = Parameters<typeof createCustomTier>[0];

interface Org {
  tenantId: string;
  admin: Actor;
}

type Sent = ReturnType<typeof sentEmails>[number] & { cc?: string[] };
const sent = (): Sent[] => sentEmails() as Sent[];
const ADMIN = 'admin@e-velope.co.za';

// An organisation on its own custom tier: no plan SMS or emails, so every
// credit used is bought.
const org = async (values: TierValues = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id } });
  const tier = await createCustomTier({
    smsEnabled: true, maxSmsPerMonth: 0, emailCredits: 0, maxSeats: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null, ...values,
  } as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, admin };
};

let phoneCounter = 0;
const nextMobile = () => `+278266${String(70000 + ++phoneCounter).padStart(5, '0')}`;

const eventFor = async (o: Org, opts: { emails?: number; phones?: number }) => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  const guests: { guestId: string }[] = [];
  const add = async (email: string | null, phone: string | null) => {
    const { guest } = await guestRepository.createWithInvite(event.id, o.admin.id, {
      firstName: 'Guest', surname: `${guests.length}`, email, phoneNumber: phone, eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    guests.push({ guestId: guest.id });
  };
  for (let i = 0; i < (opts.emails ?? 0); i++) await add(`r7b-${randomUUID()}@test.invalid`, null);
  for (let i = 0; i < (opts.phones ?? 0); i++) await add(null, nextMobile());
  return { eventId: event.id, guestIds: guests.map((g) => g.guestId) };
};

const send = (o: Org, eventId: string, guestIds: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/send`).set(headersFor(o.admin)).send({ guestIds });
const balance = (actor: Actor) => request(app).get('/api/credits').set(headersFor(actor));

const buy = async (o: Org, body: object) => {
  const res = await request(app).post('/api/credits/purchase').set(headersFor(o.admin)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
  const data = fakePaystack.pay(purchase.paymentRef!);
  expect((await sendWebhook('charge.success', data)).status).toBe(200);
  const fulfilment = await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { creditPurchaseId: purchase.id } });
  return { purchase, data, fulfilment };
};

const markReplenished = (actor: Actor, id: string, body: object = {}) =>
  request(app).post(`/api/admin/fulfilment-requests/${id}/mark-replenished`).set(headersFor(actor)).send(body);

const requestsOf = (tenantId: string) => prisma.fulfilmentRequest.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
const fulfilmentEmails = () => sent().filter((e) => /^(SMS to replenish|Credits purchase recorded|Plan (subscribe|upgrade) recorded):/.test(e.subject));

let superAdmin: Actor;

beforeAll(async () => {
  acceptAllEmails();
  await prisma.creditPriceSettings.deleteMany({});
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUsers.push(superAdmin.id);
});

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
  fakeSms.reset();
  resetAdminEmailWarnings();
});

afterEach(() => {
  acceptAllEmails();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: { in: extraUsers } } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 180_000);

// ─────────────────────────────────────────

describe('the migration', () => {
  it('is additive: two enums, a table, a nullable link and a held flag defaulting to false', () => {
    const sql = readFileSync('prisma/migrations/20261217085100_ticket_14_round_7b_sms_fulfilment/migration.sql', 'utf8');
    const statements = sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|INSERT|UPDATE)\b|\b(DROP COLUMN|DROP TABLE|RENAME|ALTER COLUMN)\b/i);
    expect(sql).toContain('ADD COLUMN     "held" BOOLEAN NOT NULL DEFAULT false');
  });
});

describe('a credit purchase', () => {
  it('with no SMS: AUTO_APPROVED, credited at once, recorded and emailed to the admin address', async () => {
    const o = await org();
    const { purchase, fulfilment } = await buy(o, { email: 100 });
    expect(fulfilment).toMatchObject({
      tenantId: o.tenantId, kind: 'CREDIT_PURCHASE', status: 'AUTO_APPROVED', boughtById: o.admin.id, smsInvolved: false, smsQuantity: null,
      amountCents: purchase.amountCents, paymentRef: purchase.paymentRef, sourceKey: `credits:${purchase.id}`,
    });
    expect(fulfilment.items).toEqual([{ creditType: 'EMAIL', quantity: 100, guests: null }]);
    expect((await prisma.messageCreditLot.findMany({ where: { tenantId: o.tenantId } })).map((l) => [l.held, l.fulfilmentRequestId])).toEqual([[false, fulfilment.id]]);
    expect((await balance(o.admin)).body.data.email).toMatchObject({ bought: 100, available: 100 });

    const [email] = fulfilmentEmails();
    expect(fulfilmentEmails()).toHaveLength(1);
    const org_ = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    expect(email).toMatchObject({ to: ADMIN, subject: `Credits purchase recorded: ${org_.name}` });
    expect(email!.cc).toBeUndefined();
    expect(email!.text).toContain('Bought: 100 emails');
    expect(email!.text).toContain('Amount: R20.00');
    expect(email!.text).toContain('Status: Auto-approved');
    expect(email!.text).toContain(`/admin/tenants/${o.tenantId}`);
  });

  it('with SMS: PROCESSING, the SMS shown as processing and never usable, the rest usable at once, emailed', async () => {
    const o = await org();
    const { fulfilment } = await buy(o, { sms: 30, email: 100 });
    expect(fulfilment).toMatchObject({ status: 'PROCESSING', smsInvolved: true, smsQuantity: 30 });
    const lots = await prisma.messageCreditLot.findMany({ where: { tenantId: o.tenantId }, orderBy: { creditType: 'asc' } });
    expect(lots.map((l) => `${l.creditType}:${l.held}`)).toEqual(['EMAIL:false', 'SMS:true']);

    const b = (await balance(o.admin)).body.data;
    expect(b.sms).toMatchObject({ bought: 0, available: 0, processing: 30, planOnHold: false });
    expect(b.email).toMatchObject({ bought: 100, available: 100 });
    expect(JSON.stringify(b)).not.toMatch(/replenish|manual|by hand/i);

    // A text can't use it; an email can.
    const ev = await eventFor(o, { emails: 1, phones: 1 });
    const texted = await send(o, ev.eventId, [ev.guestIds[1]!]);
    expect(texted.status).toBe(403);
    expect(texted.body.details.shortages[0]).toMatchObject({ type: 'SMS', processing: true });
    expect(texted.body.message).toContain('more are processing');
    expect(texted.body.message).not.toMatch(/replenish|manual/i);
    expect((await send(o, ev.eventId, [ev.guestIds[0]!])).status).toBe(200);

    const org_ = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    const [email] = fulfilmentEmails();
    expect(email).toMatchObject({ to: ADMIN, subject: `SMS to replenish: ${org_.name}` });
    expect(email!.text).toContain('Bought: 30 SMS, 100 emails');
    expect(email!.text).toContain('Status: Processing');
  });

  it('the webhook sent twice makes one request and one email', async () => {
    const o = await org();
    const { data } = await buy(o, { sms: 30 });
    await sendWebhook('charge.success', { ...data, redelivered: true });
    expect(await requestsOf(o.tenantId)).toHaveLength(1);
    expect(fulfilmentEmails()).toHaveLength(1);
  });
});

describe('mark as replenished', () => {
  it('releases the SMS once, audited; only a super admin', async () => {
    const o = await org();
    const { fulfilment } = await buy(o, { sms: 30 });
    const eventAdmin = await createActor('EVENT_ADMIN', o.tenantId);

    for (const actor of [o.admin, eventAdmin]) {
      expect((await markReplenished(actor, fulfilment.id)).status).toBe(404);
    }
    expect((await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { id: fulfilment.id } })).status).toBe('PROCESSING');

    const first = await markReplenished(superAdmin, fulfilment.id, { note: 'Bought 30 from SMSPortal' });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ alreadyFulfilled: false, request: { status: 'FULFILLED', note: 'Bought 30 from SMSPortal', fulfilledBy: { id: superAdmin.id } } });
    const second = await markReplenished(superAdmin, fulfilment.id);
    expect(second.body.data).toMatchObject({ alreadyFulfilled: true, request: { status: 'FULFILLED', note: 'Bought 30 from SMSPortal' } });

    const audits = await prisma.adminAuditEntry.findMany({ where: { action: 'FULFILMENT_REQUEST_FULFILLED', tenantId: o.tenantId } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: superAdmin.id, details: { requestId: fulfilment.id, smsQuantity: 30, lotsReleased: 1 } });

    expect((await balance(o.admin)).body.data.sms).toMatchObject({ bought: 30, available: 30, processing: 0 });
    const ev = await eventFor(o, { phones: 1 });
    expect((await send(o, ev.eventId, ev.guestIds)).status).toBe(200);
  });

  it('two at once release once', async () => {
    const o = await org();
    const { fulfilment } = await buy(o, { sms: 30 });
    const results = await Promise.all([markReplenished(superAdmin, fulfilment.id), markReplenished(superAdmin, fulfilment.id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.body.data.alreadyFulfilled).sort()).toEqual([false, true]);
    expect(await prisma.adminAuditEntry.count({ where: { action: 'FULFILMENT_REQUEST_FULFILLED', tenantId: o.tenantId } })).toBe(1);
  });

  it('an auto-approved, cancelled or unknown request is refused', async () => {
    const o = await org();
    const { fulfilment } = await buy(o, { email: 100 });
    const res = await markReplenished(superAdmin, fulfilment.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('FULFILMENT_NOT_PROCESSING');
    expect((await markReplenished(superAdmin, 'nope')).status).toBe(404);
    expect((await markReplenished(superAdmin, fulfilment.id, { note: 5 })).status).toBe(422);
  });

  it('the lists: an organisation\'s newest first with a status filter, every PROCESSING one with a count, the dashboard\'s number', async () => {
    const o = await org();
    const a = await buy(o, { email: 100 });
    const b = await buy(o, { sms: 30 });
    const list = await request(app).get(`/api/admin/tenants/${o.tenantId}/fulfilment-requests`).set(headersFor(superAdmin));
    expect(list.status).toBe(200);
    expect(list.body.data.map((r: { id: string }) => r.id)).toEqual([b.fulfilment.id, a.fulfilment.id]);
    expect(list.body.data[0]).toMatchObject({ tenantName: expect.any(String), description: '30 SMS', boughtBy: { id: o.admin.id }, status: 'PROCESSING' });
    const filtered = await request(app).get(`/api/admin/tenants/${o.tenantId}/fulfilment-requests?status=AUTO_APPROVED`).set(headersFor(superAdmin));
    expect(filtered.body.data.map((r: { id: string }) => r.id)).toEqual([a.fulfilment.id]);
    expect((await request(app).get(`/api/admin/tenants/${o.tenantId}/fulfilment-requests?status=NOPE`).set(headersFor(superAdmin))).status).toBe(422);

    const processing = await request(app).get('/api/admin/fulfilment-requests/processing').set(headersFor(superAdmin));
    expect(processing.status).toBe(200);
    const ids = processing.body.data.items.map((r: { id: string }) => r.id);
    expect(ids).toContain(b.fulfilment.id);
    expect(ids).not.toContain(a.fulfilment.id);
    expect(processing.body.data.count).toBe(await prisma.fulfilmentRequest.count({ where: { status: 'PROCESSING' } }));
    const stats = await request(app).get('/api/admin/stats').set(headersFor(superAdmin));
    expect(stats.body.data.fulfilment).toEqual({ processing: processing.body.data.count });

    for (const path of ['/api/admin/fulfilment-requests/processing', `/api/admin/tenants/${o.tenantId}/fulfilment-requests`]) {
      expect((await request(app).get(path).set(headersFor(o.admin))).status).toBe(404);
    }
  });
});

describe('a refund or lost chargeback', () => {
  it('of a PROCESSING purchase: CANCELLED and the pending SMS removed; the rest goes by Round 7\'s rule', async () => {
    const o = await org();
    const { purchase, data, fulfilment } = await buy(o, { sms: 30, email: 100 });
    const ev = await eventFor(o, { emails: 2 });
    expect((await send(o, ev.eventId, ev.guestIds)).status).toBe(200);
    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: purchase.paymentRef, amount: purchase.amountCents, currency: 'ZAR' });

    expect(await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { id: fulfilment.id } })).toMatchObject({ status: 'CANCELLED', cancelledAt: expect.any(Date) });
    const lots = await prisma.messageCreditLot.findMany({ where: { tenantId: o.tenantId }, orderBy: { creditType: 'asc' } });
    expect(lots.map((l) => `${l.creditType}:${l.removedQuantity}:${l.usedAtRemoval}`)).toEqual(['EMAIL:98:2', 'SMS:30:0']);
    expect((await balance(o.admin)).body.data.sms).toMatchObject({ bought: 0, processing: 0 });
    expect((await markReplenished(superAdmin, fulfilment.id)).status).toBe(409);
    expect(data).toBeDefined();
  });

  it('of a FULFILLED purchase: it stays FULFILLED; the unused SMS goes as in Round 7', async () => {
    const o = await org();
    const { purchase, fulfilment } = await buy(o, { sms: 30 });
    expect((await markReplenished(superAdmin, fulfilment.id)).status).toBe(200);
    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: purchase.paymentRef, amount: purchase.amountCents, currency: 'ZAR' });
    expect((await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { id: fulfilment.id } })).status).toBe('FULFILLED');
    expect((await prisma.messageCreditLot.findFirstOrThrow({ where: { tenantId: o.tenantId } })).removedQuantity).toBe(30);
  });
});

// ─────────────────────────────────────────
//  Plans: the real subscribe and upgrade flows (payments fixtures).
// ─────────────────────────────────────────

describe('a plan subscribe or upgrade', () => {
  const PLAN_SMS = { CELEBRATE: 50, ELEVATE: 200 } as const;
  let restoreTiers: () => Promise<void>;
  let t: PaymentsTenant;

  beforeAll(async () => {
    restoreTiers = await saveTierConfigs(['CELEBRATE', 'ELEVATE']);
    await writeTierConfig('CELEBRATE', { smsEnabled: true, maxSmsPerMonth: PLAN_SMS.CELEBRATE });
    await writeTierConfig('ELEVATE', { smsEnabled: true, maxSmsPerMonth: PLAN_SMS.ELEVATE });
  });
  afterAll(async () => {
    await restoreTiers();
  });
  beforeEach(async () => {
    installAuth();
    usePlanCodes();
    t = await createPaymentsTenant();
  }, 60_000);
  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanupPayments();
  }, 120_000);

  const api = () => ({
    subscribe: (tier: string, period: string) => request(app).post('/api/subscriptions/subscribe').set(paymentsHeadersFor(t.admin)).send({ tier, period }),
    changeTier: (tier: string, period: string) => request(app).put('/api/subscriptions/change-tier').set(paymentsHeadersFor(t.admin)).send({ tier, period }),
  });

  const subscribe = async (tier = 'CELEBRATE', period = 'MONTHLY'): Promise<{ reference: string; sub: FakeSubscription }> => {
    const res = await api().subscribe(tier, period);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const reference = (res.body.data.authorizationUrl as string).split('/').pop()!;
    trackedReferences.push(reference);
    await sendWebhook('charge.success', fakePaystack.pay(reference));
    const sub = fakePaystack.subscriptionFor(t.email).at(-1)!;
    await sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(sub));
    return { reference, sub };
  };

  const upgrade = async (tier: string, period: string): Promise<FakeSubscription> => {
    const res = await api().changeTier(tier, period);
    expect(res.body.data, JSON.stringify(res.body)).toEqual({ outcome: 'accepted' });
    const created = fakePaystack.subscriptions.get([...fakePaystack.subscriptions.keys()].at(-1)!)!;
    await sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(created));
    return created;
  };

  const smsReserve = (now?: Date) =>
    prisma.$transaction((tx) =>
      messageCreditService.reserve(tx, {
        tenantId: t.tenantId,
        eventId: t.eventId,
        reason: 'INVITATION',
        charges: [{ channel: 'SMS', guestId: null, inviteId: null, emailSendItemId: null }],
        ...(now && { now }),
      })
    );

  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      return err as { statusCode: number; code: string; details: { shortages: { processing?: boolean }[] } };
    }
    throw new Error('expected a refusal');
  };

  it('a subscribe holds that period\'s plan SMS until fulfilled; bought SMS already owned stays usable', async () => {
    await subscribe();
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    expect(tenant.subscriptionTier).toBe('CELEBRATE');
    const [req] = await requestsOf(t.tenantId);
    expect(await requestsOf(t.tenantId)).toHaveLength(1);
    expect(req).toMatchObject({
      kind: 'PLAN_SUBSCRIBE', status: 'PROCESSING', planTier: 'CELEBRATE', planPeriod: 'MONTHLY', smsInvolved: true, smsQuantity: PLAN_SMS.CELEBRATE,
      boughtById: t.admin.id, amountCents: SUBSCRIPTION_PRICES_CENTS.CELEBRATE.MONTHLY, periodStart: resolveCreditPeriod(tenant).start,
    });
    expect(req!.items).toEqual([{ plan: { tier: 'CELEBRATE', period: 'MONTHLY', smsAllowance: PLAN_SMS.CELEBRATE, smsEnabled: true } }]);

    let b = await messageCreditService.getBalance(t.tenantId);
    expect(b.sms).toMatchObject({ planOnHold: true, processing: PLAN_SMS.CELEBRATE, planAllowance: PLAN_SMS.CELEBRATE, planRemaining: 0, available: 0, unlimited: false });
    const refused = await refusal(smsReserve());
    expect(refused).toMatchObject({ statusCode: 403, code: 'CREDITS_INSUFFICIENT' });
    expect(refused.details.shortages[0]).toMatchObject({ processing: true });

    // Bought SMS the organisation already had: still usable.
    const purchase = await prisma.creditPurchase.create({ data: { tenantId: t.tenantId, amountCents: 0, lines: [], status: 'PAID', paymentRef: `cred_test_${randomUUID()}` } });
    await prisma.messageCreditLot.create({ data: { tenantId: t.tenantId, purchaseId: purchase.id, creditType: 'SMS', quantity: 1 } });
    await smsReserve();
    expect((await prisma.messageCreditUse.findFirstOrThrow({ where: { tenantId: t.tenantId } })).pool).toBe('BOUGHT');

    const email = fulfilmentEmails().find((e) => e.subject.startsWith('SMS to replenish'));
    expect(email?.text).toContain('Bought: Celebrate (monthly), with 50 SMS a period');

    await fulfilmentRequestService.markReplenished(req!.id, superAdmin.id, {});
    b = await messageCreditService.getBalance(t.tenantId);
    expect(b.sms).toMatchObject({ planOnHold: false, processing: 0, planRemaining: PLAN_SMS.CELEBRATE, available: PLAN_SMS.CELEBRATE });
    await smsReserve();
    expect((await prisma.messageCreditUse.findMany({ where: { tenantId: t.tenantId }, orderBy: { createdAt: 'asc' } })).map((u) => u.pool)).toEqual(['BOUGHT', 'PLAN']);
  }, 60_000);

  it('the next period\'s refill is not held', async () => {
    await subscribe();
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    const next = new Date(resolveCreditPeriod(tenant).end.getTime() + 60 * 60 * 1000);
    expect((await messageCreditService.getBalance(t.tenantId)).sms.planOnHold).toBe(true);
    expect((await messageCreditService.getBalance(t.tenantId, next)).sms).toMatchObject({ planOnHold: false, planRemaining: PLAN_SMS.CELEBRATE });
    await smsReserve(next);
    expect((await requestsOf(t.tenantId))[0]!.status).toBe('PROCESSING');
  }, 60_000);

  it('an upgrade holds the new plan\'s SMS for this period until fulfilled', async () => {
    await subscribe();
    const [first] = await requestsOf(t.tenantId);
    await fulfilmentRequestService.markReplenished(first!.id, superAdmin.id, {});
    expect((await messageCreditService.getBalance(t.tenantId)).sms.planOnHold).toBe(false);

    await upgrade('ELEVATE', 'MONTHLY');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).subscriptionTier).toBe('ELEVATE');
    const requests = await requestsOf(t.tenantId);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ kind: 'PLAN_UPGRADE', status: 'PROCESSING', planTier: 'ELEVATE', smsQuantity: PLAN_SMS.ELEVATE, boughtById: t.admin.id });
    expect((await messageCreditService.getBalance(t.tenantId)).sms).toMatchObject({ planOnHold: true, processing: PLAN_SMS.ELEVATE, available: 0 });
    await refusal(smsReserve());

    await fulfilmentRequestService.markReplenished(requests[1]!.id, superAdmin.id, {});
    await smsReserve();
  }, 60_000);

  it('a renewal and a downgrade create no request', async () => {
    const { sub } = await subscribe('ELEVATE', 'MONTHLY');
    expect(await requestsOf(t.tenantId)).toHaveLength(1);
    // A renewal: Paystack's own charge on the subscription.
    sub.next_payment_date = new Date(Date.now() + 40 * 24 * 3600_000).toISOString();
    const renewal = fakePaystack.addTransaction({ amount: SUBSCRIPTION_PRICES_CENTS.ELEVATE.MONTHLY, email: t.email, plan: sub.plan_code });
    expect((await sendWebhook('charge.success', fakePaystack.webhookDataFor(renewal.reference))).status).toBe(200);
    expect(await requestsOf(t.tenantId)).toHaveLength(1);
    // A downgrade, scheduled for the period's end.
    const down = await api().changeTier('CELEBRATE', 'MONTHLY');
    expect(down.body.data.outcome).toBe('scheduled');
    expect(await requestsOf(t.tenantId)).toHaveLength(1);
  }, 60_000);

  it('a plan without SMS is AUTO_APPROVED and holds nothing', async () => {
    const restore = await saveTierConfigs(['CELEBRATE']);
    try {
      await writeTierConfig('CELEBRATE', { smsEnabled: false, maxSmsPerMonth: PLAN_SMS.CELEBRATE });
      await subscribe();
      expect(await requestsOf(t.tenantId)).toEqual([expect.objectContaining({ kind: 'PLAN_SUBSCRIBE', status: 'AUTO_APPROVED', smsInvolved: false })]);
      expect((await messageCreditService.getBalance(t.tenantId)).sms.planOnHold).toBe(false);
      expect(fulfilmentEmails().map((e) => e.subject)).toEqual([expect.stringMatching(/^Plan subscribe recorded: /)]);
    } finally {
      await restore();
    }
  }, 60_000);

  it('a refund of the subscription cancels its PROCESSING request', async () => {
    const { reference } = await subscribe();
    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: reference, amount: SUBSCRIPTION_PRICES_CENTS.CELEBRATE.MONTHLY, currency: 'ZAR' });
    expect((await requestsOf(t.tenantId))[0]).toMatchObject({ status: 'CANCELLED', cancelledAt: expect.any(Date) });
  }, 60_000);
});

// ─────────────────────────────────────────

describe('admin emails: ADMIN_EMAIL, with ADMIN_CC_EMAILS in CC', () => {
  const customPlan = () =>
    buildCustomTierRequestEmail({ organisationName: 'Org', needs: 'More', expectedEvents: 1, expectedGuests: 2, contactName: 'C', contactEmail: 'c@test.invalid', contactPhone: null });
  const restoreRequest = () =>
    buildVendorRestoreRequestEmail({ organisationName: 'Org', spaceName: 'Space', requesterName: 'R', requesterEmail: 'r@test.invalid', message: null });
  const alert = () => buildPaymentAlertEmail({ kind: 'REFUND', subject: 'S', lines: ['L'] });
  const fulfilment = () =>
    buildFulfilmentRequestEmail({ tenantId: 't1', organisationName: 'Org', kind: 'CREDIT_PURCHASE', status: 'PROCESSING', description: '30 SMS', amountCents: 4500, currency: 'ZAR', paymentRef: 'r', boughtBy: null });
  const builders = { customPlan, restoreRequest, alert, fulfilment };

  it('every admin email carries the CC; a malformed address is left out and logged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('ADMIN_CC_EMAILS', ' levy@test.invalid, not-an-address ,ops@test.invalid,levy@test.invalid,ADMIN@e-velope.co.za');
    for (const [name, build] of Object.entries(builders)) {
      expect(build(), name).toMatchObject({ to: ADMIN, cc: ['levy@test.invalid', 'ops@test.invalid'] });
    }
    expect(warn.mock.calls.flat().join('\n')).toContain('"not-an-address" is not a valid email address');
  });

  it('with ADMIN_CC_EMAILS empty, ADMIN_EMAIL alone', () => {
    vi.stubEnv('ADMIN_CC_EMAILS', '');
    for (const [name, build] of Object.entries(builders)) {
      const email = build()!;
      expect(email.to, name).toBe(ADMIN);
      expect(email, name).not.toHaveProperty('cc');
    }
  });

  it('the address comes from the environment, never code; none set: nothing sent, logged, nothing thrown', async () => {
    vi.stubEnv('ADMIN_EMAIL', 'levy@elsewhere.test');
    expect(alert()!.to).toBe('levy@elsewhere.test');
    const error = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('ADMIN_EMAIL', 'broken');
    vi.stubEnv('PAYMENTS_ALERT_EMAIL', '');
    for (const build of Object.values(builders)) expect(build()).toBeNull();
    clearSentEmails();
    expect(await paymentAlertService.send({ kind: 'REFUND', subject: 'S', lines: ['L'] })).toBe(false);
    expect(sent()).toHaveLength(0);
    expect(error.mock.calls.flat().join('\n')).toMatch(/"broken" is not a valid email address[\s\S]*cannot be sent/);
    // The older PAYMENTS_ALERT_EMAIL, when it is all there is.
    vi.stubEnv('PAYMENTS_ALERT_EMAIL', 'alerts@test.invalid');
    expect(alert()!.to).toBe('alerts@test.invalid');
  });

  it('start-up logs what is malformed, never throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('ADMIN_CC_EMAILS', 'x@@y');
    expect(() => logAdminEmailConfig()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ADMIN_CC_EMAILS: "x@@y"'));
    expect(parseAdminEmails({ ADMIN_EMAIL: 'a@test.invalid', ADMIN_CC_EMAILS: 'b@test.invalid,,c@test.invalid' })).toMatchObject({ to: 'a@test.invalid', cc: ['b@test.invalid', 'c@test.invalid'], skipped: [] });
  });

  it('through the real send: a purchase\'s fulfilment email reaches Resend with the CC', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'levy@test.invalid');
    const o = await org();
    await buy(o, { sms: 30 });
    expect(fulfilmentEmails()).toEqual([expect.objectContaining({ to: ADMIN, cc: ['levy@test.invalid'] })]);
  });

  it('no admin address is written in code: every admin email goes through admin-recipients.util.ts', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path.replace(/\\/g, '/'));
      }
    };
    walk('src');
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/to:\s*LAUNCH_CONTACT_EMAIL/);
      if (!file.endsWith('admin-recipients.util.ts')) expect(text, file).not.toContain('PAYMENTS_ALERT_EMAIL');
    }
    const users = files.filter((f) => readFileSync(f, 'utf8').includes('admin-recipients.util.js')).map((f) => f.replace(/^src\//, ''));
    expect(users.sort()).toEqual(
      [
        'modules/custom-tier/custom-tier-email.util.ts',
        'modules/fulfilment-request/fulfilment-request-email.util.ts',
        'modules/payment-account/payment-account-emails.ts',
        'modules/payment-alert/payment-alert.service.ts',
        'modules/ticket-order/ticket-order-emails.ts',
        'modules/vendor/vendor-restore-email.util.ts',
        'server.ts',
      ].sort()
    );
  });
});
