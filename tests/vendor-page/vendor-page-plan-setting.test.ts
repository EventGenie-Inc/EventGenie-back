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
import { planValuesFromConfig, resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { TIER_CONFIGS } from '../../prisma/seed-steps.js';

// ─────────────────────────────────────────
//  Ticket 21, Round 1: the plan setting vendorPublicPage
//
//  Added like Ticket 18's settings: per standard tier and per custom tier,
//  audit-logged, resolved through effective-plan.util.ts (the
//  organisation's plan; a custom tier its own), on /me and
//  /api/config/plans, left out while publicWebsite is off, never on an
//  event's own plan settings. On for Elevate, off elsewhere and with no row.
// ─────────────────────────────────────────

const KEY = 'vendorPublicPage';
const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
const asSuper = () => headersFor(superAdmin);

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { vendorPublicPage: false });
  await writeTierConfig('SPARK', { vendorPublicPage: false });
  await writeTierConfig('CELEBRATE', { vendorPublicPage: false });
  await writeTierConfig('ELEVATE', { vendorPublicPage: true });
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
  const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261224123500_ticket_21_vendor_page/migration.sql'), 'utf8').replace(/--.*$/gm, '');

  it('the migration: on for Elevate only, every existing custom tier off; additive', () => {
    expect(sql).toMatch(/UPDATE "SubscriptionTierConfig" SET "vendorPublicPage" = true WHERE "tier" = 'ELEVATE';/);
    expect(sql).not.toMatch(/UPDATE "CustomTier"/);
    for (const table of ['SubscriptionTierConfig', 'CustomTier']) {
      expect(sql).toContain(`ALTER TABLE "${table}" ADD COLUMN "vendorPublicPage" BOOLEAN NOT NULL DEFAULT false;`);
    }
    expect(sql).toContain('ALTER TABLE "VendorSpace" ADD COLUMN "publicPageEnabled" BOOLEAN NOT NULL DEFAULT false;');
    expect(sql).toContain('ALTER TABLE "VendorSpace" ADD COLUMN "pageSlug" TEXT;');
    expect(sql.replace(/ON DELETE RESTRICT/g, '')).not.toMatch(/\b(DROP|DELETE|RENAME|ALTER COLUMN)\b/i);
    // No space's page is switched on or named.
    expect(sql).not.toMatch(/UPDATE "VendorSpace"/);
  });

  it('a standard tier with no row: off on every tier', () => {
    for (const tier of ['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'] as const) expect(planValuesFromConfig(null, tier)[KEY]).toBe(false);
  });

  it('the seed: as the migration', () => {
    const seeded = (tier: SubscriptionTier) => TIER_CONFIGS.find((c) => c.tier === tier)!;
    expect(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'].map((t) => seeded(t as SubscriptionTier)[KEY])).toEqual([false, false, false, true]);
  });
});

describe("resolved through the effective plan, the organisation's", () => {
  it('/me carries it from the plan: Free and Celebrate off, Elevate on', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    expect((await me(free.admin))[KEY]).toBe(false);
    expect((await me(celebrate.admin))[KEY]).toBe(false);
    expect((await me(elevate.admin))[KEY]).toBe(true);
  }, 60_000);

  it("a custom tier's own value overrides the billing tier, both ways; after its end, the billing tier again", async () => {
    const on = await createCustomTier({ vendorPublicPage: true } as never);
    const off = await createCustomTier({ vendorPublicPage: false } as never);
    customTierIds.push(on.id, off.id);

    const freeOnOn = await createOrganisation(tenantIds, 'FREE');
    await onCustomTier(freeOnOn.tenantId, on.id);
    expect((await me(freeOnOn.admin))[KEY]).toBe(true);

    const elevateOnOff = await createOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(elevateOnOff.tenantId, off.id);
    expect((await me(elevateOnOff.admin))[KEY]).toBe(false);

    // Ended (an unpaid custom plan past its grace): the Free billing tier.
    await onCustomTier(freeOnOn.tenantId, on.id, new Date(Date.now() - 60_000));
    expect((await me(freeOnOn.admin))[KEY]).toBe(false);
  }, 60_000);

  it("the tenant's plan only: an event's plan settings leave it out, and an Event Pass doesn't give it", async () => {
    const { tenantId, admin } = await createOrganisation(tenantIds, 'FREE');
    const { event } = await createEventWithDay(tenantId, admin.id);
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId, passTier: 'LARGE' } });
    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(admin));
    expect(detail.status).toBe(200);
    expect(detail.body.data.plan.passActive).toBe(true);
    expect(detail.body.data.plan.settings).not.toHaveProperty(KEY);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect((await resolveTenantPlan(tenant)).values[KEY]).toBe(false);
    expect((await me(admin))[KEY]).toBe(false);
  }, 60_000);

  it('left out of /me while publicWebsite is off', async () => {
    const elevate = await createOrganisation(tenantIds, 'ELEVATE');
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const settings = await me(elevate.admin);
    expect(settings).not.toHaveProperty(KEY);
    expect(settings).toHaveProperty('vendorMarketplace');
  }, 60_000);
});

