import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type SubscriptionTier } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { onceOffService, planOnceOff } from '../../src/modules/once-off/once-off.service.js';
import { withPaymentContext } from '../../src/modules/payment-webhook/payment-context.util.js';
import { resolvePlanIdentity, resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { resolveCreditPeriod, creditPeriodFrom, type CreditPeriodTenant } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { resolveEventEntitlement } from '../../src/modules/event-pass/event-entitlement.util.js';
import { seatLockoutService } from '../../src/modules/user/seat-lockout.service.js';
import { paymentMaintenanceService } from '../../src/modules/payment-reconciliation/payment-maintenance.service.js';
import { subscriptionService } from '../../src/modules/subscription/subscription.service.js';
import { ONCE_OFF_PRICES_CENTS } from '../../src/modules/subscription/subscription-plans.config.js';
import { expectSafeToRepeat } from '../payments/safe-to-repeat.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 8, Part D: ONCE-OFF PLANS (they replace Event Passes)
//
//  - buying gives the tier's limits for 30 days, then the plan again;
//  - extend (same tier), replace (higher), refused (lower, or not above
//    the paid subscription, or on a custom tier); decided again at payment;
//  - the plan is the higher of the subscription and the once-off; custom
//    tiers still come first;
//  - credits: 30-day periods from the purchase, the plan's own periods
//    after; bought credits untouched;
//  - the end (the hourly job) pauses the team and emails the creator once;
//  - the webhook twice grants once; the confirmation waits for the
//    organisation's lock;
//  - a fulfilment request with the plan SMS held;
//  - new Event Passes and SMS bundles refused; active passes keep working;
//  - a refund ends the once-off and cancels its request.
// ─────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
const extraUsers: string[] = [];
let restoreTiers: () => Promise<void>;
let superAdmin: Actor;

interface Org {
  tenantId: string;
  admin: Actor;
  team: Actor[];
}

// An organisation on `tier` (a paid one with a period running), its admin
// recorded as the creator, and `team` event admins.
const org = async ({ tier = 'FREE', team = 0 }: { tier?: SubscriptionTier; team?: number } = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({
    where: { id: tenant.id },
    data: {
      creatorUserId: admin.id,
      subscriptionTier: tier,
      subscriptionCurrentPeriodEnd: tier === 'FREE' ? null : new Date(Date.now() + 20 * DAY),
    },
  });
  const members: Actor[] = [];
  for (let i = 0; i < team; i++) members.push(await createActor('EVENT_ADMIN', tenant.id));
  return { tenantId: tenant.id, admin, team: members };
};

const tenantOf = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });

const startCheckout = (o: Org, tier: string, actor: Actor = o.admin) =>
  request(app).post('/api/once-offs/purchase').set(headersFor(actor)).send({ tier });

const pay = async (purchaseId: string) => {
  const purchase = await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: purchaseId } });
  const data = fakePaystack.pay(purchase.paymentRef!);
  expect((await sendWebhook('charge.success', data)).status).toBe(200);
  return { data, purchase: await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: purchaseId } }) };
};

const buy = async (o: Org, tier: string) => {
  const res = await startCheckout(o, tier);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return pay(res.body.data.purchaseId as string);
};

const quote = (o: Org, tier: string) => request(app).post('/api/once-offs/quote').set(headersFor(o.admin)).send({ tier });
const lockedAtOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).lockedAt;
const pausedEmails = () => sentEmails().filter((e) => e.subject.startsWith('Your team was paused'));

beforeAll(async () => {
  acceptAllEmails();
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUsers.push(superAdmin.id);
});

beforeEach(async () => {
  installFirebaseMock();
  clearSentEmails();
  restoreTiers = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { maxSeats: 1, maxEvents: 1, smsEnabled: false, maxSmsPerMonth: 0 });
  await writeTierConfig('SPARK', { maxSeats: 2, maxEvents: 2, smsEnabled: false, maxSmsPerMonth: 0 });
  await writeTierConfig('CELEBRATE', { maxSeats: 5, maxEvents: 5, smsEnabled: false, maxSmsPerMonth: 0 });
  await writeTierConfig('ELEVATE', { maxSeats: null, maxEvents: 20, smsEnabled: true, maxSmsPerMonth: 100 });
}, 60_000);

