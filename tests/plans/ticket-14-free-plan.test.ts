import { readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import pg from 'pg';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type SubscriptionTier } from '@prisma/client';
import app from '../../src/app.js';
import { mockVerifyIdToken } from '../setup.js';
import { prisma } from '../helpers/fixtures.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook } from '../helpers/paystack-webhook.js';
import { clearSentEmails } from '../helpers/sent-emails.js';
import {
  createPaymentsTenant,
  cleanupPayments,
  headersFor,
  installAuth,
  usePlanCodes,
  trackedReferences,
  type PaymentsTenant,
} from '../payments/payments-fixtures.js';
import { resolveEffectiveTier, TIER_RANK, type TenantSubscriptionState } from '../../src/modules/subscription/effective-tier.util.js';
import {
  SUBSCRIPTION_PRICES_CENTS,
  isPlanOffered,
  resolveTierAndPeriodFromPlanCode,
} from '../../src/modules/subscription/subscription-plans.config.js';
import { subscriptionService } from '../../src/modules/subscription/subscription.service.js';
import { planValuesFromConfig, resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { hasLiveSubscription } from '../../src/modules/subscription/subscription-state.util.js';
import { describeBillingHistoryEntry } from '../../src/modules/payment-ledger/billing-history-presenter.util.js';
import { getPublicTicketCommission } from '../../src/modules/ticket-sales/ticket-commission-public.js';
import { ACCOUNTS, TENANTS, TIER_CONFIGS, seedCreators, seedTenants, seedTierConfigs } from '../../prisma/seed-steps.js';

// ─────────────────────────────────────────
//  TICKET 14, ROUND 2 — the Free plan by renaming SPARK to FREE, then a new
//  paid SPARK (decision D-R2, Levy, 9 Dec).
//
//  1. The three migrations, run in order (each in its own transaction, as
//     `prisma migrate deploy` runs them) in a schema of their own that
//     starts as the database did before them: SPARK, CELEBRATE, ELEVATE.
//  2. Sign-up starts on Free.
//  3. Falling to Free: a lapse, a cancellation, a failed renewal after
//     grace (Celebrate and the paid Spark alike).
//  4. Spark is sold once its price and Paystack plan are set, and isn't
//     offered (no error) until then.
//  5. The SPARK row exists and nothing uses it by default.
//  6. The seed's steps on the test database: both rows, and each seeded
//     organisation's creator.
// ─────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const migrationSql = (name: string) => readFileSync(join(process.cwd(), 'prisma/migrations', name, 'migration.sql'), 'utf8');
const RENAME = '20261209190000_ticket_14_rename_spark_to_free';
const ADD_SPARK = '20261209190100_ticket_14_add_spark';
const SPARK_ROW = '20261209190200_ticket_14_spark_settings_row';

// ══════════════════════════════════════════
//  1. The migrations
// ══════════════════════════════════════════

describe('the migrations, on a database as it was before them', () => {
  const schema = `t14r2_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let db: pg.Client;

  // As `prisma migrate deploy` runs a migration: one transaction each.
  const apply = async (name: string) => {
    await db.query('BEGIN');
    try {
      await db.query(migrationSql(name));
      await db.query('COMMIT');
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    }
  };
  const configRows = async () =>
    (await db.query(`SELECT * FROM "SubscriptionTierConfig" ORDER BY "tier"::text`)).rows as Record<string, unknown>[];
  const withoutTierAndTime = (row: Record<string, unknown> | undefined) => {
    const { tier: _tier, updatedAt: _updatedAt, ...rest } = row ?? {};
    return rest;
  };

  // The free plan's settings, every one away from its column default, so a
  // column the copy missed shows.
  const FREE_SETTINGS = {
    maxEvents: 3, maxGuestsPerEvent: 77, maxSmsPerMonth: 9, emailEnabled: false, smsEnabled: true, vendorMarketplace: true,
    memoryHubEnabled: true, dragDropBuilder: true, isAvailable: false, maxVendorSpaces: 4, maxMemoryHubBytesPerEvent: '123',
    guestExportEnabled: true, publicEventsEnabled: true, paidTicketingEnabled: true, customRsvpFieldsEnabled: true,
    vendorPriorityPlacement: true, maxDocumentBytesPerEvent: '456', maxDocumentBytesPerFile: 789, qrCheckInEnabled: false,
    invitationDesignsEnabled: true, ticketCommissionBps: 333, eventCalendarEnabled: true, maxSeats: 2, emailCredits: 11,
    reminderRoundsPerPeriod: 12, announcementsPerPeriod: 13,
  };
  const insertConfig = async (tier: string, values: Record<string, unknown>) => {
    const cols = Object.keys(values);
    await db.query(
      `INSERT INTO "SubscriptionTierConfig" ("tier", "updatedAt", ${cols.map((c) => `"${c}"`).join(', ')})
       VALUES ($1, CURRENT_TIMESTAMP, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`,
      [tier, ...cols.map((c) => values[c])]
    );
  };

  beforeAll(async () => {
    db = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await db.connect();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    // The enum and the tables that hold it, as they were before Round 2.
    await db.query(`CREATE TYPE "SubscriptionTier" AS ENUM ('SPARK', 'CELEBRATE', 'ELEVATE')`);
    await db.query(`CREATE TABLE "Tenant" (
      "id" TEXT PRIMARY KEY,
      "subscriptionTier" "SubscriptionTier" NOT NULL DEFAULT 'SPARK',
      "subscriptionPendingTier" "SubscriptionTier",
      "subscriptionPendingTierAfterPeriodEnd" "SubscriptionTier")`);
    await db.query(`CREATE TABLE "EventGrant" ("id" TEXT PRIMARY KEY, "grantedTier" "SubscriptionTier")`);
    // The settings table as it is (every column, default, check and the key),
    // its tier column on this schema's enum.
    await db.query(`CREATE TABLE "SubscriptionTierConfig" (LIKE public."SubscriptionTierConfig" INCLUDING ALL)`);
    await db.query(`ALTER TABLE "SubscriptionTierConfig" ALTER COLUMN "tier" TYPE "${schema}"."SubscriptionTier" USING "tier"::text::"${schema}"."SubscriptionTier"`);

    await db.query(`INSERT INTO "Tenant" VALUES ('free-org', 'SPARK', NULL, NULL), ('paid-org', 'CELEBRATE', 'ELEVATE', 'SPARK')`);
    await db.query(`INSERT INTO "EventGrant" VALUES ('free-grant', 'SPARK'), ('paid-grant', 'ELEVATE')`);
    await insertConfig('SPARK', FREE_SETTINGS);
    await insertConfig('CELEBRATE', { maxEvents: 5 });
  });

  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  });

  it('copies every settings column into the SPARK row (none missed, none extra)', async () => {
    const live = (await prisma.$queryRawUnsafe<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'SubscriptionTierConfig'`
    )).map((r) => r.column_name).sort();
    const sql = migrationSql(SPARK_ROW).replace(/--.*$/gm, '');
    const insertCols = /INSERT INTO "SubscriptionTierConfig" \(([\s\S]*?)\)\s*SELECT/.exec(sql)![1]!.match(/"(\w+)"/g)!.map((c) => c.slice(1, -1));
    // Columns added by later migrations, which this one couldn't name; each
    // sets Spark's own value (Ticket 18: 20261223203500_ticket_18_foundations,
    // off for Spark as for Free; Ticket 21: 20261224123500_ticket_21_vendor_page,
    // off for Spark).
    const LATER_COLUMNS = ['publicEventsOnWebsite', 'publicVendorListing', 'vendorPublicPage'];
    expect([...insertCols].sort()).toEqual(live.filter((c) => !LATER_COLUMNS.includes(c)));
  });

  it('free organisations, grants and the settings row become FREE unchanged; a new SPARK row starts as their copy', async () => {
    const before = await configRows();
    await apply(RENAME);
    await apply(ADD_SPARK);
    await apply(SPARK_ROW);

    const labels = (await db.query(`SELECT enumlabel FROM pg_enum WHERE enumtypid = '"SubscriptionTier"'::regtype ORDER BY enumsortorder`)).rows.map((r) => r.enumlabel);
    expect(labels).toEqual(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);

    const tenants = (await db.query(`SELECT * FROM "Tenant" ORDER BY "id"`)).rows;
    expect(tenants).toEqual([
      { id: 'free-org', subscriptionTier: 'FREE', subscriptionPendingTier: null, subscriptionPendingTierAfterPeriodEnd: null },
      // A pending "Spark" chosen before the rename was the free plan: FREE.
      { id: 'paid-org', subscriptionTier: 'CELEBRATE', subscriptionPendingTier: 'ELEVATE', subscriptionPendingTierAfterPeriodEnd: 'FREE' },
    ]);
    expect((await db.query(`SELECT * FROM "EventGrant" ORDER BY "id"`)).rows).toEqual([
      { id: 'free-grant', grantedTier: 'FREE' },
      { id: 'paid-grant', grantedTier: 'ELEVATE' },
    ]);
    // A new organisation starts on FREE.
    const defaultExpr = (await db.query(
      `SELECT pg_get_expr(d.adbin, d.adrelid) AS expr FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
       WHERE d.adrelid = '"Tenant"'::regclass AND a.attname = 'subscriptionTier'`
    )).rows[0].expr;
    expect(defaultExpr).toMatch(/^'FREE'::/);

    const after = await configRows();
    const row = (rows: Record<string, unknown>[], tier: string) => rows.find((r) => r.tier === tier);
    // The free plan's row: the same row, only its label changed (updatedAt too).
    expect(row(after, 'FREE')).toEqual({ ...row(before, 'SPARK'), tier: 'FREE' });
    expect(row(after, 'CELEBRATE')).toEqual(row(before, 'CELEBRATE'));
    // Spark's: every setting as FREE's.
    expect(withoutTierAndTime(row(after, 'SPARK'))).toEqual(withoutTierAndTime(row(after, 'FREE')));
    expect(after.map((r) => r.tier)).toEqual(['CELEBRATE', 'FREE', 'SPARK']);
  });

  it('the SPARK row migration leaves an existing SPARK row alone, and adds none without a FREE row', async () => {
    await db.query(`UPDATE "SubscriptionTierConfig" SET "maxEvents" = 99 WHERE "tier" = 'SPARK'`);
    await apply(SPARK_ROW);
    expect((await db.query(`SELECT "maxEvents" FROM "SubscriptionTierConfig" WHERE "tier" = 'SPARK'`)).rows[0].maxEvents).toBe(99);

    await db.query(`DELETE FROM "SubscriptionTierConfig" WHERE "tier" IN ('FREE', 'SPARK')`);
    await apply(SPARK_ROW);
    expect((await db.query(`SELECT count(*)::int AS n FROM "SubscriptionTierConfig" WHERE "tier" = 'SPARK'`)).rows[0].n).toBe(0);
  });

  it('each is its own migration, and none changes anything else', () => {
    expect(migrationSql(RENAME).replace(/--.*$/gm, '').trim()).toBe(`ALTER TYPE "SubscriptionTier" RENAME VALUE 'SPARK' TO 'FREE';`);
    expect(migrationSql(ADD_SPARK).replace(/--.*$/gm, '').trim()).toBe(`ALTER TYPE "SubscriptionTier" ADD VALUE 'SPARK' AFTER 'FREE';`);
    expect(migrationSql(SPARK_ROW).replace(/--.*$/gm, '')).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER)\b/i);
  });
});

