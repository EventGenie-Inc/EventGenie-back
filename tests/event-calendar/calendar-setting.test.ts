import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { type SubscriptionTier } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, deleteTenantsDeep, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { planValuesFromConfig } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { TIER_CONFIGS } from '../../prisma/seed-steps.js';
import { createOrganisation, createCalendarEvent, calendar, prisma } from './helpers.js';

// ─────────────────────────────────────────
//  eventCalendarEnabled, the events calendar's plan setting
//
//  Starts on for Celebrate and Elevate, off for Free (and existing custom
//  tiers on); the super admin switches it per standard tier and per custom
//  tier, audit-logged; the organisation's plan decides (a custom tier its
//  own), and an Event Pass never unlocks it. /me carries it; an event's own
//  plan settings don't.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
const asSuper = () => headersFor(superAdmin);

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { eventCalendarEnabled: false });
  await writeTierConfig('CELEBRATE', { eventCalendarEnabled: true });
  await writeTierConfig('ELEVATE', { eventCalendarEnabled: true });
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

const status = async (actor: Actor) => (await calendar(actor, '2027-03-01', '2027-03-31')).status;

describe('the starting values', () => {
  it('the migration: Celebrate and Elevate on, Free off, every existing custom tier on; a new column defaults off', () => {
    const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261207090000_event_calendar_setting/migration.sql'), 'utf8')
      .replace(/--.*$/gm, '');
    const tierValue = (tier: SubscriptionTier) =>
      new RegExp(`UPDATE "SubscriptionTierConfig" SET "eventCalendarEnabled" = (true|false) WHERE "tier" = '${tier}';`).exec(sql)?.[1];
    // That migration predates Ticket 14 Round 2: its 'SPARK' is the free plan,
    // now FREE (the value was renamed in place).
    expect(tierValue('SPARK')).toBe('false');
    expect(tierValue('CELEBRATE')).toBe('true');
    expect(tierValue('ELEVATE')).toBe('true');
    expect(sql).toMatch(/UPDATE "CustomTier" SET "eventCalendarEnabled" = true;/);
    expect(sql).toMatch(/ADD COLUMN "eventCalendarEnabled" BOOLEAN NOT NULL DEFAULT false;[\s\S]*ADD COLUMN "eventCalendarEnabled" BOOLEAN NOT NULL DEFAULT false;/);
    // Additive only.
    expect(sql).not.toMatch(/\b(DROP|DELETE|RENAME|ALTER COLUMN)\b/i);
  });

  it('a standard tier with no config row: on except Free (the same rule)', () => {
    expect(planValuesFromConfig(null, 'FREE').eventCalendarEnabled).toBe(false);
    expect(planValuesFromConfig(null, 'CELEBRATE').eventCalendarEnabled).toBe(true);
    expect(planValuesFromConfig(null, 'ELEVATE').eventCalendarEnabled).toBe(true);
  });

  it('the seed: Celebrate and Elevate on, Free (and Spark, its copy) off', () => {
    // The seed's values (prisma/seed-steps.ts since Ticket 14 Round 2).
    const value = (tier: SubscriptionTier) => TIER_CONFIGS.find((c) => c.tier === tier)?.eventCalendarEnabled;
    expect(value('FREE')).toBe(false);
    expect(value('SPARK')).toBe(false);
    expect(value('CELEBRATE')).toBe(true);
    expect(value('ELEVATE')).toBe(true);
  });

  it('organisations on each plan, as configured: Free refused, Celebrate and Elevate allowed', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    expect(await status(free.admin)).toBe(403);
    expect(await status(celebrate.admin)).toBe(200);
    expect(await status(elevate.admin)).toBe(200);
  }, 60_000);
});

