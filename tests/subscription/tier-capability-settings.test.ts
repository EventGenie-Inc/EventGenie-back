import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { type SubscriptionTier, type SubscriptionTierConfig } from '@prisma/client';
import app from '../../src/app.js';
import { assertEventCreatable, assertEventUpdatable } from '../../src/modules/subscription-tier-config/event-tier-enforcement.util.js';
import { assertTenantReadyToSellTickets } from '../../src/modules/payment-account/payment-account-readiness.util.js';
import { vendorService } from '../../src/modules/vendor/vendor.service.js';
import { subscriptionTierConfigRepository } from '../../src/modules/subscription-tier-config/subscription-tier-config.repository.js';
import { createActor, headersFor, installFirebaseMock } from '../helpers/team.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestVendorSpace,
  deleteTestVendorSpace,
  prisma,
} from '../helpers/fixtures.js';

// ─────────────────────────────────────────
//  FREE PILOT — features that were tied to a tier by name in code are now
//  SubscriptionTierConfig settings a SUPER_ADMIN can switch on for any
//  tier, the free one included: public events, paid ticketing, custom RSVP
//  questions (vendor priority placement was one, until Ticket 16 Round 1
//  removed it: see the test below). Each one is switched here on
//  FREE and shown to change access. A tier with no config row keeps the
//  old in-code rule.
//
//  The tier rows are shared by every suite. This file never deletes one it
//  found: the "no config row" case stubs the repository's lookup instead,
//  and afterAll upserts every row back exactly as it was, updatedAt
//  included (a row it created where there was none is removed).
// ─────────────────────────────────────────

const TIERS: SubscriptionTier[] = ['FREE', 'CELEBRATE', 'ELEVATE'];
let savedConfigs: SubscriptionTierConfig[] = [];

// vendorPriorityPlacement: only its column is left (Ticket 16, Round 1), set
// here straight on the row to show it no longer does anything.
const setFree = (values: Partial<Record<'publicEventsEnabled' | 'paidTicketingEnabled' | 'customRsvpFieldsEnabled' | 'vendorPriorityPlacement' | 'vendorMarketplace', boolean>>) =>
  prisma.subscriptionTierConfig.upsert({
    where: { tier: 'FREE' },
    create: {
      tier: 'FREE',
      publicEventsEnabled: false,
      paidTicketingEnabled: false,
      customRsvpFieldsEnabled: false,
      vendorPriorityPlacement: false,
      ...values,
    },
    update: {
      publicEventsEnabled: false,
      paidTicketingEnabled: false,
      customRsvpFieldsEnabled: false,
      vendorPriorityPlacement: false,
      ...values,
    },
  });

let tenantId: string; // FREE
let userId: string;

const event = () => ({ id: randomUUID(), tenantId, eventPass: null, eventDays: [], grantedTier: null, grantedCustomTierId: null, grantedInvitationDesigns: false });

const statusOf = async (fn: () => Promise<unknown>): Promise<number | 'ok'> => {
  try {
    await fn();
    return 'ok';
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500;
  }
};

beforeAll(async () => {
  savedConfigs = await prisma.subscriptionTierConfig.findMany();
  tenantId = (await createTestTenant()).id;
  userId = (await createTestUserRow({ role: 'TENANT_ADMIN', tenantId })).id;
}, 60000);

