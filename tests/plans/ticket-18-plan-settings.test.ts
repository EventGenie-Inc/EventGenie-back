import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type SubscriptionTier } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, deleteTenantsDeep, createEventWithDay, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createOrganisation, prisma } from '../event-calendar/helpers.js';
import { planValuesFromConfig, resolveTenantPlan, resolveEventPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { TIER_CONFIGS } from '../../prisma/seed-steps.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 1: the two public-website plan settings
//
//  publicEventsOnWebsite (on for Celebrate and Elevate) and
//  publicVendorListing (on for Elevate), added like every plan setting:
//  per standard tier and per custom tier, audit-logged, resolved through
//  effective-plan.util.ts (the organisation's plan; a custom tier its own),
//  on /me and /api/config/plans, left out while publicWebsite is off, never
//  on an event's own plan settings.
// ─────────────────────────────────────────

const KEYS = ['publicEventsOnWebsite', 'publicVendorListing'] as const;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
const asSuper = () => headersFor(superAdmin);

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { publicEventsOnWebsite: false, publicVendorListing: false });
  await writeTierConfig('SPARK', { publicEventsOnWebsite: false, publicVendorListing: false });
  await writeTierConfig('CELEBRATE', { publicEventsOnWebsite: true, publicVendorListing: false });
  await writeTierConfig('ELEVATE', { publicEventsOnWebsite: true, publicVendorListing: true });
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

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

const me = async (actor: Actor) => {
  const res = await request(app).get('/api/tenants/me').set(headersFor(actor));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.planSettings as Record<string, unknown>;
};

describe('the starting values', () => {
  const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261223203500_ticket_18_foundations/migration.sql'), 'utf8').replace(/--.*$/gm, '');

  it('the migration: events Celebrate and Elevate, vendors Elevate; custom tiers events where public events are on; additive', () => {
    expect(sql).toMatch(/UPDATE "SubscriptionTierConfig" SET "publicEventsOnWebsite" = true WHERE "tier" IN \('CELEBRATE', 'ELEVATE'\);/);
    expect(sql).toMatch(/UPDATE "SubscriptionTierConfig" SET "publicVendorListing" = true WHERE "tier" = 'ELEVATE';/);
    expect(sql).toMatch(/UPDATE "CustomTier" SET "publicEventsOnWebsite" = true WHERE "publicEventsEnabled" = true;/);
    expect(sql).not.toMatch(/UPDATE "CustomTier" SET "publicVendorListing"/);
    for (const table of ['SubscriptionTierConfig', 'CustomTier']) {
      for (const key of KEYS) {
        expect(sql).toContain(`ALTER TABLE "${table}" ADD COLUMN "${key}" BOOLEAN NOT NULL DEFAULT false;`);
      }
    }
    expect(sql).toContain('ALTER TABLE "Event" ADD COLUMN "showOnWebsite" BOOLEAN NOT NULL DEFAULT false;');
    // (The foreign key's ON DELETE RESTRICT is no deletion.)
    expect(sql.replace(/ON DELETE RESTRICT/g, '')).not.toMatch(/\b(DROP|DELETE|RENAME|ALTER COLUMN)\b/i);
    // Only the plan settings are filled in: no event is put on the website.
    expect(sql).not.toMatch(/UPDATE "Event"/);
  });

  it('a standard tier with no row: events on except Free and Spark; vendors off on every tier', () => {
    const value = (tier: SubscriptionTier) => planValuesFromConfig(null, tier);
    expect(value('FREE').publicEventsOnWebsite).toBe(false);
    expect(value('SPARK').publicEventsOnWebsite).toBe(false);
    expect(value('CELEBRATE').publicEventsOnWebsite).toBe(true);
    expect(value('ELEVATE').publicEventsOnWebsite).toBe(true);
    for (const tier of ['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'] as const) expect(value(tier).publicVendorListing).toBe(false);
  });

  it('the seed: as the migration', () => {
    const seeded = (tier: SubscriptionTier) => TIER_CONFIGS.find((c) => c.tier === tier)!;
    expect(KEYS.map((k) => seeded('FREE')[k])).toEqual([false, false]);
    expect(KEYS.map((k) => seeded('SPARK')[k])).toEqual([false, false]);
    expect(KEYS.map((k) => seeded('CELEBRATE')[k])).toEqual([true, false]);
    expect(KEYS.map((k) => seeded('ELEVATE')[k])).toEqual([true, true]);
  });
});

