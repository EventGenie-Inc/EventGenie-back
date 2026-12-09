import { readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { mockVerifyIdToken } from '../setup.js';
import { createActor, installFirebaseMock, headersFor, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook } from '../helpers/paystack-webhook.js';
import { createPaymentsTenant, cleanupPayments, usePlanCodes, installAuth, PLAN } from '../payments/payments-fixtures.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 1: the account's creator (Tenant.creatorUserId) and the
//  credit period anchor (Tenant.creditPeriodAnchorAt)
//
//  - The migration's backfills, run here exactly as written, scoped to this
//    file's own organisations: the creator is the tenant admin with the
//    sign-up email, else the earliest tenant admin (an active one first),
//    else none; the anchor is a current custom tier's assignment date, else
//    a paid plan's billing date, else the sign-up date.
//  - Sign-up records both. A new custom tier assignment, and a subscription
//    that starts a paid plan, set the anchor; a new end date on the same
//    tier, and a change between paid plans, keep it.
//  - The super admin's tenant view shows the creator, read only.
// ─────────────────────────────────────────

const MIGRATION = readFileSync(join(process.cwd(), 'prisma/migrations/20261209170000_ticket_14_round_1/migration.sql'), 'utf8');
const TENANT_UPDATES = [...MIGRATION.matchAll(/UPDATE "Tenant"[\s\S]*?;/g)].map((m) => m[0]);

// The migration's statements, limited to these organisations (the test
// database is shared: nothing else may be touched).
const scopedCreatorBackfill = (sql: string) => {
  expect(sql).toContain('WHERE t."creatorUserId" IS NULL');
  return sql.replace('WHERE t."creatorUserId" IS NULL', 'WHERE t."id" = ANY($1::text[]) AND t."creatorUserId" IS NULL');
};
const runCreatorBackfill = async (tenantIds: string[]) => {
  const [byEmail, byEarliest] = TENANT_UPDATES;
  await prisma.$executeRawUnsafe(scopedCreatorBackfill(byEmail!), tenantIds);
  await prisma.$executeRawUnsafe(scopedCreatorBackfill(byEarliest!), tenantIds);
};
const runAnchorBackfill = async (tenantIds: string[]) => {
  const anchor = TENANT_UPDATES[2]!;
  expect(anchor).toMatch(/END;$/);
  await prisma.$executeRawUnsafe(anchor.replace(/END;$/, 'END WHERE "id" = ANY($1::text[]);'), tenantIds);
};

const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 180_000);

const organisation = async (data: Record<string, unknown> = {}) => {
  const suffix = randomUUID();
  const tenant = await prisma.tenant.create({
    data: {
      name: `T14 ${suffix.slice(0, 8)}`,
      slug: `t14-${suffix}`,
      email: `owner-${suffix}@test.invalid`,
      subscriptionTier: 'SPARK',
      subscriptionStatus: 'ACTIVE',
      ...data,
    },
  });
  tenantIds.push(tenant.id);
  return tenant;
};

const member = (tenantId: string, opts: { role?: 'TENANT_ADMIN' | 'EVENT_ADMIN'; email?: string; createdAt: string; suspended?: boolean }) =>
  prisma.user.create({
    data: {
      tenantId,
      firebaseUid: `t14-${randomUUID()}`,
      email: opts.email ?? `member-${randomUUID()}@test.invalid`,
      username: 'Member',
      role: opts.role ?? 'TENANT_ADMIN',
      isActive: !opts.suspended,
      isArchived: !!opts.suspended,
      createdAt: new Date(opts.createdAt),
    },
  });

const creatorOf = async (tenantId: string) => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).creatorUserId;
const anchorOf = async (tenantId: string) => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).creditPeriodAnchorAt;