afterEach(async () => {
  acceptAllEmails();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await restoreTiers();
}, 60_000);

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: { in: extraUsers } } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await prisma.eventPassPurchase.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.eventPass.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.messageCreditLot.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 180_000);

// ─────────────────────────────────────────

describe('the migration and the public prices', () => {
  it('is additive: new enum values, a table, nullable columns', () => {
    const sql = readFileSync('prisma/migrations/20261217170000_ticket_14_round_8_once_offs/migration.sql', 'utf8');
    const statements = sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|INSERT|UPDATE)\b|\b(DROP COLUMN|DROP TABLE|RENAME|ALTER COLUMN)\b/i);
    expect(sql).toContain('CREATE TABLE "OnceOffPurchase"');
  });

  it('GET /api/config/plans gives each paid tier its once-off price, next to the subscription prices', async () => {
    const res = await request(app).get('/api/config/plans');
    expect(res.status).toBe(200);
    expect(res.body.data.onceOffDays).toBe(30);
    const byTier = Object.fromEntries((res.body.data.plans as { tier: string; onceOffPriceCents: number | null }[]).map((p) => [p.tier, p.onceOffPriceCents]));
    expect(byTier).toEqual({ FREE: null, SPARK: 29_900, CELEBRATE: 59_900, ELEVATE: 109_900 });
  });
});

