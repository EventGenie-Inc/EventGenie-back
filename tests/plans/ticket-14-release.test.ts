import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures, TRIAL_VALUES } from '../custom-tiers/custom-tier-fixtures.js';
import { acceptAllEmails } from '../helpers/sent-emails.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { TICKETING_UNAVAILABLE_MESSAGE } from '../../src/modules/ticket/ticketing-availability.util.js';
import { ROUTE_NOT_FOUND_BODY } from '../../src/shared/middleware/feature.middleware.js';
import { ReleaseRefused, runRelease, parseEndNow, type RunOptions } from '../../prisma/release-ticket-14-steps.js';

// ─────────────────────────────────────────
//  Ticket 14, Rounds 9 and 9b: the release.
//
//  - a send short only of SMS still being set up says so, and never says
//    to buy more or send to fewer;
//  - the purchase quote shows bought SMS as processing, not usable;
//  - the release switches: vendors and ticketing each refuse every route
//    when off (FEATURES_DISABLED) and work when on;
//  - prisma/release-ticket-14.ts (its steps): a dry run changes nothing;
//    --apply moves today's organisers to Free, audited; it refuses while
//    anyone would be paused, unless --allow-pause; --end-now ends chosen
//    subscriptions on our side; custom tiers and the internal organisation
//    are never touched (Round 9b).
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const extraUsers: string[] = [];

type TierValues = { [K in keyof typeof TRIAL_VALUES]?: number | boolean | null };
type TierOverrides = Parameters<typeof createCustomTier>[0];

interface Org {
  tenantId: string;
  admin: Actor;
}

// An organisation on its own custom tier (no plan SMS unless asked).
const org = async (values: TierValues = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id } });
  const tier = await createCustomTier({
    smsEnabled: true, maxSmsPerMonth: 0, emailCredits: 0, maxSeats: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null, ...values,
  } as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, admin };
};

let phoneCounter = 0;
const nextMobile = () => `+278277${String(70000 + ++phoneCounter).padStart(5, '0')}`;