describe('the creator backfill (the migration\'s own statements)', () => {
  it('the tenant admin with the organisation\'s sign-up email, even when another admin is older (case and spaces ignored)', async () => {
    const tenant = await organisation();
    await member(tenant.id, { createdAt: '2026-01-01T00:00:00Z' });
    const owner = await member(tenant.id, { email: tenant.email.toUpperCase(), createdAt: '2026-02-01T00:00:00Z' });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(owner.id);
  }, 60_000);

  it('only a TENANT_ADMIN with that email counts: an event admin with it is passed over for the earliest tenant admin', async () => {
    const tenant = await organisation();
    await member(tenant.id, { role: 'EVENT_ADMIN', email: tenant.email, createdAt: '2025-01-01T00:00:00Z' });
    const admin = await member(tenant.id, { createdAt: '2026-01-01T00:00:00Z' });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(admin.id);
  }, 60_000);

  it('no email match: the earliest tenant admin, an active one before an older suspended one', async () => {
    const tenant = await organisation();
    await member(tenant.id, { createdAt: '2026-01-01T00:00:00Z', suspended: true });
    const earliestActive = await member(tenant.id, { createdAt: '2026-02-01T00:00:00Z' });
    await member(tenant.id, { createdAt: '2026-03-01T00:00:00Z' });
    await member(tenant.id, { role: 'EVENT_ADMIN', createdAt: '2025-01-01T00:00:00Z' });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(earliestActive.id);
  }, 60_000);

  it('every tenant admin suspended: the earliest of them', async () => {
    const tenant = await organisation();
    const first = await member(tenant.id, { createdAt: '2026-01-01T00:00:00Z', suspended: true });
    await member(tenant.id, { createdAt: '2026-02-01T00:00:00Z', suspended: true });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(first.id);
  }, 60_000);

  it('no tenant admin at all (only an event admin, or nobody): left empty for the super admin', async () => {
    const onlyEventAdmin = await organisation();
    await member(onlyEventAdmin.id, { role: 'EVENT_ADMIN', createdAt: '2026-01-01T00:00:00Z' });
    const empty = await organisation();
    await runCreatorBackfill([onlyEventAdmin.id, empty.id]);
    expect(await creatorOf(onlyEventAdmin.id)).toBeNull();
    expect(await creatorOf(empty.id)).toBeNull();
  }, 60_000);

  it('a creator already recorded is kept; the internal organisation is never given one', async () => {
    const tenant = await organisation();
    const kept = await member(tenant.id, { createdAt: '2026-03-01T00:00:00Z' });
    await member(tenant.id, { email: tenant.email, createdAt: '2026-01-01T00:00:00Z' });
    await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: kept.id } });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(kept.id);
    for (const sql of TENANT_UPDATES.slice(0, 2)) expect(sql).toContain('t."isInternal" = false');
  }, 60_000);

  it('a creator\'s user row removed (a test fixture; the product never hard-deletes): the organisation\'s creator goes empty', async () => {
    const tenant = await organisation();
    const owner = await member(tenant.id, { email: tenant.email, createdAt: '2026-01-01T00:00:00Z' });
    await runCreatorBackfill([tenant.id]);
    expect(await creatorOf(tenant.id)).toBe(owner.id);
    await prisma.user.delete({ where: { id: owner.id } });
    expect(await creatorOf(tenant.id)).toBeNull();
  }, 60_000);
});

describe('the anchor backfill (the migration\'s own statement)', () => {
  it('a current custom tier: its assignment date; ended: sign-up; a paid plan: its billing date; Free: sign-up', async () => {
    const tier = await createCustomTier();
    customTierIds.push(tier.id);
    const createdAt = new Date('2026-03-14T08:00:00Z');
    const assignedAt = new Date('2026-06-20T10:00:00Z');
    const periodEnd = new Date('2027-01-31T07:00:00Z');

    const custom = await organisation({ createdAt, customTierId: tier.id, customTierAssignedAt: assignedAt, customTierEndsAt: null });
    const customNoDate = await organisation({ createdAt, customTierId: tier.id, customTierAssignedAt: null });
    const customEnded = await organisation({ createdAt, customTierId: tier.id, customTierAssignedAt: assignedAt, customTierEndsAt: new Date(Date.now() - 60_000) });
    const paid = await organisation({ createdAt, subscriptionTier: 'CELEBRATE', subscriptionPeriod: 'MONTHLY', subscriptionCurrentPeriodEnd: periodEnd });
    const annual = await organisation({ createdAt, subscriptionTier: 'ELEVATE', subscriptionPeriod: 'ANNUAL', subscriptionCurrentPeriodEnd: periodEnd });
    const free = await organisation({ createdAt });
    const ids = [custom, customNoDate, customEnded, paid, annual, free].map((t) => t.id);

    await runAnchorBackfill(ids);
    expect(await anchorOf(custom.id)).toEqual(assignedAt);
    expect(await anchorOf(customNoDate.id)).toEqual(createdAt);
    expect(await anchorOf(customEnded.id)).toEqual(createdAt);
    expect(await anchorOf(paid.id)).toEqual(periodEnd);
    expect(await anchorOf(annual.id)).toEqual(periodEnd);
    expect(await anchorOf(free.id)).toEqual(createdAt);
  }, 60_000);
});

