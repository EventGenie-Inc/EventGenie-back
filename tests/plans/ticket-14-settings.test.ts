import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createTenant, installFirebaseMock, headersFor, deleteTenantsDeep, createEventWithDay, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import {
  PLAN_LIMIT_KEYS,
  planValuesFromConfig,
  resolveEventPlan,
  resolveTenantPlan,
  type TenantPlanState,
} from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { type EntitlementDerivableEvent } from '../../src/modules/event-pass/event-entitlement.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 1: the four new plan settings (maxSeats, emailCredits,
//  reminderRoundsPerPeriod, announcementsPerPeriod)
//
//  On SubscriptionTierConfig and CustomTier, through the one settings list
//  (PLAN_LIMIT_KEYS): saved and audit-logged by the super admin, resolved
//  for a tenant (custom tier) and an event (grant, Event Pass), sent on /me,
//  left off an event's own plan view. Empty means unlimited (null), 0 means
//  none (0, never turned into null). The migration is additive and starts
//  every row empty.
// ─────────────────────────────────────────

const NEW_KEYS = ['maxSeats', 'emailCredits', 'reminderRoundsPerPeriod', 'announcementsPerPeriod'] as const;

const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
const asSuper = () => headersFor(superAdmin);

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE');
  await writeTierConfig('CELEBRATE', { maxSeats: 3, emailCredits: 0, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 4 });
  await writeTierConfig('ELEVATE', { maxSeats: 10, emailCredits: 500, reminderRoundsPerPeriod: null, announcementsPerPeriod: 1 });
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
});

const stateOn = (tier: 'FREE' | 'CELEBRATE' | 'ELEVATE', customTierId: string | null = null): TenantPlanState => ({
  subscriptionTier: tier,
  subscriptionCancelAtPeriodEnd: false,
  subscriptionCurrentPeriodEnd: null,
  onceOffTier: null,
  onceOffStartsAt: null,
  onceOffEndsAt: null,
  subscriptionGraceStartedAt: null,
  customTierId,
  customTierEndsAt: null,
});

const eventWith = (over: Partial<EntitlementDerivableEvent> = {}): EntitlementDerivableEvent => ({
  tenantId: 'not-read',
  eventPass: null,
  eventDays: [],
  grantedTier: null,
  grantedCustomTierId: null,
  grantedInvitationDesigns: false,
  ...over,
});

const pick = (values: Record<string, unknown>) => Object.fromEntries(NEW_KEYS.map((k) => [k, values[k]]));