const eventFor = async (o: Org, opts: { emails?: number; phones?: number }) => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  const guests: string[] = [];
  const add = async (email: string | null, phone: string | null) => {
    const { guest } = await guestRepository.createWithInvite(event.id, o.admin.id, {
      firstName: 'Guest', surname: `${guests.length}`, email, phoneNumber: phone, eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    guests.push(guest.id);
  };
  for (let i = 0; i < (opts.emails ?? 0); i++) await add(`r9-${randomUUID()}@test.invalid`, null);
  for (let i = 0; i < (opts.phones ?? 0); i++) await add(null, nextMobile());
  return { eventId: event.id, guestIds: guests };
};

const send = (o: Org, eventId: string, guestIds: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/send`).set(headersFor(o.admin)).send({ guestIds });
const quote = (actor: Actor, body: object) => request(app).post('/api/credits/purchase/quote').set(headersFor(actor)).send(body);

// Buys through the real checkout and Paystack's webhook; SMS bought is held
// (PROCESSING) until the super admin marks it replenished.
const buy = async (o: Org, body: object) => {
  const res = await request(app).post('/api/credits/purchase').set(headersFor(o.admin)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
  expect((await sendWebhook('charge.success', fakePaystack.pay(purchase.paymentRef!))).status).toBe(200);
  return prisma.fulfilmentRequest.findUniqueOrThrow({ where: { creditPurchaseId: purchase.id } });
};

let superAdmin: Actor;

beforeAll(async () => {
  acceptAllEmails();
  await prisma.creditPriceSettings.deleteMany({});
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUsers.push(superAdmin.id);
});

beforeEach(() => {
  installFirebaseMock();
  fakeSms.reset();
});

afterEach(() => {
  acceptAllEmails();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { OR: [{ actorUserId: { in: extraUsers } }, { tenantId: { in: tenantIds } }] } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 180_000);

// ─────────────────────────────────────────

describe('a send short only of SMS still being set up', () => {
  it('says the SMS credits are being set up and will be ready soon; never to buy more, send to fewer, or how', async () => {
    const o = await org();
    expect((await buy(o, { sms: 30 })).status).toBe('PROCESSING');
    const ev = await eventFor(o, { phones: 1 });

    const res = await send(o, ev.eventId, ev.guestIds);
    expect(res.status).toBe(403);
    expect(res.body.details.shortages).toEqual([expect.objectContaining({ type: 'SMS', processing: true })]);
    expect(res.body.message).toMatch(/Your SMS credits are being set up and will be ready soon\.$/);
    expect(res.body.message).not.toMatch(/buy|fewer guests|upgrade|replenish|manual|by hand/i);
    // The code it had before: this plan includes no SMS.
    expect(res.body.code).toBe('CREDITS_NOT_IN_PLAN');
  });

  it('the same words on a plan with SMS: the code stays CREDITS_INSUFFICIENT', async () => {
    const o = await org({ maxSmsPerMonth: 1 });
    await buy(o, { sms: 30 });
    const ev = await eventFor(o, { phones: 3 });

    const res = await send(o, ev.eventId, ev.guestIds);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.message).toMatch(/Your SMS credits are being set up and will be ready soon\.$/);
    expect(res.body.message).not.toMatch(/buy|fewer guests/i);
  });

  it('short of something else too: the usual message, buying included', async () => {
    const o = await org();
    await buy(o, { sms: 30 });
    const ev = await eventFor(o, { emails: 1, phones: 1 });

    const res = await send(o, ev.eventId, ev.guestIds);
    expect(res.status).toBe(403);
    // (A custom tier's wording: what is short, and who to contact.)
    expect(res.body.message).not.toContain('being set up');
    expect(res.body.message).toContain('email credit(s)');
    expect(res.body.message).toContain('Contact us');
  });

  it('nothing processing: the usual message', async () => {
    const o = await org({ maxSmsPerMonth: 1 });
    const ev = await eventFor(o, { phones: 3 });

    const res = await send(o, ev.eventId, ev.guestIds);
    expect(res.status).toBe(403);
    expect(res.body.message).not.toContain('being set up');
    expect(res.body.message).toContain('Send to fewer guests');
  });

  describe('on a standard plan, payments on (where the message said to buy more)', () => {
    let restoreTiers: () => Promise<void>;
    beforeAll(async () => {
      restoreTiers = await saveTierConfigs(['FREE']);
    });
    afterAll(async () => {
      await restoreTiers();
    });

    const standardOrg = async (): Promise<Org> => {
      await writeTierConfig('FREE', { smsEnabled: true, maxSmsPerMonth: 1, emailCredits: null, maxSeats: null });
      const tenant = await createTenant();
      tenantIds.push(tenant.id);
      const admin = await createActor('TENANT_ADMIN', tenant.id);
      await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id, subscriptionTier: 'FREE' } });
      return { tenantId: tenant.id, admin };
    };

    it('processing only: being set up, not "Buy more credits, or send to fewer guests"', async () => {
      vi.stubEnv('FEATURES_DISABLED', '');
      const o = await standardOrg();
      await buy(o, { sms: 30 });
      const ev = await eventFor(o, { phones: 3 });

      const res = await send(o, ev.eventId, ev.guestIds);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
      expect(res.body.message).toMatch(/Your SMS credits are being set up and will be ready soon\.$/);
      expect(res.body.message).not.toMatch(/buy|fewer guests|upgrade|replenish|manual|by hand/i);
    });

    it('nothing processing: "Buy more credits, or send to fewer guests", as before', async () => {
      vi.stubEnv('FEATURES_DISABLED', '');
      const o = await standardOrg();
      const ev = await eventFor(o, { phones: 3 });

      const res = await send(o, ev.eventId, ev.guestIds);
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('Buy more credits, or send to fewer guests.');
    });
  });
});

describe('the purchase quote', () => {
  it('SMS being bought is processing after, not available: available stays, processing grows', async () => {
    const o = await org({ maxSmsPerMonth: 50 });
    const res = await quote(o.admin, { sms: 30 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.after.sms).toEqual({
      adding: 30, guests: null, unlimited: false, boughtNow: 0, boughtAfter: 0, availableNow: 50, availableAfter: 50, processingNow: 0, processingAfter: 30,
    });
  });

  it('SMS already processing is counted in both', async () => {
    const o = await org({ maxSmsPerMonth: 50 });
    await buy(o, { sms: 30 });
    const res = await quote(o.admin, { sms: 25, email: 100 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.after.sms).toMatchObject({ adding: 25, availableNow: 50, availableAfter: 50, processingNow: 30, processingAfter: 55 });
    // Other credits are usable at once, as before.
    expect(res.body.data.after.email).toMatchObject({ adding: 100, availableNow: 0, availableAfter: 100 });
    expect(res.body.data.after.email).not.toHaveProperty('processingAfter');
  });
});

// ─────────────────────────────────────────
//  The switches. Each case runs on (FEATURES_DISABLED empty: a real answer,
//  so the path exists) and off (the global 404, or the 422 for making an
//  event paid).
// ─────────────────────────────────────────

describe('the release switches', () => {
  let o: Org;
  let eventId: string;

  beforeAll(async () => {
    o = await org();
    eventId = (await createEventWithDay(o.tenantId, o.admin.id)).event.id;
  });

  const call = (method: 'get' | 'post' | 'put', path: string, body?: object) => {
    const req = request(app)[method](path).set(headersFor(o.admin));
    return body ? req.send(body) : req;
  };

  const VENDOR_ROUTES: [method: 'get' | 'post', path: () => string, body?: object][] = [
    ['get', () => '/api/vendors'],
    ['get', () => '/api/vendors/browse'],
    ['get', () => '/api/vendors/nearby?lat=-26.2&lng=28.0'],
    ['get', () => '/api/vendors/mine'],
    ['post', () => '/api/vendors', {}],
  ];

  const TICKETING_ROUTES: [method: 'get' | 'post', path: () => string, body?: object][] = [
    ['get', () => `/api/events/${eventId}/tickets`],
    ['get', () => `/api/events/${eventId}/ticket-sales`],
    ['get', () => `/api/ticket-purchases/event/${eventId}`],
    ['post', () => '/api/ticket-orders/quote', {}],
    ['get', () => '/api/ticketing-terms'],
    ['get', () => '/api/payments/subaccount'],
  ];

  for (const [feature, routes] of [['vendors', VENDOR_ROUTES], ['ticketing', TICKETING_ROUTES]] as const) {
    it(`${feature}: every route answers when on, and is not found when off`, async () => {
      for (const [method, path, body] of routes) {
        vi.stubEnv('FEATURES_DISABLED', '');
        const on = await call(method, path(), body);
        expect(on.status, `${method} ${path()} on: ${JSON.stringify(on.body)}`).not.toBe(404);

        vi.stubEnv('FEATURES_DISABLED', feature);
        const off = await call(method, path(), body);
        expect(off.status, `${method} ${path()} off`).toBe(404);
        expect(off.body).toEqual(ROUTE_NOT_FOUND_BODY);
      }
    });

    it(`${feature}: GET /api/config/features says whether it is on`, async () => {
      vi.stubEnv('FEATURES_DISABLED', '');
      expect((await request(app).get('/api/config/features')).body.data[feature]).toBe(true);
      vi.stubEnv('FEATURES_DISABLED', 'vendors,ticketing');
      expect((await request(app).get('/api/config/features')).body.data[feature]).toBe(false);
    });
  }

  it('ticketing: making an event paid is refused while off, not while on', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'ticketing');
    const off = await call('put', `/api/events/${eventId}`, { ticketing: 'PAID' });
    expect(off.status).toBe(422);
    expect(off.body.message).toBe(TICKETING_UNAVAILABLE_MESSAGE);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).ticketing).toBe('FREE');

    vi.stubEnv('FEATURES_DISABLED', '');
    const on = await call('put', `/api/events/${eventId}`, { ticketing: 'PAID' });
    expect(on.body.message ?? '').not.toBe(TICKETING_UNAVAILABLE_MESSAGE);
  });
});


// ─────────────────────────────────────────
//  The release script's steps, limited to this file's organisations
//  (Rounds 9 and 9b). Levy's rule (21 Dec): an organisation on a current
//  custom tier, and the internal organisation, are never touched; everyone
//  else, Ndofire included, is treated the same.
// ─────────────────────────────────────────

describe('prisma/release-ticket-14.ts', () => {
  let restoreTiers: () => Promise<void>;

  beforeAll(async () => {
    restoreTiers = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  });
  beforeEach(async () => {
    // No plan limits seats unless a test says so.
    for (const tier of ['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'] as const) await writeTierConfig(tier, { maxSeats: null });
  });
  afterAll(async () => {
    await restoreTiers();
  });

  const DAY = 86_400_000;

  interface Fixture {
    // Celebrate set by hand, no subscription: moves to Free.
    mover: string;
    free: string;
    // A live Elevate subscription (Paystack still charging, as our records
    // show), with 3 members.
    subscriber: string;
    subscriberMembers: string[];
    // An Elevate subscription Levy has disabled at Paystack (we were told:
    // cancelled at period end), its paid period still running.
    disabled: string;
    // A live subscription under a current custom tier.
    customSubscriber: string;
    // Elevate set by hand under a current custom tier.
    customHandSet: string;
    // Ndofire Silent Moves, with a live subscription like anyone's.
    ndofire: string;
    all: string[];
  }

  // A tenant with its creator and `members` more people in seat roles.
  const tenantWithTeam = async (data: {
    name?: string;
    tier: 'FREE' | 'SPARK' | 'CELEBRATE' | 'ELEVATE';
    members: number;
    subscription?: 'live' | 'disabled';
  }) => {
    const tenant = await createTenant(data.name);
    tenantIds.push(tenant.id);
    const creator = await createActor('TENANT_ADMIN', tenant.id);
    await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        creatorUserId: creator.id,
        subscriptionTier: data.tier,
        ...(data.subscription && {
          subscriptionPeriod: 'MONTHLY',
          subscriptionCurrentPeriodEnd: new Date(Date.now() + 20 * DAY),
          subscriptionCancelAtPeriodEnd: data.subscription === 'disabled',
          paystackSubscriptionCode: `SUB_r9b_${randomUUID()}`,
          paystackSubscriptionEmailToken: `tok_${randomUUID()}`,
        }),
      },
    });
    const members: string[] = [];
    for (let i = 0; i < data.members; i++) members.push((await createActor('EVENT_ADMIN', tenant.id)).id);
    return { id: tenant.id, members };
  };

  const withCustomTier = async (tenantId: string, maxSeats: number | null = null) => {
    const tier = await createCustomTier({ name: `R9b custom ${randomUUID().slice(0, 8)}`, maxSeats } as TierOverrides);
    customTierIds.push(tier.id);
    await onCustomTier(tenantId, tier.id, new Date(Date.now() + 30 * DAY));
  };

  const fixture = async (): Promise<Fixture> => {
    const mover = await tenantWithTeam({ tier: 'CELEBRATE', members: 0 });
    const free = await tenantWithTeam({ tier: 'FREE', members: 0 });
    const subscriber = await tenantWithTeam({ tier: 'ELEVATE', members: 3, subscription: 'live' });
    const disabled = await tenantWithTeam({ tier: 'CELEBRATE', members: 0, subscription: 'disabled' });
    const customSubscriber = await tenantWithTeam({ tier: 'ELEVATE', members: 2, subscription: 'live' });
    await withCustomTier(customSubscriber.id);
    const customHandSet = await tenantWithTeam({ tier: 'ELEVATE', members: 0 });
    await withCustomTier(customHandSet.id);
    const ndofire = await tenantWithTeam({ name: ' NDOFIRE SILENT MOVES ', tier: 'ELEVATE', members: 1, subscription: 'live' });
    return {
      mover: mover.id,
      free: free.id,
      subscriber: subscriber.id,
      subscriberMembers: subscriber.members,
      disabled: disabled.id,
      customSubscriber: customSubscriber.id,
      customHandSet: customHandSet.id,
      ndofire: ndofire.id,
      all: [mover.id, free.id, subscriber.id, disabled.id, customSubscriber.id, customHandSet.id, ndofire.id],
    };
  };

  const run = async (ids: string[], opts: Partial<RunOptions>) => {
    const lines: string[] = [];
    const result = await runRelease({ apply: false, allowPause: false, log: (l) => lines.push(l), tenantIds: ids, ...opts });
    return { ...result, lines, text: lines.join('\n') };
  };
  const runRefused = async (ids: string[], opts: Partial<RunOptions>): Promise<ReleaseRefused> => {
    const err = await run(ids, opts).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseRefused);
    return err as ReleaseRefused;
  };

  // Every column of the rows, to show an organisation was not touched.
  const rows = async (ids: string[]) =>
    Object.fromEntries((await prisma.tenant.findMany({ where: { id: { in: ids } } })).map((t) => [t.id, { ...t, updatedAt: null }]));
  const tiers = async (ids: string[]) =>
    Object.fromEntries((await prisma.tenant.findMany({ where: { id: { in: ids } } })).map((t) => [t.id, t.subscriptionTier]));
  const auditOf = (ids: string[]) => prisma.adminAuditEntry.findMany({ where: { tenantId: { in: ids } }, orderBy: { createdAt: 'asc' } });
  const ledgerOf = (ids: string[]) => prisma.paymentLedgerEntry.findMany({ where: { tenantId: { in: ids } } });
  const lockedIn = (ids: string[]) => prisma.user.count({ where: { id: { in: ids }, lockedAt: { not: null } } });
  const byId = (reports: { tenantId: string }[]) => Object.fromEntries(reports.map((r) => [r.tenantId, r]));
  const actor = () => superAdmin.email.toUpperCase();

  it('--end-now: ids or all-subscribed; anything else is refused', () => {
    expect(parseEndNow(undefined)).toBeUndefined();
    expect(parseEndNow('all-subscribed')).toBe('all-subscribed');
    expect(parseEndNow(' a , b,,a ')).toEqual(['a', 'b']);
    for (const bad of [null, '', ' , ', '--apply']) expect(() => parseEndNow(bad)).toThrow(ReleaseRefused);
  });

  it('the dry run without --end-now: subscriptions stay, custom tiers unchanged, nothing changes', async () => {
    const f = await fixture();
    const before = await rows(f.all);

    const { reports, text, ended, moved } = await run(f.all, {});
    const by = byId(reports);
    expect(by[f.mover]).toMatchObject({ action: 'MOVE_TO_FREE', planNow: 'CELEBRATE', planAfter: 'FREE', wouldPause: false });
    expect(by[f.free]).toMatchObject({ action: 'ALREADY_FREE', planAfter: 'FREE' });
    expect(by[f.subscriber]).toMatchObject({ action: 'KEEPS_SUBSCRIPTION', liveSubscription: true, planAfter: 'ELEVATE', paystackStillActive: false });
    expect(by[f.disabled]).toMatchObject({ action: 'KEEPS_PAID_PERIOD', planAfter: 'CELEBRATE' });
    expect(by[f.customSubscriber]).toMatchObject({ action: 'CUSTOM_TIER', customTier: { current: true } });
    expect(by[f.customHandSet]).toMatchObject({ action: 'CUSTOM_TIER', storedTier: 'ELEVATE' });
    expect(by[f.ndofire]).toMatchObject({ action: 'KEEPS_SUBSCRIPTION', endNowSkipped: null });
    expect(by[f.ndofire]).not.toHaveProperty('spark');

    expect(text).toContain('--end-now not given');
    expect(text).toContain('custom tier, unchanged');
    expect(text).not.toContain('not moved by this script');
    expect(text).toContain('1 move(s) to Free; 2 on a custom tier, unchanged');
    expect(text).toContain('0 subscription(s) ended now');
    expect(text).not.toContain('WARNING');
    expect(text.split('\n').at(-1)).toMatch(/^Dry run: nothing changed/);
    expect([ended, moved]).toEqual([[], []]);
    expect(await rows(f.all)).toEqual(before);
    expect(await auditOf(f.all)).toEqual([]);
  });

  it('the dry run with --end-now all-subscribed shows each end, warns where Paystack is still active, and changes nothing', async () => {
    const f = await fixture();
    const before = await rows(f.all);

    // --actor without --apply is still a dry run.
    const { reports, text } = await run(f.all, { endNow: 'all-subscribed', actorEmail: actor() });
    const by = byId(reports);
    expect(by[f.subscriber]).toMatchObject({ action: 'END_SUBSCRIPTION_NOW', planNow: 'ELEVATE', planAfter: 'FREE', paystackStillActive: true });
    expect(by[f.disabled]).toMatchObject({ action: 'END_SUBSCRIPTION_NOW', planAfter: 'FREE', paystackStillActive: false });
    expect(by[f.ndofire]).toMatchObject({ action: 'END_SUBSCRIPTION_NOW', planAfter: 'FREE', paystackStillActive: true });
    expect(by[f.customSubscriber]).toMatchObject({ action: 'CUSTOM_TIER', paystackStillActive: false, endNowSkipped: null });
    expect(by[f.mover]).toMatchObject({ action: 'MOVE_TO_FREE' });

    expect(text).toContain('3 subscription(s) ended now; 1 move(s) to Free; 2 on a custom tier, unchanged');
    expect(text).toContain('subscription ended now (no refund, no Paystack call)');
    const warnings = text.split('\n').filter((l) => l.startsWith('  WARNING:'));
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('disable it in the Paystack dashboard first');

    expect(await rows(f.all)).toEqual(before);
    expect(await auditOf(f.all)).toEqual([]);
    expect(await ledgerOf(f.all)).toEqual([]);
    expect(fakePaystack.calls).toEqual([]);
  });

  it('--apply --end-now <one id> ends only that subscription, on our side, audited with the state before; a second run changes nothing', async () => {
    const f = await fixture();
    const before = await rows(f.all);
    const subscriberBefore = before[f.subscriber]!;
    // Its subscribe still PROCESSING (Round 7b): cancelled with the plan,
    // as on a refund.
    const hold = await prisma.fulfilmentRequest.create({
      data: {
        tenantId: f.subscriber, kind: 'PLAN_SUBSCRIBE', status: 'PROCESSING', sourceKey: `subscription:${subscriberBefore.paystackSubscriptionCode}`,
        items: [], planTier: 'ELEVATE', planPeriod: 'MONTHLY', smsInvolved: true, smsQuantity: 100, periodStart: new Date(), amountCents: 99_900,
      },
    });

    const first = await run(f.all, { endNow: [f.subscriber], apply: true, actorEmail: actor() });
    expect((await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { id: hold.id } })).status).toBe('CANCELLED');
    expect(first.ended).toEqual([f.subscriber]);
    expect(first.moved).toEqual([f.mover]);
    expect(first.text).toContain('WARNING:  our records show its Paystack subscription still active');

    const after = await prisma.tenant.findUniqueOrThrow({ where: { id: f.subscriber } });
    expect(after).toMatchObject({
      subscriptionTier: 'FREE',
      subscriptionPeriod: null,
      subscriptionCurrentPeriodEnd: null,
      subscriptionCancelAtPeriodEnd: false,
      paystackSubscriptionCode: null,
      paystackSubscriptionEmailToken: null,
      subscriptionNeedsSync: false,
      // The customer and its card stay.
      paystackCustomerCode: subscriberBefore.paystackCustomerCode,
    });
    // No refund, no Paystack call.
    expect(fakePaystack.calls).toEqual([]);

    // The others: the disabled one and Ndofire keep their periods, custom
    // tiers untouched.
    const now = await rows(f.all);
    for (const id of [f.free, f.disabled, f.customSubscriber, f.customHandSet, f.ndofire]) expect(now[id]).toEqual(before[id]);

    const audit = await auditOf(f.all);
    expect(audit.map((a) => [a.tenantId, a.action, a.actorUserId])).toEqual(
      expect.arrayContaining([
        [f.subscriber, 'RELEASE_SUBSCRIPTION_ENDED', superAdmin.id],
        [f.mover, 'RELEASE_MOVED_TO_FREE', superAdmin.id],
      ])
    );
    expect(audit).toHaveLength(2);
    const details = audit.find((a) => a.tenantId === f.subscriber)!.details as Record<string, unknown>;
    expect(details).toMatchObject({
      release: 'ticket-14',
      before: {
        subscriptionTier: 'ELEVATE',
        subscriptionPeriod: 'MONTHLY',
        subscriptionCurrentPeriodEnd: subscriberBefore.subscriptionCurrentPeriodEnd!.toISOString(),
        subscriptionCancelAtPeriodEnd: false,
        hadPaystackSubscription: true,
      },
      after: { subscriptionTier: 'FREE' },
      planBefore: 'ELEVATE',
      planAfter: 'FREE',
      refunded: false,
      paystackCalled: false,
      paystackStillActive: true,
    });
    // Never a Paystack code or token.
    expect(JSON.stringify(details)).not.toContain(subscriberBefore.paystackSubscriptionCode!);
    expect(JSON.stringify(details)).not.toContain(subscriberBefore.paystackSubscriptionEmailToken!);

    // The shared end-now path's ledger row, as for a refund but its reason.
    const ledger = await ledgerOf([f.subscriber]);
    expect(ledger.map((l) => [l.type, l.amountCents])).toEqual([['SUBSCRIPTION_TIER_CHANGED', 0]]);
    expect(ledger[0]!.payload).toMatchObject({ from: { tier: 'ELEVATE', period: 'MONTHLY' }, to: { tier: 'FREE', period: null }, reason: 'RELEASE_ENDED' });

    // Run again: the id now has nothing to end, so it is skipped.
    const settled = await rows(f.all);
    const second = await run(f.all, { endNow: [f.subscriber], apply: true, actorEmail: actor() });
    expect([second.ended, second.moved, second.paused]).toEqual([[], [], []]);
    expect(byId(second.reports)[f.subscriber]).toMatchObject({ action: 'ALREADY_FREE', endNowSkipped: 'no subscription to end' });
    expect(await rows(f.all)).toEqual(settled);
    expect(await auditOf(f.all)).toHaveLength(2);
    expect(await ledgerOf(f.all)).toHaveLength(1);
  });

  it('--apply --end-now all-subscribed ends every subscription, Ndofire\'s included, but custom tiers and the internal organisation; a second run changes nothing', async () => {
    const f = await fixture();
    const internal = await tenantWithTeam({ tier: 'ELEVATE', members: 0, subscription: 'live' });
    try {
      await prisma.tenant.update({ where: { id: internal.id }, data: { isInternal: true } });
      const ids = [...f.all, internal.id];
      const before = await rows(ids);

      const dry = await run(ids, { endNow: 'all-subscribed' });
      expect(byId(dry.reports)[internal.id]).toMatchObject({ action: 'INTERNAL' });
      expect(dry.text).toContain('internal organisation, unchanged');

      const { ended, moved } = await run(ids, { endNow: 'all-subscribed', apply: true, actorEmail: actor() });
      expect(ended.sort()).toEqual([f.subscriber, f.disabled, f.ndofire].sort());
      expect(moved).toEqual([f.mover]);
      expect(await tiers([f.subscriber, f.disabled, f.ndofire, f.mover])).toEqual({ [f.subscriber]: 'FREE', [f.disabled]: 'FREE', [f.ndofire]: 'FREE', [f.mover]: 'FREE' });
      expect(fakePaystack.calls).toEqual([]);

      const now = await rows(ids);
      for (const id of [f.customSubscriber, f.customHandSet, internal.id, f.free]) expect(now[id]).toEqual(before[id]);
      expect(await auditOf([f.customSubscriber, f.customHandSet, internal.id, f.free])).toEqual([]);
      expect((await auditOf([f.ndofire])).map((a) => a.action)).toEqual(['RELEASE_SUBSCRIPTION_ENDED']);
      expect((await auditOf([f.disabled]))[0]!.details).toMatchObject({ before: { subscriptionCancelAtPeriodEnd: true }, paystackStillActive: false });

      const settled = await rows(ids);
      const second = await run(ids, { endNow: 'all-subscribed', apply: true, actorEmail: actor() });
      expect([second.ended, second.moved, second.paused]).toEqual([[], [], []]);
      expect(await rows(ids)).toEqual(settled);
      expect(await auditOf(ids)).toHaveLength(4);
    } finally {
      // Never left behind as a second internal organisation.
      await prisma.tenant.update({ where: { id: internal.id }, data: { isInternal: false } });
    }
  });

  it('a named custom-tier, internal or unsubscribed organisation is skipped with its reason, never an error; an unknown id is refused', async () => {
    const f = await fixture();
    const internal = await tenantWithTeam({ tier: 'ELEVATE', members: 0, subscription: 'live' });
    try {
      await prisma.tenant.update({ where: { id: internal.id }, data: { isInternal: true } });
      const ids = [...f.all, internal.id];
      const before = await rows(ids);
      const named = [f.customSubscriber, f.customHandSet, internal.id, f.free, f.mover];

      const dry = await run(ids, { endNow: named });
      const by = byId(dry.reports);
      expect(by[f.customSubscriber]).toMatchObject({ action: 'CUSTOM_TIER', endNowSkipped: 'custom tier, unchanged' });
      expect(by[f.customHandSet]).toMatchObject({ action: 'CUSTOM_TIER', endNowSkipped: 'custom tier, unchanged' });
      expect(by[internal.id]).toMatchObject({ action: 'INTERNAL', endNowSkipped: 'internal organisation, unchanged' });
      expect(by[f.free]).toMatchObject({ endNowSkipped: 'no subscription to end' });
      expect(by[f.mover]).toMatchObject({ action: 'MOVE_TO_FREE', endNowSkipped: 'no subscription to end (it moves to Free anyway)' });
      // Not named: left as it is.
      expect(by[f.subscriber]).toMatchObject({ action: 'KEEPS_SUBSCRIPTION', endNowSkipped: null });
      expect(dry.text).toContain('end-now:  skipped: custom tier, unchanged');
      expect(dry.text).toContain('end-now skipped: ');

      const applied = await run(ids, { endNow: named, apply: true, actorEmail: actor() });
      expect(applied.ended).toEqual([]);
      expect(applied.moved).toEqual([f.mover]);
      const now = await rows(ids);
      for (const id of [f.customSubscriber, f.customHandSet, internal.id, f.free, f.subscriber]) expect(now[id]).toEqual(before[id]);

      const refused = await runRefused(ids, { endNow: [f.subscriber, 'no-such-organisation'], apply: true, actorEmail: actor() });
      expect(refused.message).toContain('no-such-organisation');
      expect((await prisma.tenant.findUniqueOrThrow({ where: { id: f.subscriber } })).subscriptionTier).toBe('ELEVATE');
    } finally {
      await prisma.tenant.update({ where: { id: internal.id }, data: { isInternal: false } });
    }
  });

  it('nobody is paused without --allow-pause: ending a subscription onto Free\'s seats refuses, changing nothing; --allow-pause ends and pauses, audited', async () => {
    await writeTierConfig('FREE', { maxSeats: 1 });
    const f = await fixture();
    // A custom-tier organisation over its own seats: never paused here.
    const customOver = await tenantWithTeam({ tier: 'ELEVATE', members: 2, subscription: 'live' });
    await withCustomTier(customOver.id, 0);
    const ids = [...f.all, customOver.id];
    const customMembers = await prisma.user.findMany({ where: { tenantId: customOver.id, role: 'EVENT_ADMIN' }, select: { id: true } });
    const before = await rows(ids);

    const dry = await run(ids, { endNow: [f.subscriber] });
    const by = byId(dry.reports);
    expect(by[f.subscriber]).toMatchObject({ action: 'END_SUBSCRIPTION_NOW', wouldPause: true, membersPaused: 3, seatLimitAfter: 1 });
    expect(by[customOver.id]).toMatchObject({ action: 'CUSTOM_TIER', overSeats: true, wouldPause: false });
    expect(dry.text).toContain('over its seats, but this script leaves it alone');

    const refused = await runRefused(ids, { endNow: [f.subscriber], apply: true, actorEmail: actor() });
    expect(refused.message).toContain('would have members paused');
    expect(refused.message).toContain('--allow-pause');
    expect(await rows(ids)).toEqual(before);
    expect(await auditOf(ids)).toEqual([]);
    expect(await lockedIn(f.subscriberMembers)).toBe(0);

    const { ended, paused } = await run(ids, { endNow: [f.subscriber], apply: true, allowPause: true, actorEmail: actor() });
    expect(ended).toEqual([f.subscriber]);
    expect(paused).toEqual([f.subscriber]);
    expect(await lockedIn(f.subscriberMembers)).toBe(3);
    expect((await auditOf([f.subscriber])).map((a) => a.action)).toEqual(['RELEASE_SUBSCRIPTION_ENDED', 'TEAM_LOCKED_SEAT_DROP']);
    expect(await lockedIn(customMembers.map((m) => m.id))).toBe(0);
    expect((await rows([customOver.id]))[customOver.id]).toEqual(before[customOver.id]);
  });

  it('Ndofire Silent Moves is treated like everyone else: moved to Free, and paused with --allow-pause', async () => {
    await writeTierConfig('FREE', { maxSeats: 0 });
    const ndofire = await tenantWithTeam({ name: 'Ndofire Silent Moves', tier: 'CELEBRATE', members: 1 });
    const members = await prisma.user.findMany({ where: { tenantId: ndofire.id, role: 'EVENT_ADMIN' }, select: { id: true } });

    const { reports } = await run([ndofire.id], {});
    expect(reports[0]).toMatchObject({ action: 'MOVE_TO_FREE', planAfter: 'FREE', wouldPause: true });
    await runRefused([ndofire.id], { apply: true, actorEmail: actor() });
    expect((await tiers([ndofire.id]))[ndofire.id]).toBe('CELEBRATE');

    const { moved, paused } = await run([ndofire.id], { apply: true, allowPause: true, actorEmail: actor() });
    expect([moved, paused]).toEqual([[ndofire.id], [ndofire.id]]);
    expect(await lockedIn(members.map((m) => m.id))).toBe(1);
    expect((await auditOf([ndofire.id])).map((a) => a.action)).toEqual(['RELEASE_MOVED_TO_FREE', 'TEAM_LOCKED_SEAT_DROP']);
  });

  it('--apply needs a super admin as --actor', async () => {
    const f = await fixture();
    expect((await runRefused(f.all, { apply: true, endNow: 'all-subscribed' })).message).toContain('--actor');
    const tenantAdmin = await prisma.user.findFirstOrThrow({ where: { tenantId: f.mover } });
    expect((await runRefused(f.all, { apply: true, endNow: 'all-subscribed', actorEmail: tenantAdmin.email })).message).toContain('No active super admin');
    expect(await tiers([f.mover, f.subscriber])).toEqual({ [f.mover]: 'CELEBRATE', [f.subscriber]: 'ELEVATE' });
  });
});