// ══════════════════════════════════════════
//  2–5. Through the app
// ══════════════════════════════════════════

const state = (tier: SubscriptionTier, over: Partial<TenantSubscriptionState> = {}): TenantSubscriptionState => ({
  subscriptionTier: tier,
  subscriptionCancelAtPeriodEnd: false,
  subscriptionCurrentPeriodEnd: null,
  subscriptionGraceStartedAt: null,
  ...over,
});

describe('falling to Free', () => {
  const now = new Date('2026-12-09T10:00:00Z');
  const ahead = new Date(now.getTime() + 10 * DAY);
  const ended = new Date(now.getTime() - 1 * DAY);

  for (const tier of ['SPARK', 'CELEBRATE'] as const) {
    it(`${tier}: kept while paid for; a lapse, a cancellation past its end and a failed renewal after grace fall to FREE`, () => {
      expect(resolveEffectiveTier(state(tier, { subscriptionCurrentPeriodEnd: ahead }), now)).toBe(tier);
      // Cancelled: kept to the period's end, then FREE.
      expect(resolveEffectiveTier(state(tier, { subscriptionCancelAtPeriodEnd: true, subscriptionCurrentPeriodEnd: ahead }), now)).toBe(tier);
      expect(resolveEffectiveTier(state(tier, { subscriptionCancelAtPeriodEnd: true, subscriptionCurrentPeriodEnd: ended }), now)).toBe('FREE');
      // A failed renewal: 5 days of grace, then FREE.
      expect(resolveEffectiveTier(state(tier, { subscriptionCurrentPeriodEnd: ahead, subscriptionGraceStartedAt: new Date(now.getTime() - 4 * DAY) }), now)).toBe(tier);
      expect(resolveEffectiveTier(state(tier, { subscriptionCurrentPeriodEnd: ahead, subscriptionGraceStartedAt: new Date(now.getTime() - 6 * DAY) }), now)).toBe('FREE');
      // Lapsed: the period ended more than 5 days ago with no renewal.
      expect(resolveEffectiveTier(state(tier, { subscriptionCurrentPeriodEnd: new Date(now.getTime() - 6 * DAY) }), now)).toBe('FREE');
    });
  }

  it('FREE stays FREE; the order is FREE < SPARK < CELEBRATE < ELEVATE', () => {
    expect(resolveEffectiveTier(state('FREE', { subscriptionCancelAtPeriodEnd: true, subscriptionCurrentPeriodEnd: ended }), now)).toBe('FREE');
    const order = (Object.keys(TIER_RANK) as SubscriptionTier[]).sort((a, b) => TIER_RANK[a] - TIER_RANK[b]);
    expect(order).toEqual(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  });

  it('a live paid Spark subscription is live; a code left on FREE (a refund waiting to be disabled) is not', () => {
    const live = { paystackSubscriptionCode: 'SUB_x', subscriptionCancelAtPeriodEnd: false };
    expect(hasLiveSubscription({ ...live, subscriptionTier: 'SPARK' })).toBe(true);
    expect(hasLiveSubscription({ ...live, subscriptionTier: 'CELEBRATE' })).toBe(true);
    expect(hasLiveSubscription({ ...live, subscriptionTier: 'FREE' })).toBe(false);
  });

  it('billing history names both plans: "Spark (Monthly) → Free"', () => {
    const entry = describeBillingHistoryEntry('SUBSCRIPTION_TIER_CHANGED', {
      from: { tier: 'SPARK', period: 'MONTHLY' },
      to: { tier: 'FREE', period: null },
    });
    expect(entry.description).toBe('Plan changed: Spark (Monthly) → Free');
  });
});

describe('sign-up', () => {
  const tenantIds: string[] = [];
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  });

  it('a new organisation starts on Free, never on Spark', async () => {
    mockVerifyIdToken.mockImplementation(async (token: string) => ({ uid: token, email: `${token}@test.invalid` }));
    const uid = `t14r2-signup-${randomUUID()}`;
    const res = await request(app)
      .post('/api/auth/register')
      .set('Authorization', `Bearer ${uid}`)
      .send({ username: 'Free Owner', tenantName: `T14R2 Signup ${randomUUID().slice(0, 8)}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    tenantIds.push(res.body.data.tenant.id);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: res.body.data.tenant.id } });
    expect(tenant.subscriptionTier).toBe('FREE');
  }, 60_000);

  it("sign-up is open or closed by FREE's row, not SPARK's", async () => {
    const restore = await saveTierConfigs(['FREE', 'SPARK']);
    const setAvailable = async (tier: SubscriptionTier, isAvailable: boolean) => {
      await writeTierConfig(tier);
      await prisma.subscriptionTierConfig.update({ where: { tier }, data: { isAvailable } });
    };
    mockVerifyIdToken.mockImplementation(async (token: string) => ({ uid: token, email: `${token}@test.invalid` }));
    const register = () => {
      const uid = `t14r2-avail-${randomUUID()}`;
      return request(app)
        .post('/api/auth/register')
        .set('Authorization', `Bearer ${uid}`)
        .send({ username: 'Owner', tenantName: `T14R2 Avail ${randomUUID().slice(0, 8)}` });
    };
    try {
      await setAvailable('FREE', false);
      await setAvailable('SPARK', true);
      expect((await register()).status).toBe(503);

      await setAvailable('FREE', true);
      await setAvailable('SPARK', false);
      const open = await register();
      expect(open.status, JSON.stringify(open.body)).toBe(201);
      tenantIds.push(open.body.data.tenant.id);
    } finally {
      await restore();
    }
  }, 60_000);

  it("the database's own default for a new organisation is FREE", async () => {
    const [row] = await prisma.$queryRawUnsafe<{ expr: string }[]>(
      `SELECT pg_get_expr(d.adbin, d.adrelid) AS expr FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
       WHERE d.adrelid = 'public."Tenant"'::regclass AND a.attname = 'subscriptionTier'`
    );
    expect(row!.expr).toMatch(/^'FREE'::/);
  });
});

describe('the SPARK row, unused by default', () => {
  let restore: () => Promise<void>;
  const tenantIds: string[] = [];
  beforeAll(async () => {
    restore = await saveTierConfigs(['FREE', 'SPARK']);
    await writeTierConfig('FREE', { maxEvents: 2 });
    await writeTierConfig('SPARK', { maxEvents: 8 });
  });
  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await restore();
  });

  it('a free organisation is on the FREE row, not the SPARK row', async () => {
    const tenant = await prisma.tenant.create({
      data: { name: 'T14R2 free', slug: `t14r2-free-${randomUUID()}`, email: `t14r2-free-${randomUUID()}@test.invalid` },
    });
    tenantIds.push(tenant.id);
    expect(tenant.subscriptionTier).toBe('FREE');
    const plan = await resolveTenantPlan(tenant);
    expect(plan.name).toBe('FREE');
    expect(plan.values).toMatchObject({ maxEvents: 2 });
  });

  it('without a row, Spark defaults as Free does (it starts as Free’s copy)', () => {
    expect(planValuesFromConfig(null, 'SPARK')).toEqual(planValuesFromConfig(null, 'FREE'));
    expect(planValuesFromConfig(null, 'CELEBRATE').publicEventsEnabled).toBe(true);
  });
});

describe('buying Spark', () => {
  let t: PaymentsTenant;
  const PLAN_SPARK_MONTHLY = 'PLN_fake_spark_monthly';
  const PLAN_SPARK_ANNUAL = 'PLN_fake_spark_annual';
  const SPARK_PRICE = SUBSCRIPTION_PRICES_CENTS.SPARK.MONTHLY;
  const savedPrices = { ...SUBSCRIPTION_PRICES_CENTS.SPARK };

  const setSparkPlan = (period: 'MONTHLY' | 'ANNUAL', planCode: string | null) => {
    vi.stubEnv(`PAYSTACK_PLAN_SPARK_${period}`, planCode ?? '');
    if (planCode) fakePaystack.planAmounts.set(planCode, SUBSCRIPTION_PRICES_CENTS.SPARK[period]);
  };
  const setSparkMonthly = (planCode: string | null) => setSparkPlan('MONTHLY', planCode);
  const subscribe = (tier: string, period: string) =>
    request(app).post('/api/subscriptions/subscribe').set(headersFor(t.admin)).send({ tier, period });
  const plans = () => request(app).get('/api/subscriptions/plans').set(headersFor(t.admin));
  const tenantOf = () => prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });

  beforeEach(async () => {
    installAuth();
    usePlanCodes();
    clearSentEmails();
    vi.stubEnv('PAYSTACK_PLAN_SPARK_MONTHLY', '');
    vi.stubEnv('PAYSTACK_PLAN_SPARK_ANNUAL', '');
    t = await createPaymentsTenant();
  }, 60_000);

  afterEach(async () => {
    SUBSCRIPTION_PRICES_CENTS.SPARK.MONTHLY = savedPrices.MONTHLY;
    SUBSCRIPTION_PRICES_CENTS.SPARK.ANNUAL = savedPrices.ANNUAL;
    vi.unstubAllEnvs();
    await cleanupPayments();
  }, 120_000);

  // Round 2b (Levy, 10 Dec).
  it('the prices in code are the ones decided', () => {
    expect(SUBSCRIPTION_PRICES_CENTS).toEqual({
      FREE: { MONTHLY: 0, ANNUAL: 0 },
      SPARK: { MONTHLY: 19_900, ANNUAL: 199_000 },
      CELEBRATE: { MONTHLY: 49_900, ANNUAL: 499_000 },
      ELEVATE: { MONTHLY: 99_900, ANNUAL: 999_000 },
    });
  });

  it('the plans endpoint reports those prices, and Spark as not offered while its plan codes are not set', async () => {
    const list = await plans();
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual({
      currency: 'ZAR',
      prices: {
        FREE: { MONTHLY: 0, ANNUAL: 0 },
        SPARK: { MONTHLY: 19_900, ANNUAL: 199_000 },
        CELEBRATE: { MONTHLY: 49_900, ANNUAL: 499_000 },
        ELEVATE: { MONTHLY: 99_900, ANNUAL: 999_000 },
      },
      offered: {
        SPARK: { MONTHLY: false, ANNUAL: false },
        CELEBRATE: { MONTHLY: true, ANNUAL: true },
        ELEVATE: { MONTHLY: true, ANNUAL: true },
      },
    });
  }, 60_000);

  it('Celebrate is charged at its new price', async () => {
    const res = await subscribe('CELEBRATE', 'MONTHLY');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const reference = (res.body.data.authorizationUrl as string).split('/').pop()!;
    trackedReferences.push(reference);
    expect(fakePaystack.transactions.get(reference)?.amount).toBe(49_900);
  }, 60_000);

  it('not configured: not offered, and choosing it is the usual 422 with nothing saved or sent to Paystack', async () => {
    const callsBefore = fakePaystack.calls.length;
    const res = await subscribe('SPARK', 'MONTHLY');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SUBSCRIPTION_PLAN_UNKNOWN');
    expect(res.body.message).toBe('Choose Celebrate or Elevate, monthly or annual.');
    expect(fakePaystack.calls.length).toBe(callsBefore);
    expect(await tenantOf()).toMatchObject({ subscriptionTier: 'FREE', subscriptionPendingReference: null, subscriptionPendingTier: null });
    expect((await getPublicTicketCommission()).plans.map((p) => p.tier)).toEqual(['FREE', 'CELEBRATE', 'ELEVATE']);
  }, 60_000);

  it('offered once its env vars are set, each period by its own; a plan code with a price of 0 is not', async () => {
    setSparkPlan('ANNUAL', PLAN_SPARK_ANNUAL);
    expect((await plans()).body.data.offered.SPARK).toEqual({ MONTHLY: false, ANNUAL: true });
    setSparkMonthly(PLAN_SPARK_MONTHLY);
    expect((await plans()).body.data.offered.SPARK).toEqual({ MONTHLY: true, ANNUAL: true });
    const annual = await subscribe('SPARK', 'ANNUAL');
    expect(annual.status, JSON.stringify(annual.body)).toBe(200);
    const reference = (annual.body.data.authorizationUrl as string).split('/').pop()!;
    trackedReferences.push(reference);
    expect(fakePaystack.transactions.get(reference)?.amount).toBe(199_000);
    expect(fakePaystack.transactions.get(reference)?.plan).toBe(PLAN_SPARK_ANNUAL);

    SUBSCRIPTION_PRICES_CENTS.SPARK.MONTHLY = 0;
    expect(isPlanOffered('SPARK', 'MONTHLY')).toBe(false);
    expect(resolveTierAndPeriodFromPlanCode(PLAN_SPARK_MONTHLY)).toBeNull();
  }, 60_000);

  it('configured: offered and sold like Celebrate (its price, its plan), and the tenant is then on SPARK', async () => {
    setSparkMonthly(PLAN_SPARK_MONTHLY);
    expect((await plans()).body.data.offered.SPARK).toEqual({ MONTHLY: true, ANNUAL: false });
    expect(resolveTierAndPeriodFromPlanCode(PLAN_SPARK_MONTHLY)).toEqual({ tier: 'SPARK', period: 'MONTHLY' });
    expect((await getPublicTicketCommission()).plans.map((p) => p.tier)).toEqual(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
    // Only the configured period.
    expect((await subscribe('SPARK', 'ANNUAL')).status).toBe(422);

    const res = await subscribe('SPARK', 'MONTHLY');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const reference = (res.body.data.authorizationUrl as string).split('/').pop()!;
    trackedReferences.push(reference);
    expect(fakePaystack.transactions.get(reference)?.amount).toBe(SPARK_PRICE);
    expect(fakePaystack.transactions.get(reference)?.plan).toBe(PLAN_SPARK_MONTHLY);

    const charge = fakePaystack.pay(reference);
    const sub = fakePaystack.subscriptionFor(t.email).at(-1)!;
    await sendWebhook('charge.success', charge);
    await sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(sub));
    const tenant = await tenantOf();
    expect(tenant).toMatchObject({ subscriptionTier: 'SPARK', subscriptionPeriod: 'MONTHLY', paystackSubscriptionCode: sub.subscription_code });
    expect(resolveEffectiveTier(tenant)).toBe('SPARK');

    // Cancelled: Spark to the period's end, then settled on FREE.
    const cancel = await request(app).post('/api/subscriptions/cancel').set(headersFor(t.admin));
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    const cancelled = await tenantOf();
    expect(cancelled.subscriptionCancelAtPeriodEnd).toBe(true);
    expect(resolveEffectiveTier(cancelled)).toBe('SPARK');
    const afterEnd = new Date(cancelled.subscriptionCurrentPeriodEnd!.getTime() + DAY);
    expect(resolveEffectiveTier(cancelled, afterEnd)).toBe('FREE');
    expect(await subscriptionService.settleEnded({ now: afterEnd, tenantIds: [t.tenantId] })).toEqual({ settled: 1 });
    expect(await tenantOf()).toMatchObject({ subscriptionTier: 'FREE', subscriptionPeriod: null, paystackSubscriptionCode: null });
    const settledRow = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { tenantId: t.tenantId, type: 'SUBSCRIPTION_SYNC_CORRECTED' } });
    expect(settledRow.payload).toMatchObject({ changes: ['SETTLED_ON_FREE'], before: { tier: 'SPARK' } });
  }, 120_000);

  it('a refunded Spark subscription is taken back to FREE at once, and the ledger says so', async () => {
    setSparkMonthly(PLAN_SPARK_MONTHLY);
    const res = await subscribe('SPARK', 'MONTHLY');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const reference = (res.body.data.authorizationUrl as string).split('/').pop()!;
    trackedReferences.push(reference);
    const charge = fakePaystack.pay(reference);
    const sub = fakePaystack.subscriptionFor(t.email).at(-1)!;
    await sendWebhook('charge.success', charge);
    await sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(sub));
    expect((await tenantOf()).subscriptionTier).toBe('SPARK');

    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: reference, amount: SPARK_PRICE, currency: 'ZAR' });
    expect(await tenantOf()).toMatchObject({ subscriptionTier: 'FREE', paystackSubscriptionCode: null });
    const change = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { tenantId: t.tenantId, type: 'SUBSCRIPTION_TIER_CHANGED' }, orderBy: { createdAt: 'desc' } });
    expect(change.payload).toMatchObject({ from: { tier: 'SPARK', period: 'MONTHLY' }, to: { tier: 'FREE', period: null }, reason: 'REFUNDED' });
  }, 120_000);
});

// ══════════════════════════════════════════
//  6. The seed's steps
// ══════════════════════════════════════════

describe('the seed, on a fresh database', () => {
  let restore: () => Promise<void>;
  const log = () => undefined;
  const seedSlugs = Object.values(TENANTS).map((t) => t.slug);
  const seedEmails = ACCOUNTS.map((a) => a.email);

  const removeSeedRows = async () => {
    await prisma.tenant.updateMany({ where: { slug: { in: seedSlugs } }, data: { creatorUserId: null } });
    await prisma.user.deleteMany({ where: { email: { in: seedEmails } } });
    await prisma.tenant.deleteMany({ where: { slug: { in: seedSlugs } } });
  };

  beforeAll(async () => {
    // Fresh: none of the seed's rows (the test database has none of its own).
    expect(await prisma.tenant.count({ where: { slug: { in: seedSlugs } } })).toBe(0);
    expect(await prisma.user.count({ where: { email: { in: seedEmails } } })).toBe(0);
    restore = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
    await prisma.subscriptionTierConfig.deleteMany({ where: { tier: { in: ['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'] } } });
  });
  afterAll(async () => {
    await removeSeedRows();
    await restore();
  });

  it('creates both the FREE and SPARK rows, SPARK as a copy of FREE', async () => {
    await seedTierConfigs(prisma, { reset: false, log });
    const rows = await prisma.subscriptionTierConfig.findMany();
    expect(rows.map((r) => r.tier).sort()).toEqual(['CELEBRATE', 'ELEVATE', 'FREE', 'SPARK']);
    const { tier: _f, updatedAt: _fu, ...free } = rows.find((r) => r.tier === 'FREE')!;
    const { tier: _s, updatedAt: _su, ...spark } = rows.find((r) => r.tier === 'SPARK')!;
    expect(spark).toEqual(free);
    // Free keeps what Spark had as the free plan.
    expect(free).toMatchObject({ maxEvents: 1, maxGuestsPerEvent: 50, publicEventsEnabled: false, eventCalendarEnabled: false });
    expect(TIER_CONFIGS.map((c) => c.tier)).toEqual(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  });

  it("puts its free organisation on FREE, and records each seeded organisation's creator", async () => {
    const rows = await seedTenants(prisma, { reset: false, log });
    expect(rows.sparkTenant.subscriptionTier).toBe('FREE');
    expect(rows.testEventsCo.subscriptionTier).toBe('CELEBRATE');

    // The accounts, as the seed makes them (its Firebase step stands apart).
    for (const account of ACCOUNTS) {
      await prisma.user.create({
        data: {
          firebaseUid: `t14r2-seed-${randomUUID()}`,
          email: account.email,
          username: account.username,
          role: account.role,
          tenantId: account.tenantSlug ? rows[account.tenantSlug].id : null,
        },
      });
    }
    await seedCreators(prisma, rows, { log });

    const creatorOf = async (key: keyof typeof TENANTS) =>
      (await prisma.tenant.findUniqueOrThrow({ where: { id: rows[key].id }, include: { creator: true } })).creator?.email;
    expect(await creatorOf('testEventsCo')).toBe('tenantadmin@evelope.test');
    expect(await creatorOf('sparkTenant')).toBe('sparkadmin@evelope.test');

    // A creator already recorded is kept on a re-seed.
    const other = await prisma.user.findFirstOrThrow({ where: { email: 'eventadmin@evelope.test' } });
    await prisma.user.update({ where: { id: other.id }, data: { role: 'TENANT_ADMIN' } });
    await prisma.tenant.update({ where: { id: rows.testEventsCo.id }, data: { creatorUserId: other.id } });
    await seedCreators(prisma, rows, { log });
    expect(await creatorOf('testEventsCo')).toBe('eventadmin@evelope.test');
  }, 60_000);
});