afterAll(async () => {
  await deleteTestUserRow(userId);
  await deleteTestTenant(tenantId);
  // Every tier, each on its own (one failing never leaves the others
  // unrestored), as an upsert of the whole saved row, updatedAt included.
  const results = await Promise.allSettled(
    TIERS.map(async (tier) => {
      const saved = savedConfigs.find((c) => c.tier === tier);
      if (saved) {
        const { tier: _tier, ...values } = saved;
        await prisma.subscriptionTierConfig.upsert({ where: { tier }, create: saved, update: values });
      } else {
        await prisma.subscriptionTierConfig.deleteMany({ where: { tier } });
      }
    })
  );
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) throw failed[0]!.reason;
}, 60000);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('each new tier setting changes access', () => {
  it('publicEventsEnabled: off refuses a public event on FREE, on allows it', async () => {
    await setFree({ publicEventsEnabled: false });
    expect(await statusOf(() => assertEventCreatable(tenantId, { visibility: 'PUBLIC' }))).toBe(403);
    await setFree({ publicEventsEnabled: true });
    expect(await statusOf(() => assertEventCreatable(tenantId, { visibility: 'PUBLIC' }))).toBe('ok');
  }, 30000);

  it('paidTicketingEnabled: off refuses paid ticketing on FREE, on allows it (event and payout checks)', async () => {
    await setFree({ paidTicketingEnabled: false });
    expect(await statusOf(() => assertEventCreatable(tenantId, { ticketing: 'PAID' }))).toBe(403);
    expect(await statusOf(() => assertTenantReadyToSellTickets(tenantId))).toBe(403);

    await setFree({ paidTicketingEnabled: true });
    expect(await statusOf(() => assertEventCreatable(tenantId, { ticketing: 'PAID' }))).toBe('ok');
    // Past the tier check, the next refusal is the missing payout account.
    expect(await statusOf(() => assertTenantReadyToSellTickets(tenantId))).toBe(422);
  }, 30000);

  it('customRsvpFieldsEnabled: off refuses custom RSVP questions on FREE, on allows them', async () => {
    await setFree({ customRsvpFieldsEnabled: false });
    expect(await statusOf(() => assertEventUpdatable(event(), { hasCustomRsvpFields: true }))).toBe(403);
    await setFree({ customRsvpFieldsEnabled: true });
    expect(await statusOf(() => assertEventUpdatable(event(), { hasCustomRsvpFields: true }))).toBe('ok');
  }, 30000);

  it('vendorPriorityPlacement is gone (Ticket 16): its column switched on changes nothing a search returns', async () => {
    const space = await createTestVendorSpace(tenantId, userId);
    try {
      // Found only when its own organisation's plan has the marketplace
      // (Ticket 16, Round 6): FREE gets it for this test.
      const listing = async () => (await vendorService.searchVendors({ spaceId: space.id }, { role: 'SUPER_ADMIN', tenantId: null })).items[0];
      await setFree({ vendorPriorityPlacement: true, vendorMarketplace: true });
      expect(await listing()).toBeDefined();
      expect(await listing()).not.toHaveProperty('isPriority');
    } finally {
      await deleteTestVendorSpace(space.id);
    }
  }, 30000);

  it('with no config row, each falls back to the old in-code rule', async () => {
    // No row for any tier, without deleting the shared ones.
    vi.spyOn(subscriptionTierConfigRepository, 'findByTier').mockResolvedValue(null);
    expect(await statusOf(() => assertEventCreatable(tenantId, { visibility: 'PUBLIC' }))).toBe(403);
    expect(await statusOf(() => assertEventCreatable(tenantId, { ticketing: 'PAID' }))).toBe(403);
    expect(await statusOf(() => assertEventUpdatable(event(), { hasCustomRsvpFields: true }))).toBe(403);

    // An ELEVATE tenant with no ELEVATE row: everything allowed, as before.
    const elevate = await createTestTenant();
    await prisma.tenant.update({ where: { id: elevate.id }, data: { subscriptionTier: 'ELEVATE' } });
    try {
      expect(await statusOf(() => assertEventCreatable(elevate.id, { visibility: 'PUBLIC', ticketing: 'PAID', hasCustomRsvpFields: true }))).toBe('ok');
    } finally {
      await deleteTestTenant(elevate.id);
    }
  }, 30000);
});

describe('the super admin tier screen reads and writes the settings', () => {
  it('PUT /api/subscription-tiers/FREE switches one on, and a non-boolean is 422', async () => {
    installFirebaseMock();
    const superAdmin = await createActor('SUPER_ADMIN', null);
    await setFree({});
    try {
      const res = await request(app)
        .put('/api/subscription-tiers/FREE')
        .set(headersFor(superAdmin))
        .send({ customRsvpFieldsEnabled: true });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        customRsvpFieldsEnabled: true,
        publicEventsEnabled: false,
        paidTicketingEnabled: false,
      });
      expect(res.body.data).not.toHaveProperty('vendorPriorityPlacement');

      const bad = await request(app)
        .put('/api/subscription-tiers/FREE')
        .set(headersFor(superAdmin))
        .send({ publicEventsEnabled: 'yes' });
      expect(bad.status).toBe(422);
      expect((await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'FREE' } })).publicEventsEnabled).toBe(false);
    } finally {
      await prisma.user.delete({ where: { id: superAdmin.id } });
    }
  }, 30000);
});