describe('resolved through the effective plan, the organisation\'s', () => {
  it('/me carries each from the plan: Free none, Celebrate events, Elevate both', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    expect(await me(free.admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });
    expect(await me(celebrate.admin)).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: false });
    expect(await me(elevate.admin)).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });
  }, 60_000);

  it('a custom tier\'s own values override the billing tier, both ways; after its end, the billing tier again', async () => {
    const both = await createCustomTier({ publicEventsOnWebsite: true, publicVendorListing: true } as never);
    const none = await createCustomTier({ publicEventsOnWebsite: false, publicVendorListing: false } as never);
    customTierIds.push(both.id, none.id);

    const freeOnBoth = await createOrganisation(tenantIds, 'FREE');
    await onCustomTier(freeOnBoth.tenantId, both.id);
    expect(await me(freeOnBoth.admin)).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });

    const elevateOnNone = await createOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(elevateOnNone.tenantId, none.id);
    expect(await me(elevateOnNone.admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });

    // A custom plan can list vendors without being Elevate.
    const vendorsOnly = await createCustomTier({ publicEventsOnWebsite: false, publicVendorListing: true } as never);
    customTierIds.push(vendorsOnly.id);
    const celebrateOnVendors = await createOrganisation(tenantIds, 'CELEBRATE');
    await onCustomTier(celebrateOnVendors.tenantId, vendorsOnly.id);
    expect(await me(celebrateOnVendors.admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: true });

    await onCustomTier(freeOnBoth.tenantId, both.id, new Date(Date.now() - 60_000));
    expect(await me(freeOnBoth.admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });
  }, 60_000);

  it('the tenant\'s plan only: an event\'s plan settings leave both out, and an Event Pass doesn\'t give them to the organisation', async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds, 'FREE');
    const { event } = await createEventWithDay(tenantId, admin.id);
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId, passTier: 'LARGE' } });
    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(admin));
    expect(detail.status).toBe(200);
    expect(detail.body.data.plan.passActive).toBe(true);
    for (const key of KEYS) expect(detail.body.data.plan.settings).not.toHaveProperty(key);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect((await resolveTenantPlan(tenant)).values).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });
    // The event's own plan is raised by the pass (Elevate's values), but
    // nothing reads these two from it (event-switches.service.ts reads the
    // tenant's).
    const withPass = await prisma.event.findUniqueOrThrow({ where: { id: event.id }, include: { eventPass: true, eventDays: true } });
    expect((await resolveEventPlan(tenant, withPass)).values.publicEventsOnWebsite).toBe(true);
    expect(await me(admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });
  }, 60_000);

  it('left out of /me while publicWebsite is off', async () => {
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const settings = await me(elevate.admin);
    for (const key of KEYS) expect(settings).not.toHaveProperty(key);
    expect(settings).toHaveProperty('publicEventsEnabled');
  }, 60_000);
});