describe('buying a once-off', () => {
  it("gives the tier's full limits for 30 days from the purchase, then the plan again", async () => {
    const o = await org();
    const before = Date.now();
    const { purchase } = await buy(o, 'CELEBRATE');
    expect(purchase).toMatchObject({ status: 'PAID', kind: 'NEW', tier: 'CELEBRATE', amountCents: ONCE_OFF_PRICES_CENTS.CELEBRATE });

    const tenant = await tenantOf(o.tenantId);
    expect(tenant.onceOffTier).toBe('CELEBRATE');
    expect(tenant.onceOffStartsAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(tenant.onceOffEndsAt!.getTime() - tenant.onceOffStartsAt!.getTime()).toBe(30 * DAY);
    expect(purchase.startsAt).toEqual(tenant.onceOffStartsAt);
    expect(purchase.endsAt).toEqual(tenant.onceOffEndsAt);

    const start = tenant.onceOffStartsAt!.getTime();
    const day29 = await resolveTenantPlan(tenant, new Date(start + 29 * DAY));
    expect(day29).toMatchObject({ tier: 'CELEBRATE', values: { maxSeats: 5, maxEvents: 5 } });
    const after = await resolveTenantPlan(tenant, new Date(start + 30 * DAY));
    expect(after).toMatchObject({ tier: 'FREE', values: { maxSeats: 1, maxEvents: 1 } });

    // The organisation sees it (tenant detail, subscription status, once-offs).
    const me = await request(app).get('/api/tenants/me').set(headersFor(o.admin));
    expect(me.body.data.onceOff).toMatchObject({ tier: 'CELEBRATE', inForce: true });
    expect(me.body.data.planSettings).toMatchObject({ maxEvents: 5 });
    expect(me.body.data.subscriptionTier).toBe('FREE');
    const status = await request(app).get('/api/subscriptions').set(headersFor(o.admin));
    expect(status.body.data).toMatchObject({ tier: 'FREE', onceOff: { tier: 'CELEBRATE', inForce: true } });
    const overview = await request(app).get('/api/once-offs').set(headersFor(o.admin));
    expect(overview.body.data).toMatchObject({ canBuy: true, current: { tier: 'CELEBRATE' } });
    expect(overview.body.data.purchases).toHaveLength(1);

    // Billing history and the ledger.
    const ledger = await prisma.paymentLedgerEntry.findMany({ where: { tenantId: o.tenantId }, orderBy: { createdAt: 'asc' } });
    expect(ledger.map((l) => l.type)).toEqual(['ONCE_OFF_PURCHASE_INITIATED', 'ONCE_OFF_PURCHASE_SUCCEEDED']);
    const history = await request(app).get('/api/billing-history').set(headersFor(o.admin));
    expect(JSON.stringify(history.body.data)).toContain('Once-off plan purchased: Celebrate');
  });

  it('only tenant admins and the creator buy; a bad tier is 422', async () => {
    const o = await org({ team: 1 });
    const eventAdmin = o.team[0]!;
    const refused = await startCheckout(o, 'SPARK', eventAdmin);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('ONCE_OFF_PURCHASE_FORBIDDEN');
    expect((await request(app).get('/api/once-offs').set(headersFor(eventAdmin))).body.data.canBuy).toBe(false);
    const bad = await startCheckout(o, 'FREE');
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('ONCE_OFF_TIER_UNKNOWN');
    expect(await prisma.onceOffPurchase.count({ where: { tenantId: o.tenantId } })).toBe(0);
  });
});

describe('one once-off at a time: extend, replace, refuse', () => {
  it('the same tier again extends it by 30 days from its current end, keeping its start', async () => {
    const o = await org();
    const first = await buy(o, 'SPARK');
    const q = await quote(o, 'SPARK');
    expect(q.body.data).toMatchObject({ outcome: 'EXTEND', replaces: null, notice: null });
    expect(new Date(q.body.data.startsAt)).toEqual(first.purchase.endsAt);

    const second = await buy(o, 'SPARK');
    expect(second.purchase).toMatchObject({ kind: 'EXTEND', startsAt: first.purchase.endsAt });
    expect(second.purchase.endsAt!.getTime()).toBe(first.purchase.endsAt!.getTime() + 30 * DAY);
    const tenant = await tenantOf(o.tenantId);
    expect(tenant.onceOffStartsAt).toEqual(first.purchase.startsAt);
    expect(tenant.onceOffEndsAt).toEqual(second.purchase.endsAt);
  });

  it('a higher tier replaces it from now; the quote says the unused days are not refunded', async () => {
    const o = await org();
    const first = await buy(o, 'SPARK');
    const q = await quote(o, 'ELEVATE');
    expect(q.body.data).toMatchObject({ outcome: 'REPLACE', replaces: { tier: 'SPARK', unusedDays: 30 } });
    expect(q.body.data.notice).toBe('Elevate replaces your Spark once-off from today. Its 30 unused days are not refunded.');

    const second = await buy(o, 'ELEVATE');
    expect(second.purchase.kind).toBe('REPLACE');
    expect((await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: first.purchase.id } })).supersededAt).not.toBeNull();
    const tenant = await tenantOf(o.tenantId);
    expect(tenant).toMatchObject({ onceOffTier: 'ELEVATE', onceOffStartsAt: second.purchase.startsAt, onceOffEndsAt: second.purchase.endsAt });
  });

  it('a lower tier than the active one is refused', async () => {
    const o = await org();
    await buy(o, 'CELEBRATE');
    for (const res of [await quote(o, 'SPARK'), await startCheckout(o, 'SPARK')]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ONCE_OFF_NOT_AN_UPGRADE');
    }
  });

  it('a tier not higher than the paid subscription is refused', async () => {
    const o = await org({ tier: 'CELEBRATE' });
    for (const tier of ['SPARK', 'CELEBRATE']) {
      const res = await startCheckout(o, tier);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ONCE_OFF_NOT_AN_UPGRADE');
    }
    expect((await quote(o, 'ELEVATE')).body.data.outcome).toBe('NEW');
  });

  it('on a custom tier it is refused', async () => {
    const o = await org();
    const tier = await createCustomTier({ name: `R8 ${randomUUID()}` });
    customTierIds.push(tier.id);
    await onCustomTier(o.tenantId, tier.id);
    const res = await startCheckout(o, 'ELEVATE');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ONCE_OFF_ON_CUSTOM_TIER');
  });

  it('decided again at payment: a checkout that can no longer be had grants nothing and is flagged for a refund', async () => {
    const o = await org();
    const res = await startCheckout(o, 'SPARK');
    // Meanwhile the organisation subscribed to Celebrate.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { subscriptionTier: 'CELEBRATE', subscriptionCurrentPeriodEnd: new Date(Date.now() + 20 * DAY) } });
    const { purchase } = await pay(res.body.data.purchaseId);
    expect(purchase.status).toBe('UNDER_REVIEW');
    expect((await tenantOf(o.tenantId)).onceOffTier).toBeNull();
    expect(await prisma.fulfilmentRequest.count({ where: { tenantId: o.tenantId } })).toBe(0);
    expect(await prisma.paymentMismatch.count({ where: { tenantId: o.tenantId, kind: 'NOT_GRANTED' } })).toBe(1);
    expect(sentEmails().some((e) => /could not be granted/.test(e.subject))).toBe(true);
  });

  it('planOnceOff: the rule itself', () => {
    const now = new Date('2027-01-10T10:00:00Z');
    const base = {
      subscriptionTier: 'FREE' as SubscriptionTier, subscriptionCancelAtPeriodEnd: false, subscriptionCurrentPeriodEnd: null, subscriptionGraceStartedAt: null,
      customTierId: null, customTierEndsAt: null, onceOffTier: null, onceOffStartsAt: null, onceOffEndsAt: null,
    };
    expect(planOnceOff(base, 'SPARK', now)).toMatchObject({ ok: true, kind: 'NEW', startsAt: now, endsAt: new Date(now.getTime() + 30 * DAY) });
    const active = { ...base, onceOffTier: 'CELEBRATE' as SubscriptionTier, onceOffStartsAt: new Date(now.getTime() - 10 * DAY), onceOffEndsAt: new Date(now.getTime() + 20 * DAY) };
    expect(planOnceOff(active, 'CELEBRATE', now)).toMatchObject({ ok: true, kind: 'EXTEND', startsAt: active.onceOffEndsAt });
    expect(planOnceOff(active, 'ELEVATE', now)).toMatchObject({ ok: true, kind: 'REPLACE', replaces: { tier: 'CELEBRATE', unusedDays: 20 } });
    expect(planOnceOff(active, 'SPARK', now)).toMatchObject({ ok: false, code: 'ONCE_OFF_NOT_AN_UPGRADE' });
    // Ended: a new one.
    expect(planOnceOff(active, 'SPARK', new Date(now.getTime() + 21 * DAY))).toMatchObject({ ok: true, kind: 'NEW' });
  });
});