describe('new organisations, assignments and subscriptions', () => {
  it('sign-up records the creator and anchors the credit periods on the sign-up date', async () => {
    mockVerifyIdToken.mockImplementation(async (token: string) => ({ uid: token, email: `${token}@test.invalid` }));
    const uid = `t14-signup-${randomUUID()}`;
    const res = await request(app)
      .post('/api/auth/register')
      .set('Authorization', `Bearer ${uid}`)
      .send({ username: 'New Owner', tenantName: `T14 Signup ${randomUUID().slice(0, 8)}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const tenantId = res.body.data.tenant.id as string;
    tenantIds.push(tenantId);

    const user = await prisma.user.findUniqueOrThrow({ where: { firebaseUid: uid } });
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.creatorUserId).toBe(user.id);
    expect(user.role).toBe('TENANT_ADMIN');
    expect(tenant.creditPeriodAnchorAt).toEqual(tenant.createdAt);
  }, 60_000);

  it('a new custom tier assignment anchors on its date; a new end date on the same tier keeps it; another tier moves it', async () => {
    installFirebaseMock();
    const first = await createCustomTier();
    const second = await createCustomTier();
    customTierIds.push(first.id, second.id);
    const tenant = await organisation({ creditPeriodAnchorAt: new Date('2026-01-05T00:00:00Z') });
    const assign = (customTierId: string, endsAt: string | null = null) =>
      request(app).put(`/api/admin/tenants/${tenant.id}/custom-tier`).set(headersFor(superAdmin)).send({ customTierId, endsAt });

    const before = Date.now();
    const assigned = await assign(first.id);
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    const anchored = (await anchorOf(tenant.id))!;
    expect(anchored.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(anchored).toEqual((await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } })).customTierAssignedAt);

    // The same tier with an end date: the period date stays.
    const endDate = new Date(Date.now() + 40 * 24 * 3600_000).toISOString().slice(0, 10);
    expect((await assign(first.id, endDate)).status).toBe(200);
    expect(await anchorOf(tenant.id)).toEqual(anchored);

    // Another tier: a new assignment.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await assign(second.id)).status).toBe(200);
    expect((await anchorOf(tenant.id))!.getTime()).toBeGreaterThan(anchored.getTime());
  }, 60_000);

  it('the super admin\'s tenant view shows the creator, read only; an organisation\'s own /me doesn\'t', async () => {
    installFirebaseMock();
    const tenant = await organisation();
    const owner = await createActor('TENANT_ADMIN', tenant.id);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: owner.id } });

    const view = await request(app).get(`/api/tenants/${tenant.id}`).set(headersFor(superAdmin));
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.body.data.creatorUserId).toBe(owner.id);

    const none = await organisation();
    expect((await request(app).get(`/api/tenants/${none.id}`).set(headersFor(superAdmin))).body.data.creatorUserId).toBeNull();

    const me = await request(app).get('/api/tenants/me').set(headersFor(owner));
    expect(me.status).toBe(200);
    expect(me.body.data).not.toHaveProperty('creatorUserId');
  }, 60_000);
});

describe('a subscription that starts a paid plan', () => {
  beforeEach(() => {
    installAuth();
    usePlanCodes();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanupPayments();
  }, 120_000);

  const createSub = (email: string, plan: string, nextPaymentDate: string) => {
    const sub = fakePaystack.addSubscription({
      email,
      plan_code: plan,
      plan_amount: fakePaystack.planAmounts.get(plan)!,
      next_payment_date: nextPaymentDate,
    });
    return sendWebhook('subscription.create', fakePaystack.subscriptionCreateData(sub));
  };

  it('from Free: the anchor is the billing date Paystack gave; an upgrade to another paid plan keeps it', async () => {
    const t = await createPaymentsTenant();
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { creditPeriodAnchorAt: new Date('2026-01-05T00:00:00Z') } });

    const res = await createSub(t.email, PLAN.CELEBRATE_MONTHLY, '2027-02-17T06:00:00.000Z');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const subscribed = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    expect(subscribed.subscriptionTier).toBe('CELEBRATE');
    expect(subscribed.creditPeriodAnchorAt).toEqual(new Date('2027-02-17T06:00:00.000Z'));

    // A plan change: the new subscription was asked for (pending tier and
    // period), and its own billing date is ignored for the credit periods.
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { subscriptionPendingTier: 'ELEVATE', subscriptionPendingPeriod: 'MONTHLY' } });
    await createSub(t.email, PLAN.ELEVATE_MONTHLY, '2027-03-02T06:00:00.000Z');
    const upgraded = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    expect(upgraded.subscriptionTier).toBe('ELEVATE');
    expect(upgraded.creditPeriodAnchorAt).toEqual(new Date('2027-02-17T06:00:00.000Z'));
  }, 60_000);

  it('from a custom tier (a trial converting): the anchor moves to the billing date, even over a cancelled paid plan still in its period', async () => {
    const tier = await createCustomTier();
    customTierIds.push(tier.id);
    const t = await createPaymentsTenant();
    // Put on the custom tier after cancelling Celebrate: the billing state
    // still says Celebrate until its period ends (custom-tier.service.ts
    // resets billing only for a subscription that would renew).
    await prisma.tenant.update({
      where: { id: t.tenantId },
      data: {
        customTierId: tier.id,
        customTierAssignedAt: new Date(),
        creditPeriodAnchorAt: new Date('2026-01-05T00:00:00Z'),
        subscriptionTier: 'CELEBRATE',
        subscriptionPeriod: 'MONTHLY',
        subscriptionCancelAtPeriodEnd: true,
        subscriptionCurrentPeriodEnd: new Date(Date.now() + 10 * 24 * 3600_000),
        paystackSubscriptionCode: `SUB_t14_old_${randomUUID().slice(0, 8)}`,
      },
    });

    await createSub(t.email, PLAN.ELEVATE_ANNUAL, '2027-12-09T06:00:00.000Z');
    const subscribed = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    expect(subscribed.customTierId).toBeNull();
    expect(subscribed.creditPeriodAnchorAt).toEqual(new Date('2027-12-09T06:00:00.000Z'));
  }, 60_000);
});