describe('the organisation\'s plan decides', () => {
  it('a custom tier\'s own value overrides the billing tier, both ways', async () => {
    const on = await createCustomTier({ eventCalendarEnabled: true });
    const off = await createCustomTier({ eventCalendarEnabled: false });
    customTierIds.push(on.id, off.id);

    const freeOnCustom = await createOrganisation(tenantIds, 'FREE');
    await onCustomTier(freeOnCustom.tenantId, on.id);
    expect(await status(freeOnCustom.admin)).toBe(200);

    const elevateOnCustom = await createOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(elevateOnCustom.tenantId, off.id);
    const refused = await calendar(elevateOnCustom.admin, '2027-03-01', '2027-03-31');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EVENT_CALENDAR_NOT_ON_PLAN');
    // A custom tier's refusal names its plan, never a plan to buy.
    expect(refused.body.message).toContain(off.name);

    // After its end date, the billing tier again.
    await onCustomTier(freeOnCustom.tenantId, on.id, new Date(Date.now() - 60_000));
    expect(await status(freeOnCustom.admin)).toBe(403);
  }, 60_000);

  it('an Event Pass never unlocks it, not even a Large one, and an event\'s plan settings leave it out', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds, 'FREE');
    const event = await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10' }]);
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId, passTier: 'LARGE' } });
    expect(await status(admin)).toBe(403);

    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(admin));
    expect(detail.status).toBe(200);
    expect(detail.body.data.plan.passActive).toBe(true);
    expect(detail.body.data.plan.settings).not.toHaveProperty('eventCalendarEnabled');
  }, 60_000);

  it('/me carries it from the organisation\'s plan, and leaves it out while the feature is off', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    const me = async (actor: Actor) => (await request(app).get('/api/tenants/me').set(headersFor(actor))).body.data.planSettings;
    expect((await me(free.admin)).eventCalendarEnabled).toBe(false);
    expect((await me(elevate.admin)).eventCalendarEnabled).toBe(true);
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect(await me(elevate.admin)).not.toHaveProperty('eventCalendarEnabled');
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);
});

describe('the super admin switches it', () => {
  it('per standard tier: PUT /api/subscription-tiers/:tier, audit-logged, and the calendar follows at once', async () => {
    const { admin } = await createOrganisation(tenantIds, 'FREE');
    expect(await status(admin)).toBe(403);

    const on = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ eventCalendarEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data.eventCalendarEnabled).toBe(true);
    expect(await status(admin)).toBe(200);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'TIER_CONFIG_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.tenantId).toBeNull();
    expect(entry.details).toMatchObject({ tier: 'FREE', before: { eventCalendarEnabled: false }, after: { eventCalendarEnabled: true } });

    const off = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ eventCalendarEnabled: false });
    expect(off.body.data.eventCalendarEnabled).toBe(false);
    expect(await status(admin)).toBe(403);

    expect((await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ eventCalendarEnabled: 'yes' })).status).toBe(422);
  }, 60_000);

  it('per custom tier: PUT /api/admin/custom-tiers/:id, audit-logged, and on create', async () => {
    const tier = await createCustomTier({ eventCalendarEnabled: false });
    customTierIds.push(tier.id);
    const { tenantId, admin } = await createOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(tenantId, tier.id);
    expect(await status(admin)).toBe(403);

    const on = await request(app).put(`/api/admin/custom-tiers/${tier.id}`).set(asSuper()).send({ eventCalendarEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data.eventCalendarEnabled).toBe(true);
    expect(await status(admin)).toBe(200);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'CUSTOM_TIER_UPDATED', details: { path: ['customTierId'], equals: tier.id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ changed: ['eventCalendarEnabled'], before: { eventCalendarEnabled: false }, after: { eventCalendarEnabled: true } });

    expect((await request(app).put(`/api/admin/custom-tiers/${tier.id}`).set(asSuper()).send({ eventCalendarEnabled: 1 })).status).toBe(422);

    // A new custom tier: off unless sent.
    const plain = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Calendar off ${Date.now()}` });
    const withIt = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Calendar on ${Date.now()}`, eventCalendarEnabled: true });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    customTierIds.push(plain.body.data.id, withIt.body.data.id);
    expect(plain.body.data.eventCalendarEnabled).toBe(false);
    expect(withIt.body.data.eventCalendarEnabled).toBe(true);
  }, 60_000);
});