describe('the super admin switches it', () => {
  it('per standard tier: audit-logged, the plan follows at once; anything but true or false is a 422', async () => {
    const { admin } = await createOrganisation(tenantIds, 'CELEBRATE');
    expect((await me(admin))[KEY]).toBe(false);

    const on = await request(app).put('/api/subscription-tiers/CELEBRATE').set(asSuper()).send({ vendorPublicPage: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data[KEY]).toBe(true);
    expect((await me(admin))[KEY]).toBe(true);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'TIER_CONFIG_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ tier: 'CELEBRATE', before: { vendorPublicPage: false }, after: { vendorPublicPage: true } });

    for (const bad of ['yes', 1, null]) {
      const res = await request(app).put('/api/subscription-tiers/CELEBRATE').set(asSuper()).send({ vendorPublicPage: bad });
      expect(res.status, JSON.stringify(bad)).toBe(422);
      expect(res.body.message).toContain('Vendor public page');
    }
    await writeTierConfig('CELEBRATE', { vendorPublicPage: false });
  }, 60_000);

  it('a standard tier made without it: off; made with it: on', async () => {
    const saved = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'SPARK' } });
    await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
    try {
      const body = { tier: 'SPARK', emailEnabled: true, smsEnabled: false, vendorMarketplace: false, memoryHubEnabled: false, guestExportEnabled: false };
      const res = await request(app).post('/api/subscription-tiers').set(asSuper()).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data[KEY]).toBe(false);
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
      const withIt = await request(app).post('/api/subscription-tiers').set(asSuper()).send({ ...body, vendorPublicPage: true });
      expect(withIt.body.data[KEY]).toBe(true);
    } finally {
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
      if (saved) await prisma.subscriptionTierConfig.create({ data: saved });
    }
  }, 60_000);

  it('per custom tier: on create (off unless sent) and edit, audit-logged; a bad value is a 422', async () => {
    const plain = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Page off ${Date.now()}` });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    customTierIds.push(plain.body.data.id);
    expect(plain.body.data[KEY]).toBe(false);

    const withIt = await request(app).post('/api/admin/custom-tiers').set(asSuper()).send({ name: `Page on ${Date.now()}`, vendorPublicPage: true });
    expect(withIt.status, JSON.stringify(withIt.body)).toBe(201);
    customTierIds.push(withIt.body.data.id);
    expect(withIt.body.data[KEY]).toBe(true);

    // A custom plan can have the page without Elevate.
    const { tenantId, admin } = await createOrganisation(tenantIds, 'FREE');
    await onCustomTier(tenantId, plain.body.data.id);
    expect((await me(admin))[KEY]).toBe(false);
    const edit = await request(app).put(`/api/admin/custom-tiers/${plain.body.data.id}`).set(asSuper()).send({ vendorPublicPage: true });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data[KEY]).toBe(true);
    expect((await me(admin))[KEY]).toBe(true);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'CUSTOM_TIER_UPDATED', details: { path: ['customTierId'], equals: plain.body.data.id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ changed: ['vendorPublicPage'], before: { vendorPublicPage: false }, after: { vendorPublicPage: true } });

    const bad = await request(app).put(`/api/admin/custom-tiers/${plain.body.data.id}`).set(asSuper()).send({ vendorPublicPage: 'on' });
    expect(bad.status).toBe(422);
    expect(bad.body.message).toContain('Vendor public page');
  }, 60_000);
});

describe('GET /api/config/plans', () => {
  it('each plan carries it, as its settings resolve it; a change shows', async () => {
    const res = await request(app).get('/api/config/plans');
    expect(res.status).toBe(200);
    const byTier = Object.fromEntries(res.body.data.plans.map((p: Record<string, unknown>) => [p['tier'], p[KEY]]));
    expect(byTier).toEqual({ FREE: false, SPARK: false, CELEBRATE: false, ELEVATE: true });

    await writeTierConfig('SPARK', { vendorPublicPage: true });
    const after = await request(app).get('/api/config/plans');
    expect(after.body.data.plans.find((p: { tier: string }) => p.tier === 'SPARK')[KEY]).toBe(true);
    await writeTierConfig('SPARK', { vendorPublicPage: false });
  }, 60_000);

  it('left out while publicWebsite is off', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const res = await request(app).get('/api/config/plans');
    for (const plan of res.body.data.plans) {
      expect(plan).not.toHaveProperty(KEY);
      expect(plan).toHaveProperty('maxEvents');
    }
  }, 60_000);
});
