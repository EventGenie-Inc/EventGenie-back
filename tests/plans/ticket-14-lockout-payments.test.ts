import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { prisma } from '../helpers/fixtures.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook } from '../helpers/paystack-webhook.js';
import { clearSentEmails } from '../helpers/sent-emails.js';
import { createActor, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { SUBSCRIPTION_PRICES_CENTS } from '../../src/modules/subscription/subscription-plans.config.js';
import {
  createPaymentsTenant,
  cleanupPayments,
  headersFor,
  installAuth,
  usePlanCodes,
  trackedReferences,
  type PaymentsTenant,
} from '../payments/payments-fixtures.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 4: the seat drop rule where Paystack changes the plan.
//  A subscription that starts a plan with fewer seats (subscription.create)
//  and a refunded subscription (back on Free at once) each apply the rule
//  once their webhook has committed. The hourly job and the custom tier and
//  tier edit paths are in ticket-14-lockout.test.ts.
// ─────────────────────────────────────────

const CELEBRATE_M = SUBSCRIPTION_PRICES_CENTS.CELEBRATE.MONTHLY;
let t: PaymentsTenant;
let team: Actor[] = [];
let restoreTiers: () => Promise<void>;

const subscribeAndActivate = async (tenant: PaymentsTenant) => {
  const res = await request(app).post('/api/subscriptions/subscribe').set(headersFor(tenant.admin)).send({ tier: 'CELEBRATE', period: 'MONTHLY' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const reference = (res.body.data.authorizationUrl as string).split('/').pop() as string;
  trackedReferences.push(reference);
  await sendWebhook('charge.success', fakePaystack.pay(reference));
  await sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(fakePaystack.subscriptionFor(tenant.email).at(-1)!));
  return reference;
};

const lockedAtOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).lockedAt;

beforeEach(async () => {
  installAuth();
  usePlanCodes();
  clearSentEmails();
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE']);
  t = await createPaymentsTenant();
  // The payments tenant's admin is its stand-in creator (none recorded).
  team = [await createActor('EVENT_ADMIN', t.tenantId), await createActor('EVENT_ADMIN', t.tenantId)];
}, 60_000);

afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.deviceToken.deleteMany({ where: { userId: { in: team.map((m) => m.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: team.map((m) => m.id) } } });
  team = [];
  await restoreTiers();
  await cleanupPayments();
}, 120_000);

describe('the drop rule where Paystack changes the plan', () => {
  it('a subscription onto a plan with fewer seats locks the team once it is confirmed', async () => {
    await writeTierConfig('FREE', { maxSeats: null });
    await writeTierConfig('CELEBRATE', { maxSeats: 1 });
    for (const m of team) expect(await lockedAtOf(m.id)).toBeNull();

    await subscribeAndActivate(t);

    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).subscriptionTier).toBe('CELEBRATE');
    for (const m of team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(await lockedAtOf(t.admin.id)).toBeNull();
  }, 90_000);

  it('a subscription disabled after its period ended, settled on Free with fewer seats, locks the team', async () => {
    await writeTierConfig('FREE', { maxSeats: 1 });
    await writeTierConfig('CELEBRATE', { maxSeats: null });
    await subscribeAndActivate(t);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    // Its period ended a moment ago (still inside the grace window, so the
    // plan reads as Celebrate until Paystack says it's disabled).
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { subscriptionCurrentPeriodEnd: new Date(Date.now() - 60_000) } });
    for (const m of team) expect(await lockedAtOf(m.id)).toBeNull();

    await sendWebhook('subscription.disable', { id: 91, subscription_code: tenant.paystackSubscriptionCode, customer: { email: t.email } });

    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).subscriptionTier).toBe('FREE');
    for (const m of team) expect(await lockedAtOf(m.id)).not.toBeNull();
  }, 90_000);

  it('a refunded subscription, back on Free with fewer seats, locks the team', async () => {
    await writeTierConfig('FREE', { maxSeats: 1 });
    await writeTierConfig('CELEBRATE', { maxSeats: null });
    const reference = await subscribeAndActivate(t);
    for (const m of team) expect(await lockedAtOf(m.id)).toBeNull();

    await sendWebhook('refund.processed', { id: `rf_lock_${t.tenantId}`, transaction_reference: reference, amount: CELEBRATE_M, currency: 'ZAR' });

    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).subscriptionTier).toBe('FREE');
    for (const m of team) expect(await lockedAtOf(m.id)).not.toBeNull();
    expect(await lockedAtOf(t.admin.id)).toBeNull();
  }, 90_000);
});