describe('the plan while a once-off runs', () => {
  const at = new Date('2027-01-10T10:00:00Z');
  const tenant = (over: Partial<CreditPeriodTenant> = {}): CreditPeriodTenant => ({
    subscriptionTier: 'FREE', subscriptionCancelAtPeriodEnd: false, subscriptionCurrentPeriodEnd: null, subscriptionGraceStartedAt: null,
    customTierId: null, customTierEndsAt: null, onceOffTier: null, onceOffStartsAt: null, onceOffEndsAt: null,
    createdAt: new Date('2026-06-03T08:00:00Z'), creditPeriodAnchorAt: null,
    ...over,
  });
  const onceOff = (tier: SubscriptionTier, startDaysAgo = 5) => ({
    onceOffTier: tier, onceOffStartsAt: new Date(at.getTime() - startDaysAgo * DAY), onceOffEndsAt: new Date(at.getTime() + (30 - startDaysAgo) * DAY),
  });
  const paid = (tier: SubscriptionTier) => ({ subscriptionTier: tier, subscriptionCurrentPeriodEnd: new Date(at.getTime() + 90 * DAY) });

  it('is the higher of the subscription and the once-off (a tie is the subscription)', () => {
    expect(resolvePlanIdentity(tenant({ ...paid('SPARK'), ...onceOff('ELEVATE') }), at)).toEqual({ kind: 'STANDARD', tier: 'ELEVATE', onceOff: true });
    expect(resolvePlanIdentity(tenant({ ...paid('ELEVATE'), ...onceOff('CELEBRATE') }), at)).toEqual({ kind: 'STANDARD', tier: 'ELEVATE', onceOff: false });
    expect(resolvePlanIdentity(tenant({ ...paid('CELEBRATE'), ...onceOff('CELEBRATE') }), at)).toEqual({ kind: 'STANDARD', tier: 'CELEBRATE', onceOff: false });
    expect(resolvePlanIdentity(tenant({ ...onceOff('SPARK', 31) }), at)).toEqual({ kind: 'STANDARD', tier: 'FREE', onceOff: false });
  });

  it('custom tiers still win', () => {
    const t = tenant({ ...onceOff('ELEVATE'), customTierId: 'ct_1', customTierEndsAt: null });
    expect(resolvePlanIdentity(t, at)).toMatchObject({ kind: 'CUSTOM', customTierId: 'ct_1' });
    // Once the custom tier has ended, the once-off applies.
    expect(resolvePlanIdentity({ ...t, customTierEndsAt: new Date(at.getTime() - DAY) }, at)).toMatchObject({ kind: 'STANDARD', tier: 'ELEVATE', onceOff: true });
  });

  it('an event is entitled to at least the once-off tier', () => {
    const event = { eventPass: null, eventDays: [] };
    expect(resolveEventEntitlement(tenant({ ...onceOff('CELEBRATE') }), event as never, at)).toBe('CELEBRATE');
  });

  it('credits: 30-day periods from the purchase, then the plan\'s own periods again', () => {
    const t = tenant({ ...paid('SPARK'), creditPeriodAnchorAt: new Date('2026-11-20T09:00:00Z'), ...onceOff('ELEVATE') });
    const start = t.onceOffStartsAt!;
    expect(resolveCreditPeriod(t, at)).toEqual({ start, end: t.onceOffEndsAt, anchor: start });

    // Extended: the second block starts where the first ended.
    const extended = { ...t, onceOffEndsAt: new Date(t.onceOffEndsAt!.getTime() + 30 * DAY) };
    const day35 = new Date(start.getTime() + 35 * DAY);
    expect(resolveCreditPeriod(extended, day35)).toMatchObject({ start: new Date(start.getTime() + 30 * DAY), end: extended.onceOffEndsAt });

    // Ended: the plan's own anchor takes over, as if there had been none.
    const after = new Date(t.onceOffEndsAt!.getTime() + DAY);
    const planPeriod = creditPeriodFrom(new Date('2026-11-20T09:00:00Z'), after);
    expect(resolveCreditPeriod(t, after)).toEqual(planPeriod);
    // And a once-off not in force (below the subscription) never moves it.
    expect(resolveCreditPeriod(tenant({ ...paid('ELEVATE'), creditPeriodAnchorAt: new Date('2026-11-20T09:00:00Z'), ...onceOff('SPARK') }), at))
      .toEqual(creditPeriodFrom(new Date('2026-11-20T09:00:00Z'), at));
  });

  it('bought credits are untouched by a once-off starting or ending', async () => {
    const o = await org();
    const bought = await prisma.creditPurchase.create({
      data: { tenantId: o.tenantId, createdById: o.admin.id, amountCents: 800, lines: [], paymentRef: `cred_r8_${randomUUID()}`, status: 'PAID' },
    });
    await prisma.messageCreditLot.create({ data: { tenantId: o.tenantId, purchaseId: bought.id, creditType: 'EMAIL', quantity: 40 } });
    const balance = async () => (await request(app).get('/api/credits').set(headersFor(o.admin))).body.data.email;
    expect(await balance()).toMatchObject({ bought: 40 });
    await buy(o, 'CELEBRATE');
    expect(await balance()).toMatchObject({ bought: 40 });
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { onceOffEndsAt: new Date(Date.now() - 1000) } });
    await onceOffService.endExpired({ tenantIds: [o.tenantId] });
    expect(await balance()).toMatchObject({ bought: 40 });
  });
});

