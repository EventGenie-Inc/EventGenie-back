import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { type Prisma, type SubscriptionTier, type SubscriptionTierConfig } from '@prisma/client';
import app from '../../src/app.js';
import { assertEventCreatable, assertEventUpdatable, assertWithinEventLimit } from '../../src/modules/subscription-tier-config/event-tier-enforcement.util.js';
import { assertGuestsCreatable } from '../../src/modules/subscription-tier-config/guest-tier-enforcement.util.js';
import { assertGuestExportEnabled } from '../../src/modules/subscription-tier-config/guest-export-tier-enforcement.util.js';
import { assertSmsSendable } from '../../src/modules/subscription-tier-config/sms-tier-enforcement.util.js';
import { assertMemoryHubAccessible, assertMemoryHubQuotaAvailable } from '../../src/modules/memory-hub/memory-hub-tier-enforcement.util.js';
import { memoryHubService } from '../../src/modules/memory-hub/memory-hub.service.js';
import { memoryHubRepository } from '../../src/modules/memory-hub/memory-hub.repository.js';
import { signedUpload } from '../helpers/storage.js';
import {
  assertVendorSpaceCreatable,
  assertVendorMarketplaceAccessible,
  assertEventVendorMarketplaceAccessible,
} from '../../src/modules/vendor/vendor-tier-enforcement.util.js';
import { assertTenantReadyToSellTickets, assertEventReadyToSellTickets } from '../../src/modules/payment-account/payment-account-readiness.util.js';
import { HttpError } from '../../src/shared/errors/http-error.js';
import { creditRefusal } from '../../src/modules/message-credit/message-credit.service.js';
import { resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { createPublicEvent, cleanupPublicEventFixtures } from '../public-events/helpers.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestEvent,
  deleteTestEvent,
  prisma,
} from '../helpers/fixtures.js';

// ─────────────────────────────────────────
//  FREE PILOT — with `payments` off nobody can pay, so no tier refusal may
//  point anyone at a plan, an upgrade, a pass or a price. Every
//  organiser-facing tier refusal is called here with payments off: its
//  status (and code, where it has one) is unchanged, and its message has
//  none of that language and gives the launch contact instead. With
//  payments on, the same refusal still names the plan (the flag is what
//  changes the wording).
//
//  The test database holds no tier configs unless a test writes them; this
//  file sets the rows it needs and puts every tier back as it found it.
// ─────────────────────────────────────────

vi.mock('../../src/shared/cloudinary/cloudinary.client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/cloudinary/cloudinary.client.js')>();
  return { ...actual, destroyAsset: vi.fn(async () => ({ ok: true })) };
});

// Plan, tier and pass names, upgrading, buying, subscriptions and prices.
// "free" is the Free plan's name (Ticket 14 Round 2), but not in "free trial"
// (the launch wording) or "free up space".
const PLAN_WORDING = /plan|upgrad|\bfree\b(?! trial| up)|spark|celebrate|elevate|\bpass\b|\bbuy\b|subscri|pric|\bR\s?\d/i;
const LAUNCH_WORDING = /during your free trial.*admin@e-velope\.co\.za/s;

const TIERS: SubscriptionTier[] = ['FREE', 'CELEBRATE', 'ELEVATE'];
let savedConfigs: SubscriptionTierConfig[] = [];

const BASE_CONFIG = {
  maxEvents: null,
  maxGuestsPerEvent: null,
  maxSmsPerMonth: null,
  maxVendorSpaces: null,
  maxMemoryHubBytesPerEvent: null,
  emailEnabled: true,
  smsEnabled: false,
  vendorMarketplace: false,
  memoryHubEnabled: false,
  guestExportEnabled: false,
  publicEventsEnabled: false,
  paidTicketingEnabled: false,
  customRsvpFieldsEnabled: false,
  vendorPriorityPlacement: false,
};

// Any column a tier config can be created with, not just BASE_CONFIG's own
// (null) types.
const setConfig = (tier: SubscriptionTier, values: Partial<Omit<Prisma.SubscriptionTierConfigCreateInput, 'tier'>>) =>
  prisma.subscriptionTierConfig.upsert({
    where: { tier },
    create: { tier, ...BASE_CONFIG, ...values },
    update: { ...BASE_CONFIG, ...values },
  });

let tenantId: string;
let userId: string;
let realEventId: string;

// An event as the event-scoped checks see it; no pass unless given one.
const eventFor = (overrides: Partial<{ eventPass: { passTier: 'SMALL' } | null }> = {}) => ({
  id: randomUUID(),
  tenantId,
  eventPass: null,
  eventDays: [],
  grantedTier: null,
  grantedCustomTierId: null,
  grantedInvitationDesigns: false,
  ...overrides,
});

