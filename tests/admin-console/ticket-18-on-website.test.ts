import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createTenant, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { countDiscoverableVendors, discoverVendors } from '../../src/modules/vendor/vendor-discovery.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 1: the dashboard's vendors.onWebsite
//  (GET /api/admin/stats)
//
//  Listed spaces that Round 6's discovery finds, whose organisation's plan
//  has publicVendorListing: the WEBSITE audience of the same engine, so the
//  count is exactly what the website's listing would hold. Counted as a
//  difference around this file's own spaces (files run one at a time).
// ─────────────────────────────────────────

const run = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const customTierIds: string[] = [];
const platformSpaceIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;

const stats = async () => {
  const res = await request(app).get('/api/admin/stats').set(headersFor(superAdmin));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.vendors as { total: number; listed: number; hidden: number; archived: number; onWebsite: number };
};

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { vendorMarketplace: false, publicVendorListing: false });
  await writeTierConfig('CELEBRATE', { vendorMarketplace: true, publicVendorListing: false });
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

afterAll(async () => {
  await prisma.vendorSpace.deleteMany({ where: { id: { in: platformSpaceIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteVendorOrgs(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

const organisation = async (tier: 'FREE' | 'CELEBRATE' | 'ELEVATE', data: Record<string, unknown> = {}) => {
  const tenant = await createTenant(`Website ${run}`);
  tenantIds.push(tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: tier, ...data } });
  return tenant.id;
};

const space = async (tenantId: string | null, o: { isActive?: boolean; isArchived?: boolean } = {}) => {
  const row = await prisma.vendorSpace.create({
    data: {
      tenantId,
      name: `Website ${run} ${randomUUID().slice(0, 4)}`,
      email: `w-${randomUUID()}@test.invalid`,
      latitude: -33.9,
      longitude: 18.4,
      isActive: o.isActive ?? true,
      isArchived: o.isArchived ?? false,
      archivedAt: o.isArchived ? new Date() : null,
      createdBy: superAdmin.id,
      updatedBy: superAdmin.id,
    },
  });
  if (tenantId === null) platformSpaceIds.push(row.id);
  return row.id;
};

describe('GET /api/admin/stats: vendors.onWebsite', () => {
  it('counts the listed, findable spaces whose organisation\'s plan has the public vendor listing, and nothing else', async () => {
    const before = await stats();

    // On the website (3): Elevate's listed spaces, and a Free organisation's
    // on a custom plan with the marketplace and the listing (no Elevate needed).
    const elevate = await organisation('ELEVATE');
    await space(elevate);
    await space(elevate);
    const custom = await createCustomTier({ vendorMarketplace: true, publicVendorListing: true } as never);
    customTierIds.push(custom.id);
    const freeOnCustom = await organisation('FREE');
    await onCustomTier(freeOnCustom, custom.id);
    await space(freeOnCustom);

    // Not on the website (8):
    // Elevate's hidden and archived spaces (the Round 6 rules);
    await space(elevate, { isActive: false });
    await space(elevate, { isArchived: true });
    // a plan with the marketplace but not the listing;
    await space(await organisation('CELEBRATE'));
    // a custom plan with the listing but not the marketplace (Round 6 hides it);
    const listingOnly = await createCustomTier({ vendorMarketplace: false, publicVendorListing: true } as never);
    customTierIds.push(listingOnly.id);
    const onListingOnly = await organisation('ELEVATE');
    await onCustomTier(onListingOnly, listingOnly.id);
    await space(onListingOnly);
    // suspended and archived organisations on Elevate;
    await space(await organisation('ELEVATE', { subscriptionStatus: 'SUSPENDED' }));
    await space(await organisation('ELEVATE', { isArchived: true }));
    // a platform-level space (no organisation, so no plan to give it);
    await space(null);
    // a custom plan with the listing that has ended (back to Free).
    const ended = await organisation('FREE');
    await onCustomTier(ended, custom.id, new Date(Date.now() - 60_000));
    await space(ended);

    const after = await stats();
    expect(after.onWebsite - before.onWebsite).toBe(3);
    // The other counts are unchanged in meaning: 11 spaces, 9 listed.
    expect(after.total - before.total).toBe(11);
    expect(after.listed - before.listed).toBe(9);
    expect(after.hidden - before.hidden).toBe(1);
    expect(after.archived - before.archived).toBe(1);

    // Exactly what the website's listing (the engine's WEBSITE audience) holds,
    // across the whole database; never more than the listed spaces.
    const website = await discoverVendors({}, { audience: 'WEBSITE' });
    expect(after.onWebsite).toBe(website.page.total);
    expect(after.onWebsite).toBe(await countDiscoverableVendors({ audience: 'WEBSITE' }));
    expect(after.onWebsite).toBeLessThanOrEqual(after.listed);
    expect(Object.keys(after).sort()).toEqual(['archived', 'hidden', 'listed', 'onWebsite', 'total']);

    // The app's discovery still finds the platform space and the Celebrate one.
    const inApp = await discoverVendors({ q: `Website ${run}` });
    const onSite = await discoverVendors({ q: `Website ${run}` }, { audience: 'WEBSITE' });
    expect(inApp.page.total).toBe(5);
    expect(onSite.page.total).toBe(3);
  }, 120_000);

  it('follows the plan live: the tier switched off, its spaces leave the count', async () => {
    const elevate = await organisation('ELEVATE');
    await space(elevate);
    const on = await stats();
    await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: false });
    try {
      const off = await stats();
      expect(on.onWebsite - off.onWebsite).toBeGreaterThanOrEqual(1);
      expect(await countDiscoverableVendors({ audience: 'WEBSITE', now: new Date() })).toBe(off.onWebsite);
    } finally {
      await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true });
    }
  }, 60_000);

  it('0 while vendors or publicWebsite is off (the website lists nothing); the other counts stay', async () => {
    const elevate = await organisation('ELEVATE');
    await space(elevate);
    const on = await stats();
    expect(on.onWebsite).toBeGreaterThan(0);
    for (const flag of ['publicWebsite', 'vendors']) {
      vi.stubEnv('FEATURES_DISABLED', flag);
      const off = await stats();
      expect(off.onWebsite, flag).toBe(0);
      expect(off.listed, flag).toBe(on.listed);
      vi.unstubAllEnvs();
    }
  }, 60_000);
});