describe('the migration and the settings list', () => {
  it('adds the four columns to both plan tables, nullable, with CHECK >= 0, and nothing but additions and backfills', () => {
    const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261209170000_ticket_14_round_1/migration.sql'), 'utf8')
      .replace(/--.*$/gm, '');
    for (const table of ['SubscriptionTierConfig', 'CustomTier']) {
      for (const key of NEW_KEYS) {
        expect(sql).toMatch(new RegExp(`ALTER TABLE "${table}"[\\s\\S]*ADD COLUMN "${key}" INTEGER,?`));
        expect(sql).toContain(`"${table}_${key}_nonnegative" CHECK ("${key}" IS NULL OR "${key}" >= 0)`);
      }
    }
    // Additive: no column is dropped, renamed or changed, no row deleted, no
    // default on the new settings (they start null: unlimited).
    // (The foreign key's "ON DELETE SET NULL" is not a deletion.)
    expect(sql.replace(/ON DELETE SET NULL/g, '')).not.toMatch(/\b(DROP|DELETE|RENAME|ALTER COLUMN|TRUNCATE)\b/i);
    expect(sql).not.toMatch(/"(maxSeats|emailCredits|reminderRoundsPerPeriod|announcementsPerPeriod)" INTEGER (NOT NULL|DEFAULT)/);
    // The only UPDATEs are the Tenant backfills (the creator's two steps, the anchor).
    expect([...sql.matchAll(/UPDATE "(\w+)"/g)].map((m) => m[1])).toEqual(['Tenant', 'Tenant', 'Tenant']);
  });

  it('every new setting is on the one list, so standard tiers, custom tiers, grants and passes all read it', () => {
    for (const key of NEW_KEYS) expect(PLAN_LIMIT_KEYS).toContain(key);
    expect(PLAN_LIMIT_KEYS).toContain('maxSmsPerMonth');
    // No second SMS setting.
    expect(PLAN_LIMIT_KEYS.filter((k) => /sms/i.test(k))).toEqual(['maxSmsPerMonth']);
  });

  it('a tier with no row, and a new custom tier: unlimited (null)', async () => {
    expect(pick(planValuesFromConfig(null, 'FREE'))).toEqual({ maxSeats: null, emailCredits: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null });
    const res = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `T14 plain ${Date.now()}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    customTierIds.push(res.body.data.id);
    expect(pick(res.body.data)).toEqual({ maxSeats: null, emailCredits: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null });
  }, 60_000);
});

describe('the super admin saves them, audit-logged', () => {
  it('a standard tier: numbers, 0 kept as 0, blank and null as unlimited, before/after in the audit', async () => {
    const restore = await saveTierConfigs(['FREE']);
    try {
      await writeTierConfig('FREE');
      const res = await request(app)
        .put('/api/subscription-tiers/FREE')
        .set(asSuper())
        .send({ maxSeats: 0, emailCredits: 250, reminderRoundsPerPeriod: '', announcementsPerPeriod: null });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(pick(res.body.data)).toEqual({ maxSeats: 0, emailCredits: 250, reminderRoundsPerPeriod: null, announcementsPerPeriod: null });

      const row = await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'FREE' } });
      expect(pick(row)).toEqual({ maxSeats: 0, emailCredits: 250, reminderRoundsPerPeriod: null, announcementsPerPeriod: null });

      const entry = await prisma.adminAuditEntry.findFirstOrThrow({
        where: { actorUserId: superAdmin.id, action: 'TIER_CONFIG_UPDATED' },
        orderBy: { createdAt: 'desc' },
      });
      expect(entry.details).toMatchObject({
        tier: 'FREE',
        before: { maxSeats: null, emailCredits: null },
        after: { maxSeats: 0, emailCredits: 250, reminderRoundsPerPeriod: null, announcementsPerPeriod: null },
      });

      // Left out: unchanged.
      const other = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ maxEvents: 4 });
      expect(pick(other.body.data)).toEqual({ maxSeats: 0, emailCredits: 250, reminderRoundsPerPeriod: null, announcementsPerPeriod: null });
    } finally {
      await restore();
    }
  }, 60_000);

  it('refuses what isn\'t a whole number of 0 or more (422, never a 500), for each setting', async () => {
    const restore = await saveTierConfigs(['FREE']);
    try {
      await writeTierConfig('FREE');
      for (const key of NEW_KEYS) {
        for (const bad of [-1, 1.5, 'ten', 2_147_483_648, true]) {
          const res = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ [key]: bad });
          expect(res.status, `${key}=${String(bad)}: ${JSON.stringify(res.body)}`).toBe(422);
        }
      }
      const max = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ emailCredits: 2_147_483_647 });
      expect(max.status).toBe(200);
      expect(max.body.data.emailCredits).toBe(2_147_483_647);
    } finally {
      await restore();
    }
  }, 120_000);

  it('a custom tier: on create and edit, the same rules, audit-logged with what changed', async () => {
    const created = await request(app)
      .post('/api/admin/custom-tiers')
      .set(asSuper())
      .send({ name: `T14 team ${Date.now()}`, maxSeats: 5, emailCredits: 0, reminderRoundsPerPeriod: 3, announcementsPerPeriod: '' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    customTierIds.push(created.body.data.id);
    expect(pick(created.body.data)).toEqual({ maxSeats: 5, emailCredits: 0, reminderRoundsPerPeriod: 3, announcementsPerPeriod: null });

    const id = created.body.data.id as string;
    const edited = await request(app).put(`/api/admin/custom-tiers/${id}`).set(asSuper()).send({ maxSeats: null, announcementsPerPeriod: 0 });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(pick(edited.body.data)).toEqual({ maxSeats: null, emailCredits: 0, reminderRoundsPerPeriod: 3, announcementsPerPeriod: 0 });

    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'CUSTOM_TIER_UPDATED', details: { path: ['customTierId'], equals: id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({
      before: { maxSeats: 5, announcementsPerPeriod: null },
      after: { maxSeats: null, announcementsPerPeriod: 0 },
    });
    expect((entry.details as { changed: string[] }).changed.sort()).toEqual(['announcementsPerPeriod', 'maxSeats']);

    for (const bad of [-3, 0.5, 'many']) {
      expect((await request(app).put(`/api/admin/custom-tiers/${id}`).set(asSuper()).send({ reminderRoundsPerPeriod: bad })).status).toBe(422);
    }
  }, 60_000);
});

describe('resolved like every other limit', () => {
  it('a standard tier: its own values, 0 as 0 and null as null', async () => {
    const plan = await resolveTenantPlan(stateOn('CELEBRATE'));
    expect(pick(plan.values)).toEqual({ maxSeats: 3, emailCredits: 0, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 4 });
    const elevate = await resolveTenantPlan(stateOn('ELEVATE'));
    expect(pick(elevate.values)).toEqual({ maxSeats: 10, emailCredits: 500, reminderRoundsPerPeriod: null, announcementsPerPeriod: 1 });
  }, 60_000);

  it('a custom tier overrides the billing tier with its own values, both ways', async () => {
    const tier = await createCustomTier({ maxSeats: 0, emailCredits: null, reminderRoundsPerPeriod: 9, announcementsPerPeriod: 0 });
    customTierIds.push(tier.id);
    const plan = await resolveTenantPlan(stateOn('ELEVATE', tier.id));
    expect(plan.customTier?.id).toBe(tier.id);
    expect(pick(plan.values)).toEqual({ maxSeats: 0, emailCredits: null, reminderRoundsPerPeriod: 9, announcementsPerPeriod: 0 });
  }, 60_000);

  it('an Event Pass on a standard tier: the pass\'s tier as a whole (Large: Elevate\'s values)', async () => {
    const plan = await resolveEventPlan(stateOn('CELEBRATE'), eventWith({ eventPass: { passTier: 'LARGE' } }));
    expect(pick(plan.values)).toEqual({ maxSeats: 10, emailCredits: 500, reminderRoundsPerPeriod: null, announcementsPerPeriod: 1 });
    // A Small pass maps to Celebrate: the tenant's own.
    const small = await resolveEventPlan(stateOn('CELEBRATE'), eventWith({ eventPass: { passTier: 'SMALL' } }));
    expect(pick(small.values)).toEqual({ maxSeats: 3, emailCredits: 0, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 4 });
  }, 60_000);

  it('a custom tier with a pass: per setting, the more generous (a larger number, and unlimited beats any)', async () => {
    const tier = await createCustomTier({ maxSeats: 2, emailCredits: null, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 6 });
    customTierIds.push(tier.id);
    const plan = await resolveEventPlan(stateOn('FREE', tier.id), eventWith({ eventPass: { passTier: 'LARGE' } }));
    expect(pick(plan.values)).toEqual({ maxSeats: 10, emailCredits: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: 6 });
  }, 60_000);

  it('a granted event: per setting, the more generous of the tenant\'s plan and the grant\'s', async () => {
    const granted = await createCustomTier({ maxSeats: 1, emailCredits: null, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 7 });
    customTierIds.push(granted.id);
    const plan = await resolveEventPlan(stateOn('CELEBRATE'), eventWith({ grantedCustomTierId: granted.id }));
    expect(pick(plan.values)).toEqual({ maxSeats: 3, emailCredits: null, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 7 });

    const byTier = await resolveEventPlan(stateOn('CELEBRATE'), eventWith({ grantedTier: 'ELEVATE' }));
    expect(pick(byTier.values)).toEqual({ maxSeats: 10, emailCredits: 500, reminderRoundsPerPeriod: null, announcementsPerPeriod: 4 });
  }, 60_000);
});

describe('sent to the frontend', () => {
  it('/me carries all four from the organisation\'s plan; seats go with teamMembers, announcements with announcements', async () => {
    const tenant = await createTenant();
    tenantIds.push(tenant.id);
    await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'CELEBRATE' } });
    const admin = await createActor('TENANT_ADMIN', tenant.id);
    const me = async () => (await request(app).get('/api/tenants/me').set(headersFor(admin))).body.data.planSettings;

    expect(pick(await me())).toEqual({ maxSeats: 3, emailCredits: 0, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 4 });

    vi.stubEnv('FEATURES_DISABLED', 'teamMembers,announcements');
    try {
      const settings = await me();
      expect(settings).not.toHaveProperty('maxSeats');
      expect(settings).not.toHaveProperty('announcementsPerPeriod');
      expect(settings.emailCredits).toBe(0);
      expect(settings.reminderRoundsPerPeriod).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }

    // A custom tier: its own.
    const tier = await createCustomTier({ maxSeats: 8, emailCredits: 40, reminderRoundsPerPeriod: null, announcementsPerPeriod: 0 });
    customTierIds.push(tier.id);
    await onCustomTier(tenant.id, tier.id);
    expect(pick(await me())).toEqual({ maxSeats: 8, emailCredits: 40, reminderRoundsPerPeriod: null, announcementsPerPeriod: 0 });
  }, 60_000);

  it('an event\'s own plan settings leave them out: they are the organisation\'s', async () => {
    const tenant = await createTenant();
    tenantIds.push(tenant.id);
    const admin = await createActor('TENANT_ADMIN', tenant.id);
    const { event } = await createEventWithDay(tenant.id, admin.id);
    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(admin));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    for (const key of NEW_KEYS) expect(detail.body.data.plan.settings).not.toHaveProperty(key);
  }, 60_000);
});