beforeAll(async () => {
  savedConfigs = await prisma.subscriptionTierConfig.findMany();
  tenantId = (await createTestTenant()).id; // FREE
  const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId });
  userId = user.id;
  realEventId = (await createTestEvent(tenantId, userId)).id;
}, 60000);

afterAll(async () => {
  await prisma.memoryItem.deleteMany({ where: { memoryHub: { eventId: realEventId } } });
  await deleteTestEvent(realEventId);
  await deleteTestUserRow(userId);
  await deleteTestTenant(tenantId);
  for (const tier of TIERS) {
    const saved = savedConfigs.find((c) => c.tier === tier);
    if (saved) {
      const { tier: _tier, updatedAt: _updatedAt, ...values } = saved;
      await prisma.subscriptionTierConfig.update({ where: { tier }, data: values });
    } else {
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier } });
    }
  }
}, 60000);

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupPublicEventFixtures();
});

const refusalOf = async (fn: () => Promise<unknown>): Promise<HttpError> => {
  try {
    await fn();
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error('expected a refusal, but the call succeeded');
};

// Runs the refusal with payments off (launch wording) and on (plan
// wording), checking the status is the same both ways.
const expectLaunchWording = async (status: number, fn: () => Promise<unknown>) => {
  vi.stubEnv('FEATURES_DISABLED', 'payments');
  const off = await refusalOf(fn);
  expect(off.statusCode).toBe(status);
  expect(off.message).not.toMatch(PLAN_WORDING);
  expect(off.message).toMatch(LAUNCH_WORDING);

  vi.stubEnv('FEATURES_DISABLED', '');
  const on = await refusalOf(fn);
  expect(on.statusCode).toBe(status);
  expect(on.message).toMatch(PLAN_WORDING);
  return off;
};

describe('payments off — every tier refusal is worded without plans, upgrades or prices', () => {
  it('events: the active-event limit, public events, paid ticketing and custom RSVP questions', async () => {
    await setConfig('FREE', { maxEvents: 0 });
    // Ticket 22, Round 3: a plan with no events (maxEvents 0) refuses
    // creating one at all, worded the same way.
    await expectLaunchWording(403, () => assertEventCreatable(tenantId, {}));
    await expectLaunchWording(403, () => assertWithinEventLimit(tenantId));
    await setConfig('FREE', { maxEvents: 1 });
    // The limit is checked at publish since Ticket 14, Round 3 (creating a
    // draft is never refused).
    await expect(assertEventCreatable(tenantId, {})).resolves.toBeUndefined();

    await setConfig('FREE', {});
    // The verb and pronoun agree with the feature's name: plural names
    // "aren't … them", singular ones "isn't … it".
    const publicEvents = await expectLaunchWording(403, () => assertEventCreatable(tenantId, { visibility: 'PUBLIC' }));
    expect(publicEvents.message).toBe(
      "Public events aren't available during your free trial. Contact us at admin@e-velope.co.za if you need them."
    );
    const paidTicketing = await expectLaunchWording(403, () => assertEventCreatable(tenantId, { ticketing: 'PAID' }));
    expect(paidTicketing.message).toBe(
      "Paid ticketing isn't available during your free trial. Contact us at admin@e-velope.co.za if you need it."
    );
    const customQuestions = await expectLaunchWording(403, () => assertEventUpdatable(eventFor(), { hasCustomRsvpFields: true }));
    expect(customQuestions.message).toBe(
      "Additional fields aren't available during your free trial. Contact us at admin@e-velope.co.za if you need them."
    );
  }, 60000);

  // Ticket 14, Round 5: the per-event guest limit no longer refuses; the
  // invitation credit refusals are worded for the free trial instead.
  it('the guest limit no longer refuses (Ticket 14, Round 5)', async () => {
    await setConfig('FREE', { maxGuestsPerEvent: 0 });
    await expect(assertGuestsCreatable(eventFor(), 3)).resolves.toBeUndefined();
  }, 60000);

  it('invitation credits: not enough, and none in the plan (with their counts still given)', async () => {
    const plan = await resolveTenantPlan(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }));
    const short = await expectLaunchWording(403, async () => {
      throw creditRefusal([{ type: 'EMAIL', channel: 'EMAIL', needed: 3, available: 1, missing: 2, planAllowance: 5 }], plan);
    });
    expect(short.code).toBe('CREDITS_INSUFFICIENT');
    expect(short.message).toMatch(/this needs 3 email credit\(s\) \(1 left, 2 missing\)/);
    const none = await expectLaunchWording(403, async () => {
      throw creditRefusal([{ type: 'SMS', channel: 'SMS', needed: 2, available: 0, missing: 2, planAllowance: 0 }], plan);
    });
    expect(none.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(none.message).toMatch(/no SMS credits are included/);

    // Round 6: reminder rounds and announcements, never "send to fewer
    // guests" (one is one however many guests).
    const round = await expectLaunchWording(403, async () => {
      throw creditRefusal([{ type: 'REMINDER_ROUND', channel: 'REMINDER_ROUND', needed: 1, available: 0, missing: 1, planAllowance: 2 }], plan);
    });
    expect(round.code).toBe('CREDITS_INSUFFICIENT');
    expect(round.message).toMatch(/this needs 1 reminder round\(s\) \(0 left, 1 missing\)/);
    expect(round.message).not.toMatch(/fewer guests/i);
    const announcement = await expectLaunchWording(403, async () => {
      throw creditRefusal([{ type: 'ANNOUNCEMENT', channel: 'ANNOUNCEMENT', needed: 1, available: 0, missing: 1, planAllowance: 0 }], plan);
    });
    expect(announcement.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(announcement.message).toMatch(/no announcements are included/);
  }, 60000);

  it('guest list export', async () => {
    await setConfig('FREE', {});
    await expectLaunchWording(403, () => assertGuestExportEnabled(eventFor()));
  }, 60000);

  // Ticket 14, Round 6: the monthly allowance is gone (invitation and
  // reminder texts use SMS credits, worded above).
  it('SMS: not on the account, and an event’s bundle', async () => {
    await setConfig('FREE', {});
    await expectLaunchWording(403, () => assertSmsSendable(eventFor(), 2, 'invite'));
    await expectLaunchWording(403, () => assertSmsSendable(eventFor(), 2, 'reminder'));

    // An event with a pass draws on its own bundle, which holds nothing here.
    await setConfig('CELEBRATE', { smsEnabled: true });
    await expectLaunchWording(403, () => assertSmsSendable(eventFor({ eventPass: { passTier: 'SMALL' } }), 2));
  }, 60000);

  it('Memory Hub: not on the account, the storage limit before upload, and an upload that would pass it', async () => {
    await setConfig('FREE', {});
    await expectLaunchWording(403, () => assertMemoryHubAccessible(eventFor()));

    await setConfig('FREE', { memoryHubEnabled: true, maxMemoryHubBytesPerEvent: 0 });
    await expectLaunchWording(403, () => assertMemoryHubQuotaAvailable(eventFor()));

    // The persist-time check, with a real signed upload in this event's folder.
    await setConfig('FREE', { memoryHubEnabled: true, maxMemoryHubBytesPerEvent: 1000 });
    const hub = await memoryHubRepository.findByEventId(realEventId);
    // A fresh upload each call: an over-quota upload is requested for
    // deletion, so it can't be offered twice.
    await expectLaunchWording(403, async () => {
      const { publicId, url: mediaUrl } = await signedUpload({ kind: 'MEMORY_ITEM', tenantId, eventId: realEventId, mediaType: 'IMAGE', uploadedBy: { userId }, bytes: 5000 });
      return memoryHubService.createOrganiserItem(realEventId, hub!.id, userId, 'SUPER_ADMIN', null, {
        mediaUrl,
        cloudinaryPublicId: publicId,
        mediaType: 'IMAGE',
      });
    });
  }, 60000);

  it('vendors: the marketplace (as a vendor, a searcher and for an event) and the vendor space limit', async () => {
    await setConfig('FREE', {});
    await expectLaunchWording(403, () => assertVendorSpaceCreatable(tenantId));
    await expectLaunchWording(403, () => assertVendorMarketplaceAccessible(tenantId));
    await expectLaunchWording(403, () => assertEventVendorMarketplaceAccessible(eventFor()));

    await setConfig('FREE', { vendorMarketplace: true, maxVendorSpaces: 0 });
    await expectLaunchWording(403, () => assertVendorSpaceCreatable(tenantId));
  }, 60000);

  it('paid ticketing on the payout side', async () => {
    await setConfig('FREE', {});
    await expectLaunchWording(403, () => assertTenantReadyToSellTickets(tenantId));
    await expectLaunchWording(403, () => assertEventReadyToSellTickets(eventFor()));
  }, 60000);

  // Ticket 14, Round 5: the plan's guest number no longer limits, so a cap
  // above it saves, payments on or off.
  it('the registration cap above the plan\'s guest number saves (it no longer limits)', async () => {
    installFirebaseMock();
    await setConfig('FREE', { maxGuestsPerEvent: 100 });
    const ev = await createPublicEvent();
    await prisma.tenant.update({ where: { id: ev.tenantId }, data: { subscriptionTier: 'FREE' } });
    const put = () =>
      request(app).put(`/api/events/${ev.eventId}/registration-settings`).set(headersFor(ev.organiser)).send({ cap: 101 });

    vi.stubEnv('FEATURES_DISABLED', 'payments');
    const off = await put();
    expect(off.status).toBe(200);

    vi.stubEnv('FEATURES_DISABLED', '');
    const on = await put();
    expect(on.status).toBe(200);
  }, 60000);
});