describe('the end', () => {
  it('the hourly job ends it, pauses the team over the plan\'s seats, and emails the creator once', async () => {
    const o = await org({ team: 2 });
    await buy(o, 'CELEBRATE');
    for (const m of o.team) expect(await lockedAtOf(m.id)).toBeNull();
    clearSentEmails();

    // 30 days later.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { onceOffEndsAt: new Date(Date.now() - 1000) } });
    // The once-off step on its own (the seat sweep after it is a safety net
    // that would email too).
    expect(await onceOffService.endExpired({ tenantIds: [o.tenantId] })).toEqual({ ended: 1, organisationsLocked: 1 });

    expect(await tenantOf(o.tenantId)).toMatchObject({ onceOffTier: null, onceOffStartsAt: null, onceOffEndsAt: null });
    for (const m of o.team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(await lockedAtOf(o.admin.id)).toBeNull();

    const [email] = pausedEmails();
    expect(pausedEmails()).toHaveLength(1);
    expect(email).toMatchObject({ to: o.admin.email, subject: 'Your team was paused on the Free plan' });
    expect(email!.text).toContain('2 team members were paused');
    expect(email!.text).toContain('up to 1 seat');
    expect(email!.text).toContain('/user-management');

    // Run again: nothing more.
    await paymentMaintenanceService.runHourly({ tenantIds: [o.tenantId] });
    expect(pausedEmails()).toHaveLength(1);
  }, 120_000);

  it('a cancelled paid period ending (settled on Free by the hourly job) emails the creator once', async () => {
    const o = await org({ tier: 'CELEBRATE', team: 2 });
    await prisma.tenant.update({
      where: { id: o.tenantId },
      data: { subscriptionCancelAtPeriodEnd: true, subscriptionPeriod: 'MONTHLY', subscriptionCurrentPeriodEnd: new Date(Date.now() - DAY) },
    });
    expect(await subscriptionService.settleEnded({ tenantIds: [o.tenantId] })).toEqual({ settled: 1 });
    expect((await tenantOf(o.tenantId)).subscriptionTier).toBe('FREE');
    for (const m of o.team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(pausedEmails()).toHaveLength(1);
    expect(pausedEmails()[0]).toMatchObject({ to: o.admin.email, subject: 'Your team was paused on the Free plan' });
  }, 120_000);

  it('a custom tier expiring (the hourly seat sweep) emails the creator once, with the plan they are now on', async () => {
    const o = await org({ team: 2 });
    const tier = await createCustomTier({ name: `R8 trial ${randomUUID()}`, maxSeats: null } as Parameters<typeof createCustomTier>[0]);
    customTierIds.push(tier.id);
    await onCustomTier(o.tenantId, tier.id, new Date(Date.now() - 1000));
    await seatLockoutService.sweep({ tenantIds: [o.tenantId] });
    for (const m of o.team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(pausedEmails()).toHaveLength(1);
    expect(pausedEmails()[0]!.text).toContain('now on the Free plan');
    await paymentMaintenanceService.runHourly({ tenantIds: [o.tenantId] });
    expect(pausedEmails()).toHaveLength(1);
  }, 120_000);

  it('a drop someone triggered (a super admin) sends no creator email', async () => {
    const o = await org({ team: 2 });
    await seatLockoutService.applySeatDrop(o.tenantId, { actorUserId: superAdmin.id, notifyCreator: true });
    for (const m of o.team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(pausedEmails()).toHaveLength(0);
  });

  it('the end is cleared only if it is still the one read (a purchase in between is kept)', async () => {
    const o = await org();
    await buy(o, 'SPARK');
    const ended = new Date(Date.now() - 1000);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { onceOffEndsAt: ended } });
    const findEnded = (await import('../../src/modules/once-off/once-off.repository.js')).onceOffRepository;
    // Moved on after the job read it.
    const spy = vi.spyOn(findEnded, 'findEnded').mockImplementation((async () => {
      await prisma.tenant.update({ where: { id: o.tenantId }, data: { onceOffEndsAt: new Date(Date.now() + 30 * DAY) } });
      return [{ id: o.tenantId, onceOffEndsAt: ended }];
    }) as unknown as typeof findEnded.findEnded);
    expect(await onceOffService.endExpired({ tenantIds: [o.tenantId] })).toEqual({ ended: 0, organisationsLocked: 0 });
    expect(spy).toHaveBeenCalled();
    expect((await tenantOf(o.tenantId)).onceOffTier).toBe('SPARK');
  });
});

describe('the payment', () => {
  it('the webhook sent twice, and a reconcile after it, create one once-off', async () => {
    const o = await org();
    const { data, purchase } = await buy(o, 'CELEBRATE');
    await sendWebhook('charge.success', { ...data, redelivered: true });
    const again = await withPaymentContext('verify', data, (ctx) => onceOffService.confirmWithinTransaction(ctx, purchase.paymentRef!));
    expect(again).toEqual({ outcome: 'already_handled' });
    const reconcile = await request(app).post(`/api/once-offs/purchases/${purchase.id}/reconcile`).set(headersFor(o.admin));
    expect(reconcile.body.data).toEqual({ status: 'PAID' });

    expect((await tenantOf(o.tenantId)).onceOffEndsAt).toEqual(purchase.endsAt);
    expect(await prisma.fulfilmentRequest.count({ where: { tenantId: o.tenantId } })).toBe(1);
    expect(await prisma.paymentLedgerEntry.count({ where: { tenantId: o.tenantId, type: 'ONCE_OFF_PURCHASE_SUCCEEDED' } })).toBe(1);
  });

  it("the confirmation waits for the organisation's lock, and decides from what is committed after it", async () => {
    const o = await org();
    const res = await startCheckout(o, 'SPARK');
    const purchase = await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
    const data = fakePaystack.pay(purchase.paymentRef!);

    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${o.tenantId} FOR NO KEY UPDATE`;
      // A subscription to Celebrate, committed only once released: a
      // confirmation that didn't wait for the lock would decide from the old
      // row (Free) and grant Spark.
      await tx.tenant.update({ where: { id: o.tenantId }, data: { subscriptionTier: 'CELEBRATE', subscriptionCurrentPeriodEnd: new Date(Date.now() + 20 * DAY) } });
      locked();
      await held;
    }, { timeout: 30_000 });
    await isLocked;

    // The confirmation itself (as the reconcile and the sweep call it): the
    // webhook's earlier handlers would wait on the row anyway.
    const confirming = withPaymentContext('verify', data, (ctx) => onceOffService.confirmWithinTransaction(ctx, purchase.paymentRef!));
    await new Promise((r) => setTimeout(r, 700));
    expect((await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).status).toBe('PENDING');
    release();
    await holder;
    expect(await confirming).toEqual({ outcome: 'not_granted' });
    expect((await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).status).toBe('UNDER_REVIEW');
    expect((await tenantOf(o.tenantId)).onceOffTier).toBeNull();
  });

  it('another tier while a checkout is pending is 409; the same tier reuses it', async () => {
    const o = await org();
    const first = await startCheckout(o, 'SPARK');
    const same = await startCheckout(o, 'SPARK');
    expect(same.body.data).toMatchObject({ reused: true, purchaseId: first.body.data.purchaseId });
    const other = await startCheckout(o, 'ELEVATE');
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('PAYMENT_ALREADY_PENDING');
    expect(other.body.details.pending).toMatchObject({ product: 'ONCE_OFF', onceOffTier: 'SPARK' });
  });

  it('is safe to repeat (EG-80)', async () => {
    const o = await org();
    await expectSafeToRepeat({
      start: () => startCheckout(o, 'SPARK'),
      idOf: (data) => data['purchaseId']!,
      count: () => prisma.onceOffPurchase.count({ where: { tenantId: o.tenantId } }),
      change: (id, data) => prisma.onceOffPurchase.update({ where: { id }, data }),
    });
  });
});

describe('the fulfilment request', () => {
  it('a once-off with SMS is PROCESSING and holds its plan SMS until marked replenished', async () => {
    const o = await org();
    const { purchase } = await buy(o, 'ELEVATE');
    const fulfilment = await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { onceOffPurchaseId: purchase.id } });
    expect(fulfilment).toMatchObject({
      kind: 'ONCE_OFF', status: 'PROCESSING', smsInvolved: true, smsQuantity: 100, planTier: 'ELEVATE',
      periodStart: purchase.startsAt, sourceKey: `once-off:${purchase.id}`, boughtById: o.admin.id, amountCents: ONCE_OFF_PRICES_CENTS.ELEVATE,
    });
    const sms = async () => (await request(app).get('/api/credits').set(headersFor(o.admin))).body.data.sms;
    expect(await sms()).toMatchObject({ planOnHold: true, available: 0 });
    expect(sentEmails().some((e) => e.text.includes('Elevate once-off'))).toBe(true);

    const marked = await request(app).post(`/api/admin/fulfilment-requests/${fulfilment.id}/mark-replenished`).set(headersFor(superAdmin)).send({});
    expect(marked.status).toBe(200);
    expect(await sms()).toMatchObject({ planOnHold: false, available: 100 });
  });

  it('a once-off with no SMS is AUTO_APPROVED', async () => {
    const o = await org();
    const { purchase } = await buy(o, 'SPARK');
    expect(await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { onceOffPurchaseId: purchase.id } })).toMatchObject({ status: 'AUTO_APPROVED', smsInvolved: false });
  });
});

describe('Event Passes retired', () => {
  it('a new pass or SMS bundle is refused, while an active pass keeps working', async () => {
    const o = await org();
    const { event } = await createEventWithDay(o.tenantId, o.admin.id);
    const refused = await request(app).post(`/api/events/${event.id}/pass/purchase`).set(headersFor(o.admin)).send({ passTier: 'SMALL' });
    expect(refused.status).toBe(410);
    expect(refused.body.code).toBe('EVENT_PASS_RETIRED');
    const bundle = await request(app).post(`/api/events/${event.id}/pass/sms-bundle/purchase`).set(headersFor(o.admin)).send({ smsCount: 50 });
    expect(bundle.status).toBe(410);
    expect(bundle.body.code).toBe('SMS_BUNDLE_RETIRED');
    expect(await prisma.eventPassPurchase.count({ where: { tenantId: o.tenantId } })).toBe(0);

    // A pass bought before keeps working until its event ends.
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId: o.tenantId, passTier: 'LARGE' } });
    const status = await request(app).get(`/api/events/${event.id}/pass`).set(headersFor(o.admin));
    expect(status.body.data).toMatchObject({ isActive: true, pass: { passTier: 'LARGE' } });
  });
});

describe('a refund', () => {
  it('ends the once-off now, cancels its request, and sends no creator email', async () => {
    const o = await org({ team: 2 });
    const { purchase } = await buy(o, 'ELEVATE');
    clearSentEmails();
    const refund = { id: `rf_${randomUUID()}`, transaction_reference: purchase.paymentRef, amount: purchase.amountCents, currency: 'ZAR' };
    expect((await sendWebhook('refund.processed', refund)).status).toBe(200);

    expect((await prisma.onceOffPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).status).toBe('REFUNDED');
    expect(await tenantOf(o.tenantId)).toMatchObject({ onceOffTier: null, onceOffEndsAt: null });
    expect((await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { onceOffPurchaseId: purchase.id } })).status).toBe('CANCELLED');
    const row = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { tenantId: o.tenantId, type: 'REFUND_ISSUED' } });
    expect(row.payload).toMatchObject({ effect: 'ONCE_OFF_ENDED' });
    // Back on Free (1 seat): the team paused, but the refund triggered it.
    for (const m of o.team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(pausedEmails()).toHaveLength(0);
  });

  it("of an extension takes away only that purchase's days", async () => {
    const o = await org();
    const first = await buy(o, 'SPARK');
    const second = await buy(o, 'SPARK');
    const refund = { id: `rf_${randomUUID()}`, transaction_reference: second.purchase.paymentRef, amount: second.purchase.amountCents, currency: 'ZAR' };
    await sendWebhook('refund.processed', refund);
    const tenant = await tenantOf(o.tenantId);
    expect(tenant).toMatchObject({ onceOffTier: 'SPARK', onceOffEndsAt: first.purchase.endsAt });
  });
});
