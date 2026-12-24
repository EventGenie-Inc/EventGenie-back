import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { type EventStatus, type InviteStatus, type PlatformRole } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { canBuyCredits } from '../../src/modules/credit-purchase/credit-buyer.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 7c: three reads for the Round 7 frontend.
//
//  - GET /api/config/plans: each standard plan's six credit and size
//    limits, null for unlimited; nothing else, no custom tier;
//  - GET /api/credits' canBuyCredits: the purchase route's answer, for a
//    tenant admin, the creator, an event admin and a vendor;
//  - GET /api/credits' largestPendingGuests and largestEventGuests: active
//    events only (finished, cancelled, draft and archived ones don't count),
//    and which guests count.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];

const LIMIT_KEYS = ['maxSmsPerMonth', 'emailCredits', 'reminderRoundsPerPeriod', 'announcementsPerPeriod', 'maxSeats', 'maxEvents'] as const;

interface Org {
  tenantId: string;
  admin: Actor;
}

const org = async (): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id } });
  return { tenantId: tenant.id, admin };
};

const credits = (actor: Actor, query = '') => request(app).get(`/api/credits${query}`).set(headersFor(actor));
const purchaseQuote = (actor: Actor) => request(app).post('/api/credits/purchase/quote').set(headersFor(actor)).send({ email: 100 });

beforeEach(() => {
  installFirebaseMock();
});

