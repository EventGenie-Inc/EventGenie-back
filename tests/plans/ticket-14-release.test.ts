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
import { ReleaseRefused, runRelease, NDOFIRE_NAME, type RunOptions } from '../../prisma/release-ticket-14-steps.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 9: the release.
//
//  - a send short only of SMS still being set up says so, and never says
//    to buy more or send to fewer;
//  - the purchase quote shows bought SMS as processing, not usable;
//  - the release switches: vendors and ticketing each refuse every route
//    when off (FEATURES_DISABLED) and work when on;
//  - prisma/release-ticket-14.ts (its steps): a dry run changes nothing;
//    --apply moves today's organisers to Free, audited; it refuses while
//    anyone would be paused, unless --allow-pause.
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
//  The release script's steps, limited to this file's organisations.
// ─────────────────────────────────────────

describe('prisma/release-ticket-14.ts', () => {
  let restoreTiers: () => Promise<void>;

  beforeAll(async () => {
    restoreTiers = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
  });
  beforeEach(async () => {
    // Only Free limits seats unless a test says otherwise.
    await writeTierConfig('CELEBRATE', { maxSeats: null });
    await writeTierConfig('ELEVATE', { maxSeats: null });
  });
  afterAll(async () => {
    await restoreTiers();
  });

  interface Fixture {
    mover: string;
    moverMembers: string[];
    free: string;
    subscriber: string;
    customMover: string;
    ndofire: string;
    all: string[];
  }

  // A tenant with its creator and `members` more people in seat roles.
  const tenantWithTeam = async (data: { name?: string; tier: 'FREE' | 'SPARK' | 'CELEBRATE' | 'ELEVATE'; members: number; code?: string }) => {
    const tenant = await createTenant(data.name);
    tenantIds.push(tenant.id);
    const creator = await createActor('TENANT_ADMIN', tenant.id);
    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { creatorUserId: creator.id, subscriptionTier: data.tier, paystackSubscriptionCode: data.code ?? null },
    });
    const members: string[] = [];
    for (let i = 0; i < data.members; i++) members.push((await createActor('EVENT_ADMIN', tenant.id)).id);
    return { id: tenant.id, members };
  };

  const fixture = async (opts: { moverMembers: number }): Promise<Fixture> => {
    const mover = await tenantWithTeam({ tier: 'CELEBRATE', members: opts.moverMembers });
    const free = await tenantWithTeam({ tier: 'FREE', members: 0 });
    const subscriber = await tenantWithTeam({ tier: 'ELEVATE', members: 3, code: `SUB_r9_${randomUUID()}` });
    const customMover = await tenantWithTeam({ tier: 'ELEVATE', members: 3 });
    const tier = await createCustomTier({ name: `R9 custom ${randomUUID().slice(0, 8)}`, maxSeats: null } as TierOverrides);
    customTierIds.push(tier.id);
    await onCustomTier(customMover.id, tier.id, new Date(Date.now() + 30 * 86_400_000));
    const ndofire = await tenantWithTeam({ name: ` ${NDOFIRE_NAME.toUpperCase()} `, tier: 'FREE', members: 1 });
    return {
      mover: mover.id,
      moverMembers: mover.members,
      free: free.id,
      subscriber: subscriber.id,
      customMover: customMover.id,
      ndofire: ndofire.id,
      all: [mover.id, free.id, subscriber.id, customMover.id, ndofire.id],
    };
  };

  const run = async (f: Fixture, opts: Partial<RunOptions>) => {
    const lines: string[] = [];
    const result = await runRelease({ apply: false, allowPause: false, log: (l) => lines.push(l), tenantIds: f.all, ...opts });
    return { ...result, lines };
  };
  const runRefused = async (f: Fixture, opts: Partial<RunOptions>): Promise<ReleaseRefused> => {
    const err = await run(f, opts).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseRefused);
    return err as ReleaseRefused;
  };

  const tiers = async (ids: string[]) =>
    Object.fromEntries((await prisma.tenant.findMany({ where: { id: { in: ids } } })).map((t) => [t.id, t.subscriptionTier]));
  const auditOf = (ids: string[]) => prisma.adminAuditEntry.findMany({ where: { tenantId: { in: ids } }, orderBy: { createdAt: 'asc' } });
  const lockedIn = (ids: string[]) => prisma.user.count({ where: { id: { in: ids }, lockedAt: { not: null } } });

  it('the dry run lists every organisation and what it becomes, and changes nothing', async () => {
    await writeTierConfig('FREE', { maxSeats: 1 });
    await writeTierConfig('SPARK', { maxSeats: 2 });
    const f = await fixture({ moverMembers: 1 });
    const before = await tiers(f.all);

    const { reports, lines, moved } = await run(f, {});
    const by = Object.fromEntries(reports.map((r) => [r.tenantId, r]));
    expect(by[f.mover]).toMatchObject({ action: 'MOVE_TO_FREE', planNow: 'CELEBRATE', planAfter: 'FREE', teamSize: 2, seatsInUse: 1, seatLimitAfter: 1, wouldPause: false });
    expect(by[f.free]).toMatchObject({ action: 'ALREADY_FREE', planAfter: 'FREE', wouldPause: false });
    expect(by[f.subscriber]).toMatchObject({ action: 'KEEPS_SUBSCRIPTION', liveSubscription: true, planAfter: 'ELEVATE' });
    expect(by[f.customMover]).toMatchObject({ action: 'MOVE_TO_FREE', planNow: by[f.customMover]!.customTier!.name, wouldPause: false });
    expect(by[f.customMover]!.customTier).toMatchObject({ current: true });
    expect(by[f.customMover]!.planAfter).toBe(by[f.customMover]!.customTier!.name);
    expect(by[f.ndofire]).toMatchObject({ action: 'REPORT_ONLY', planAfter: 'FREE', seatsInUse: 1, spark: { seatLimit: 2, fits: true } });
    expect(by[f.mover]!.activeEventPasses).toBe(0);

    expect(lines.join('\n')).toContain('moves to Free');
    expect(lines.join('\n')).toContain('not moved by this script');
    expect(lines.at(-1)).toMatch(/^Dry run: nothing changed/);
    expect(moved).toEqual([]);
    expect(await tiers(f.all)).toEqual(before);
    expect(await auditOf(f.all)).toEqual([]);
  });

  it('--apply moves today\'s organisers to Free, each audited by the actor; the rest are left as they are', async () => {
    await writeTierConfig('FREE', { maxSeats: null });
    const f = await fixture({ moverMembers: 2 });
    const subscriberBefore = await prisma.tenant.findUniqueOrThrow({ where: { id: f.subscriber } });

    const { moved, paused } = await run(f, { apply: true, actorEmail: superAdmin.email.toUpperCase() });
    expect(moved.sort()).toEqual([f.mover, f.customMover].sort());
    expect(paused).toEqual([]);
    expect(await tiers(f.all)).toEqual({ [f.mover]: 'FREE', [f.free]: 'FREE', [f.subscriber]: 'ELEVATE', [f.customMover]: 'FREE', [f.ndofire]: 'FREE' });
    // The custom tier stays on top.
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: f.customMover } })).customTierId).not.toBeNull();
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: f.subscriber } })).paystackSubscriptionCode).toBe(subscriberBefore.paystackSubscriptionCode);

    const audit = await auditOf(f.all);
    expect(audit.map((a) => [a.tenantId, a.action, a.actorUserId])).toEqual(
      expect.arrayContaining([
        [f.mover, 'RELEASE_MOVED_TO_FREE', superAdmin.id],
        [f.customMover, 'RELEASE_MOVED_TO_FREE', superAdmin.id],
      ])
    );
    expect(audit).toHaveLength(2);
    expect(audit.find((a) => a.tenantId === f.mover)!.details).toMatchObject({ release: 'ticket-14', before: { subscriptionTier: 'CELEBRATE' }, after: { subscriptionTier: 'FREE' } });

    // Run again: nothing left to move.
    expect((await run(f, { apply: true, actorEmail: superAdmin.email })).moved).toEqual([]);
    expect(await auditOf(f.all)).toHaveLength(2);
  });

  it('--apply refuses, changing nothing, while anyone would be paused; --allow-pause applies it, audited', async () => {
    await writeTierConfig('FREE', { maxSeats: 1 });
    const f = await fixture({ moverMembers: 2 });
    const before = await tiers(f.all);

    const { reports } = await run(f, {});
    expect(reports.find((r) => r.tenantId === f.mover)).toMatchObject({ wouldPause: true, membersPaused: 2, seatLimitAfter: 1 });

    const refused = await runRefused(f, { apply: true, actorEmail: superAdmin.email });
    expect(refused.message).toContain('would have members paused');
    expect(refused.message).toContain('--allow-pause');
    expect(await tiers(f.all)).toEqual(before);
    expect(await auditOf(f.all)).toEqual([]);
    expect(await lockedIn(f.moverMembers)).toBe(0);

    const { moved, paused } = await run(f, { apply: true, allowPause: true, actorEmail: superAdmin.email });
    expect(moved).toContain(f.mover);
    expect(paused).toEqual([f.mover]);
    expect(await lockedIn(f.moverMembers)).toBe(2);
    expect((await auditOf([f.mover])).map((a) => a.action)).toEqual(['RELEASE_MOVED_TO_FREE', 'TEAM_LOCKED_SEAT_DROP']);
  });

  it('Ndofire Silent Moves is never moved or paused, even over its seats', async () => {
    // Ndofire on a tier with no seats, as nobody else would be left on.
    await writeTierConfig('FREE', { maxSeats: null });
    await writeTierConfig('CELEBRATE', { maxSeats: 0 });
    const f = await fixture({ moverMembers: 0 });
    await prisma.tenant.update({ where: { id: f.ndofire }, data: { subscriptionTier: 'CELEBRATE' } });
    const members = await prisma.user.findMany({ where: { tenantId: f.ndofire, role: 'EVENT_ADMIN' }, select: { id: true } });

    const { reports } = await run(f, {});
    expect(reports.find((r) => r.tenantId === f.ndofire)).toMatchObject({ action: 'REPORT_ONLY', planAfter: 'CELEBRATE', wouldPause: true });

    await run(f, { apply: true, allowPause: true, actorEmail: superAdmin.email });
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: f.ndofire } })).subscriptionTier).toBe('CELEBRATE');
    expect(await lockedIn(members.map((m) => m.id))).toBe(0);
    expect(await auditOf([f.ndofire])).toEqual([]);
  });

  it('--apply needs a super admin as --actor', async () => {
    const f = await fixture({ moverMembers: 0 });
    expect((await runRefused(f, { apply: true })).message).toContain('--actor');
    const tenantAdmin = await prisma.user.findFirstOrThrow({ where: { tenantId: f.mover } });
    expect((await runRefused(f, { apply: true, actorEmail: tenantAdmin.email })).message).toContain('No active super admin');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: f.mover } })).subscriptionTier).toBe('CELEBRATE');
  });
});