describe('the super admin switches them', () => {
  it('per standard tier: audit-logged, and the plan follows at once; anything but true or false is a 422', async () => {
    const { admin } = await createOrganisation(tenantIds, 'FREE');
    expect(await me(admin)).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });

    const on = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ publicEventsOnWebsite: true, publicVendorListing: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });
    expect(await me(admin)).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'TIER_CONFIG_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.tenantId).toBeNull();
    expect(entry.details).toMatchObject({
      tier: 'FREE',
      before: { publicEventsOnWebsite: false, publicVendorListing: false },
      after: { publicEventsOnWebsite: true, publicVendorListing: true },
    });

    const one = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ publicVendorListing: false });
    expect(one.body.data).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: false });

    for (const key of KEYS) {
      for (const bad of ['yes', 1, null]) {
        const res = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ [key]: bad });
        expect(res.status, `${key}=${JSON.stringify(bad)}`).toBe(422);
      }
    }
    expect((await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'FREE' } })).publicEventsOnWebsite).toBe(true);
    await writeTierConfig('FREE', { publicEventsOnWebsite: false, publicVendorListing: false });
  }, 60_000);

  it('a standard tier made without them: events by the no-row rule, vendors off', async () => {
    const saved = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'SPARK' } });
    await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
    try {
      const body = { tier: 'SPARK', emailEnabled: true, smsEnabled: false, vendorMarketplace: false, memoryHubEnabled: false, guestExportEnabled: false };
      const res = await request(app).post('/api/subscription-tiers').set(asSuper()).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
      const celebrateLike = await request(app).post('/api/subscription-tiers').set(asSuper()).send({ ...body, publicVendorListing: true });
      expect(celebrateLike.body.data).toMatchObject({ publicVendorListing: true });
    } finally {
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
      if (saved) await prisma.subscriptionTierConfig.create({ data: saved });
    }
  }, 60_000);

  it('per custom tier: on create (off unless sent) and edit, audit-logged; a bad value is a 422', async () => {
    const plain = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Website off ${Date.now()}` });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    customTierIds.push(plain.body.data.id);
    expect(plain.body.data).toMatchObject({ publicEventsOnWebsite: false, publicVendorListing: false });

    const withThem = await request(app)
      .post('/api/admin/custom-tiers')
      .set(asSuper())
      .send({ name: `Website on ${Date.now()}`, publicEventsOnWebsite: true, publicVendorListing: true });
    expect(withThem.status, JSON.stringify(withThem.body)).toBe(201);
    customTierIds.push(withThem.body.data.id);
    expect(withThem.body.data).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });

    const { tenantId, admin } = await createOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(tenantId, plain.body.data.id);
    expect(await me(admin)).toMatchObject({ publicVendorListing: false });

    const edit = await request(app).put(`/api/admin/custom-tiers/${plain.body.data.id}`).set(asSuper()).send({ publicVendorListing: true });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data.publicVendorListing).toBe(true);
    expect(await me(admin)).toMatchObject({ publicVendorListing: true, publicEventsOnWebsite: false });
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'CUSTOM_TIER_UPDATED', details: { path: ['customTierId'], equals: plain.body.data.id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ changed: ['publicVendorListing'], before: { publicVendorListing: false }, after: { publicVendorListing: true } });

    for (const key of KEYS) {
      const res = await request(app).put(`/api/admin/custom-tiers/${plain.body.data.id}`).set(asSuper()).send({ [key]: 'on' });
      expect(res.status, key).toBe(422);
      expect(res.body.message).toContain("e-velope's website");
    }
  }, 60_000);
});

describe('GET /api/config/plans', () => {
  it('each plan carries both switches, as its settings resolve them', async () => {
    const res = await request(app).get('/api/config/plans');
    expect(res.status).toBe(200);
    const byTier = Object.fromEntries(
      res.body.data.plans.map((p: Record<string, unknown>) => [p['tier'], { publicEventsOnWebsite: p['publicEventsOnWebsite'], publicVendorListing: p['publicVendorListing'] }])
    );
    expect(byTier).toEqual({
      FREE: { publicEventsOnWebsite: false, publicVendorListing: false },
      SPARK: { publicEventsOnWebsite: false, publicVendorListing: false },
      CELEBRATE: { publicEventsOnWebsite: true, publicVendorListing: false },
      ELEVATE: { publicEventsOnWebsite: true, publicVendorListing: true },
    });

    // A super admin's change shows.
    await writeTierConfig('SPARK', { publicEventsOnWebsite: true, publicVendorListing: true });
    const after = await request(app).get('/api/config/plans');
    expect(after.body.data.plans.find((p: { tier: string }) => p.tier === 'SPARK')).toMatchObject({ publicEventsOnWebsite: true, publicVendorListing: true });
    await writeTierConfig('SPARK', { publicEventsOnWebsite: false, publicVendorListing: false });
  }, 60_000);

  it('left out while publicWebsite is off', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const res = await request(app).get('/api/config/plans');
    for (const plan of res.body.data.plans) {
      for (const key of KEYS) expect(plan).not.toHaveProperty(key);
      expect(plan).toHaveProperty('maxEvents');
    }
  }, 60_000);
});