afterAll(async () => {
  await prisma.eventPass.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 120_000);

// ─────────────────────────────────────────

describe('GET /api/config/plans: each plan\'s limits', () => {
  let restore: () => Promise<void>;

  beforeAll(async () => {
    restore = await saveTierConfigs(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
    await writeTierConfig('FREE', { maxSmsPerMonth: 0, emailCredits: 50, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 1, maxSeats: 1, maxEvents: 2 });
    await writeTierConfig('SPARK', { maxSmsPerMonth: 25, emailCredits: 300, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 3, maxSeats: 2, maxEvents: 4 });
    await writeTierConfig('CELEBRATE', { maxSmsPerMonth: 100, emailCredits: 1000, reminderRoundsPerPeriod: 6, announcementsPerPeriod: 8, maxSeats: 5, maxEvents: null });
    await writeTierConfig('ELEVATE', { maxSmsPerMonth: null, emailCredits: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null, maxSeats: null, maxEvents: null });
  });

  afterAll(async () => {
    await restore();
  });

  it('every plan has all six, by their PLAN_LIMIT_KEYS names, null for unlimited and 0 for none; cached for 5 minutes', async () => {
    const res = await request(app).get('/api/config/plans');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const limitsOf = (tier: string) => {
      const plan = res.body.data.plans.find((p: { tier: string }) => p.tier === tier);
      return Object.fromEntries(LIMIT_KEYS.map((k) => [k, plan[k]]));
    };
    for (const plan of res.body.data.plans) {
      for (const key of LIMIT_KEYS) expect(plan, `${plan.tier}.${key}`).toHaveProperty(key);
    }
    expect(limitsOf('FREE')).toEqual({ maxSmsPerMonth: 0, emailCredits: 50, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 1, maxSeats: 1, maxEvents: 2 });
    expect(limitsOf('SPARK')).toEqual({ maxSmsPerMonth: 25, emailCredits: 300, reminderRoundsPerPeriod: 2, announcementsPerPeriod: 3, maxSeats: 2, maxEvents: 4 });
    expect(limitsOf('CELEBRATE')).toEqual({ maxSmsPerMonth: 100, emailCredits: 1000, reminderRoundsPerPeriod: 6, announcementsPerPeriod: 8, maxSeats: 5, maxEvents: null });
    expect(limitsOf('ELEVATE')).toEqual({ maxSmsPerMonth: null, emailCredits: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null, maxSeats: null, maxEvents: null });
  });

  it('nothing private: only the four standard plans, no other setting, and the same answer for a tenant on a custom tier', async () => {
    const o = await org();
    const tier = await createCustomTier({ maxEvents: 777, maxSeats: 777, emailCredits: 777 } as Parameters<typeof createCustomTier>[0]);
    customTierIds.push(tier.id);
    await onCustomTier(o.tenantId, tier.id);

    const anonymous = await request(app).get('/api/config/plans');
    const signedIn = await request(app).get('/api/config/plans').set(headersFor(o.admin));
    expect(signedIn.body).toEqual(anonymous.body);
    expect(anonymous.body.data.plans.map((p: { tier: string }) => p.tier)).toEqual(['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE']);
    for (const plan of anonymous.body.data.plans) {
      // onceOffPriceCents: Round 8. The two website switches: Ticket 18.
      expect(Object.keys(plan).sort()).toEqual(['offered', 'pricesCents', 'onceOffPriceCents', 'tier', 'publicEventsOnWebsite', 'publicVendorListing', 'vendorPublicPage', ...LIMIT_KEYS].sort());
    }
    expect(JSON.stringify(anonymous.body)).not.toContain('777');
  });
});

// ─────────────────────────────────────────

describe('GET /api/credits: canBuyCredits', () => {
  it('matches the purchase route for a tenant admin, the creator, an event admin and a vendor', async () => {
    const o = await org();
    const creator = await createActor('EVENT_ADMIN', o.tenantId);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { creatorUserId: creator.id } });
    const tenantAdmin = o.admin; // no longer the creator
    const eventAdmin = await createActor('EVENT_ADMIN', o.tenantId);
    const vendor = await createActor('EVENT_VENDOR', o.tenantId);

    const cases: [string, Actor, boolean][] = [
      ['tenant admin', tenantAdmin, true],
      ['creator (an event admin)', creator, true],
      ['event admin', eventAdmin, false],
    ];
    for (const [who, actor, expected] of cases) {
      const res = await credits(actor);
      expect(res.status, who).toBe(200);
      expect(res.body.data.canBuyCredits, who).toBe(expected);
      const bought = await purchaseQuote(actor);
      expect(bought.status, who).toBe(expected ? 200 : 403);
      // The one shared check gives the same answer.
      expect(await canBuyCredits(actor), who).toBe(expected);
    }

    // A vendor can't read the balance at all (event admins and up), so
    // canBuyCredits is never shown to one; the shared check and the
    // purchase route both say no.
    expect((await credits(vendor)).status).toBe(403);
    expect(await canBuyCredits(vendor)).toBe(false);
    expect((await purchaseQuote(vendor)).status).toBe(403);
  });

  it('the creator is whoever the organisation names: the old creator, a tenant admin, still can; an event admin made creator can', async () => {
    const o = await org();
    const eventAdmin = await createActor('EVENT_ADMIN', o.tenantId);
    expect((await credits(eventAdmin)).body.data.canBuyCredits).toBe(false);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { creatorUserId: eventAdmin.id } });
    expect((await credits(eventAdmin)).body.data.canBuyCredits).toBe(true);
    expect((await purchaseQuote(eventAdmin)).status).toBe(200);
  });

  it('a super admin reading an organisation\'s credits can\'t buy for it (the purchase route says 400: no organisation)', async () => {
    const o = await org();
    const superAdmin = await createActor('SUPER_ADMIN' as PlatformRole, null);
    const res = await credits(superAdmin, `?tenantId=${o.tenantId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.canBuyCredits).toBe(false);
    expect((await purchaseQuote(superAdmin)).status).toBe(400);
  });
});

// ─────────────────────────────────────────

const DELIVERED = new Date(Date.now() - 2 * 24 * 3600_000);

interface GuestSpec {
  status?: InviteStatus;
  delivered?: boolean;
  archived?: boolean;
  inviteArchived?: boolean;
  plusOneOf?: string;
  pendingApproval?: boolean;
  ticketPurchase?: boolean;
}

const addGuest = async (eventId: string, userId: string, spec: GuestSpec = {}): Promise<string> => {
  const guest = await prisma.guest.create({
    data: {
      eventId,
      firstName: 'Guest',
      surname: randomUUID().slice(0, 8),
      email: `r7c-${randomUUID()}@test.invalid`,
      isArchived: spec.archived ?? false,
      hostGuestId: spec.plusOneOf ?? null,
      pendingApproval: spec.pendingApproval ?? false,
      source: spec.ticketPurchase ? 'TICKET_PURCHASE' : null,
    },
  });
  await prisma.invite.create({
    data: {
      eventId,
      guestId: guest.id,
      token: randomUUID(),
      status: spec.status ?? 'PENDING',
      deliveryMethod: 'EMAIL',
      deliveredAt: spec.delivered === false ? null : DELIVERED,
      isArchived: spec.inviteArchived ?? false,
      createdBy: userId,
      updatedBy: userId,
    },
  });
  return guest.id;
};

const addGuests = async (eventId: string, userId: string, count: number, spec: GuestSpec = {}) => {
  for (let i = 0; i < count; i++) await addGuest(eventId, userId, spec);
};

type EventKind = 'active' | 'finished' | 'cancelled' | 'draft' | 'archived';

const eventOf = async (o: Org, kind: EventKind): Promise<string> => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  const status: EventStatus = kind === 'cancelled' ? 'CANCELLED' : kind === 'draft' ? 'DRAFT' : 'PUBLISHED';
  await prisma.event.update({ where: { id: event.id }, data: { status, isArchived: kind === 'archived' } });
  if (kind === 'finished') await prisma.eventDay.update({ where: { id: day.id }, data: { date: new Date('2020-01-01') } });
  return event.id;
};

const counts = async (actor: Actor, query = '') => {
  const res = await credits(actor, query);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { largestPendingGuests: res.body.data.largestPendingGuests, largestEventGuests: res.body.data.largestEventGuests };
};

describe('GET /api/credits: largestPendingGuests and largestEventGuests', () => {
  it('the largest of each across the active events (possibly different events); finished, cancelled, draft and archived events and other organisations don\'t count', async () => {
    const o = await org();
    // A: the most guests (6), 2 of them pending.
    const a = await eventOf(o, 'active');
    await addGuests(a, o.admin.id, 2);
    await addGuests(a, o.admin.id, 4, { status: 'ACCEPTED' });
    // B: the most pending (4), 4 guests.
    const b = await eventOf(o, 'active');
    await addGuests(b, o.admin.id, 4);
    // Bigger, but not active.
    for (const kind of ['finished', 'cancelled', 'draft', 'archived'] as const) {
      await addGuests(await eventOf(o, kind), o.admin.id, 10);
    }
    // Another organisation's.
    const other = await org();
    await addGuests(await eventOf(other, 'active'), other.admin.id, 20);

    expect(await counts(o.admin)).toEqual({ largestPendingGuests: 4, largestEventGuests: 6 });
    // The same for an event admin, and a super admin naming the organisation.
    expect(await counts(await createActor('EVENT_ADMIN', o.tenantId))).toEqual({ largestPendingGuests: 4, largestEventGuests: 6 });
    expect(await counts(await createActor('SUPER_ADMIN', null), `?tenantId=${o.tenantId}`)).toEqual({ largestPendingGuests: 4, largestEventGuests: 6 });
  });

  it('which guests count: pending is invited (delivered), not replied, live; plus-ones, archived guests and registrations awaiting approval are never counted', async () => {
    const o = await org();
    const e = await eventOf(o, 'active');
    const host = await addGuest(e, o.admin.id); // pending 1
    await addGuests(e, o.admin.id, 2); // pending 3
    // Guests, not pending:
    await addGuest(e, o.admin.id, { status: 'ACCEPTED' });
    await addGuest(e, o.admin.id, { status: 'DECLINED' });
    await addGuest(e, o.admin.id, { delivered: false }); // not invited yet
    await addGuest(e, o.admin.id, { ticketPurchase: true }); // a ticket holder counts as accepted
    await addGuest(e, o.admin.id, { inviteArchived: true }); // no live invitation
    // Not guests at all here (each with a delivered, pending invitation):
    await addGuest(e, o.admin.id, { archived: true });
    await addGuest(e, o.admin.id, { plusOneOf: host });
    await addGuest(e, o.admin.id, { pendingApproval: true });

    expect(await counts(o.admin)).toEqual({ largestPendingGuests: 3, largestEventGuests: 8 });
  });

  it('an active event with an Event Pass counts (credits are always the organisation\'s)', async () => {
    const o = await org();
    await addGuests(await eventOf(o, 'active'), o.admin.id, 2);
    const passed = await eventOf(o, 'active');
    await addGuests(passed, o.admin.id, 5);
    await prisma.eventPass.create({ data: { eventId: passed, tenantId: o.tenantId, passTier: 'LARGE' } });
    expect(await counts(o.admin)).toEqual({ largestPendingGuests: 5, largestEventGuests: 5 });
  });

  it('0 for both with no active event, whatever the others hold', async () => {
    const empty = await org();
    expect(await counts(empty.admin)).toEqual({ largestPendingGuests: 0, largestEventGuests: 0 });

    const o = await org();
    for (const kind of ['finished', 'cancelled', 'draft', 'archived'] as const) {
      await addGuests(await eventOf(o, kind), o.admin.id, 3);
    }
    await eventOf(o, 'active'); // active, no guests
    expect(await counts(o.admin)).toEqual({ largestPendingGuests: 0, largestEventGuests: 0 });
  });
});
