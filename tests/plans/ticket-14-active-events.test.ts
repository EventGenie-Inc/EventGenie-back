import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { type Prisma } from '@prisma/client';
import { eventRepository } from '../../src/modules/event/event.repository.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 3: the active-event limit (decision 3)
//
//  maxEvents counts only active events: published, not finished (the
//  derived status, from the event's days) and not cancelled; never a
//  draft, an archived event, an Event Pass event or a granted one. A draft
//  can always be created (create, the wizard, duplicate); the limit is
//  checked where an event becomes active: publishing, and restoring an
//  archived published event. 403 EVENT_LIMIT_REACHED, as before.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const grantIds: string[] = [];
let superAdmin: Actor;

const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = (daysFromNow: number): Date => {
  const d = new Date(Date.now() + daysFromNow * DAY_MS);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

// A tenant on its own custom tier with this event limit, and its admin.
const setup = async (maxEvents: number | null) => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  // The fixture's maxEvents is typed as a number; empty is set after.
  const tier = await createCustomTier();
  await prisma.customTier.update({ where: { id: tier.id }, data: { maxEvents } });
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, admin };
};

interface EventOpts {
  status?: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
  // One day this many days from today (negative: past); null: no days.
  day?: number | null;
  archived?: boolean;
  pass?: boolean;
  granted?: boolean;
}

const makeEvent = async (tenantId: string, userId: string, opts: EventOpts = {}) => {
  const event = await prisma.event.create({
    data: {
      tenantId,
      createdByUserId: userId,
      name: `Active ${randomUUID().slice(0, 8)}`,
      hostName: 'Host',
      status: opts.status ?? 'PUBLISHED',
      isArchived: opts.archived ?? false,
      ...(opts.archived && { archivedAt: new Date() }),
      createdBy: userId,
      updatedBy: userId,
    },
  });
  const day = opts.day === undefined ? 10 : opts.day;
  if (day !== null) {
    await prisma.eventDay.create({
      data: { eventId: event.id, label: 'Day 1', date: utcDay(day), location: 'Venue', address: '1 Test Road', createdBy: userId, updatedBy: userId },
    });
  }
  if (opts.pass) await prisma.eventPass.create({ data: { eventId: event.id, tenantId, passTier: 'SMALL' } });
  if (opts.granted) {
    const grant = await prisma.eventGrant.create({ data: { sourceEventId: event.id, name: 'Granted', grantedTier: 'CELEBRATE', createdByUserId: userId } });
    grantIds.push(grant.id);
    await prisma.event.update({ where: { id: event.id }, data: { eventGrantId: grant.id } });
  }
  return event;
};

// Holds a lock in a transaction of the test's own while `during` runs, then
// lets it go: what is waiting on that lock must not have finished meanwhile.
const whileHolding = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>, during: () => Promise<void>) => {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const isHeld = new Promise<void>((r) => (held = r));
  const holder = prisma.$transaction(async (tx) => {
    await lock(tx);
    held();
    await released;
  }, { timeout: 30_000 });
  await isHeld;
  try {
    await during();
  } finally {
    release();
    await holder;
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const publish = (eventId: string, actor: Actor) => request(app).post(`/api/events/${eventId}/publish`).set(headersFor(actor));
const restore = (eventId: string) => request(app).post(`/api/events/${eventId}/reactivate`).set(headersFor(superAdmin));
const statusOf = async (eventId: string) => (await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).status;
const me = (actor: Actor) => request(app).get('/api/tenants/me').set(headersFor(actor));

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

// A tenant on a standard tier (ELEVATE, its row written with this event
// limit and put back after the test): the plan's own wording, not a custom
// tier's.
let restoreTiers: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (restoreTiers) await restoreTiers();
  restoreTiers = null;
});
const setupStandard = async (maxEvents: number) => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { maxEvents });
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  return { tenantId: tenant.id, admin: await createActor('TENANT_ADMIN', tenant.id) };
};

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds, grantIds });
  await prisma.eventDraft.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteTenantsDeep(tenantIds);
  await prisma.user.deleteMany({ where: { id: superAdmin.id } });
}, 180_000);

describe('what counts', () => {
  it('only published events that are not finished, cancelled, archived, on a pass or granted', async () => {
    const { tenantId, admin } = await setup(null);
    expect(await eventRepository.countActive(tenantId)).toBe(0);

    await makeEvent(tenantId, admin.id, { day: 10 }); // counts
    await makeEvent(tenantId, admin.id, { day: null }); // counts: no days, never finishes
    await makeEvent(tenantId, admin.id, { day: 0 }); // counts: today, not over until the end of the day
    expect(await eventRepository.countActive(tenantId)).toBe(3);

    await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    await makeEvent(tenantId, admin.id, { status: 'DRAFT', day: null });
    await makeEvent(tenantId, admin.id, { day: -2 }); // finished
    await makeEvent(tenantId, admin.id, { status: 'CANCELLED' });
    await makeEvent(tenantId, admin.id, { archived: true });
    await makeEvent(tenantId, admin.id, { pass: true });
    await makeEvent(tenantId, admin.id, { granted: true });
    expect(await eventRepository.countActive(tenantId)).toBe(3);
  }, 60_000);

  it("finished is the existing derived status: a day's own end time decides, and a later day keeps it active", async () => {
    const { tenantId, admin } = await setup(null);
    const ended = await makeEvent(tenantId, admin.id, { day: 0 });
    // Today's day with an end time already passed: COMPLETED, not counted.
    const dayRow = await prisma.eventDay.findFirstOrThrow({ where: { eventId: ended.id } });
    await prisma.eventDay.update({ where: { id: dayRow.id }, data: { endTime: new Date(Date.now() - 60_000) } });
    expect(await eventRepository.countActive(tenantId)).toBe(0);
    const detail = await request(app).get(`/api/events/${ended.id}`).set(headersFor(admin));
    expect(detail.body.data.status).toBe('COMPLETED');

    // A second, later day: active again. An archived day doesn't count.
    const later = await prisma.eventDay.create({
      data: { eventId: ended.id, label: 'Day 2', date: utcDay(5), location: 'Venue', address: '1 Test Road', createdBy: admin.id, updatedBy: admin.id },
    });
    expect(await eventRepository.countActive(tenantId)).toBe(1);
    await prisma.eventDay.update({ where: { id: later.id }, data: { isArchived: true } });
    expect(await eventRepository.countActive(tenantId)).toBe(0);
  }, 60_000);
});

describe('drafts are never refused', () => {
  // Ticket 22, Round 3: a limit of 0 is a vendor-only plan (no events), so
  // creating is refused there (tests/custom-plan-invoices); at any other
  // limit a draft is still made.
  it('POST /api/events at the limit makes a draft', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id); // at the limit
    const res = await request(app).post('/api/events').set(headersFor(admin)).send({ name: 'Draft at the limit', hostName: 'Host' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.status).toBe('DRAFT');
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it("the wizard's materialize at the limit makes a draft", async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id); // at the limit
    const saved = await request(app).put('/api/event-drafts/current').set(headersFor(admin)).send({
      currentStep: 4,
      payload: { name: 'Wizard at the limit', hostName: 'Host', days: [{ label: 'Day 1', date: '2030-01-01T00:00:00', location: 'Somewhere', address: '1 Test Road' }] },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const made = await request(app).post('/api/event-drafts/current/materialize').set(headersFor(admin));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(await statusOf(made.body.data.event.id)).toBe('DRAFT');
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it('duplicating at the limit makes a draft, with no check', async () => {
    const { tenantId, admin } = await setup(1);
    const source = await makeEvent(tenantId, admin.id); // at the limit
    const res = await request(app).post(`/api/events/${source.id}/duplicate`).set(headersFor(admin)).send({ name: 'Copy at the limit', firstDate: '2030-02-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const copy = await prisma.event.findFirstOrThrow({ where: { tenantId, name: 'Copy at the limit' } });
    expect(copy.status).toBe('DRAFT');
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it('publishing waits for the event-limit lock, so it counts what another publish just made active', async () => {
    const { tenantId, admin } = await setup(1);
    const draft = await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    let pending!: Promise<request.Response>;
    await whileHolding((tx) => eventRepository.lockEventCreation(tx, tenantId), async () => {
      pending = publish(draft.id, admin).then((r) => r);
      await pause(700);
      expect(await statusOf(draft.id)).toBe('DRAFT');
    });
    expect((await pending).status).toBe(200);
  }, 60_000);
});

describe('publishing is checked', () => {
  it('refused at the limit with EVENT_LIMIT_REACHED, the draft left a draft; allowed once there is room', async () => {
    const { tenantId, admin } = await setupStandard(1);
    const live = await makeEvent(tenantId, admin.id);
    const draft = await makeEvent(tenantId, admin.id, { status: 'DRAFT' });

    const refused = await publish(draft.id, admin);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EVENT_LIMIT_REACHED');
    expect(refused.body.message).toMatch(/allows a maximum of 1 active event\(s\)/);
    expect(refused.body.message).toBe(
      'The Elevate plan allows a maximum of 1 active event(s). Archive an existing event or upgrade your plan to publish another.'
    );
    expect(await statusOf(draft.id)).toBe('DRAFT');

    // With payments off: the free-trial wording, no plan named.
    vi.stubEnv('FEATURES_DISABLED', 'payments');
    const launch = await publish(draft.id, admin);
    expect(launch.body.code).toBe('EVENT_LIMIT_REACHED');
    expect(launch.body.message).toMatch(/free trial/);
    expect(launch.body.message).not.toMatch(/plan|upgrade/i);
    vi.stubEnv('FEATURES_DISABLED', '');

    // Cancelling the live one frees its place.
    expect((await request(app).post(`/api/events/${live.id}/cancel`).set(headersFor(admin))).status).toBe(200);
    const ok = await publish(draft.id, admin);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await statusOf(draft.id)).toBe('PUBLISHED');
  }, 60_000);

  it('finished, cancelled, archived and draft events take no place', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id, { day: -3 });
    await makeEvent(tenantId, admin.id, { status: 'CANCELLED' });
    await makeEvent(tenantId, admin.id, { archived: true });
    await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    const draft = await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    expect((await publish(draft.id, admin)).status).toBe(200);
  }, 60_000);

  it('at the limit a publish is refused (a custom tier names itself); a limit of 0 has no events at all; empty never refuses', async () => {
    const one = await setup(1);
    await makeEvent(one.tenantId, one.admin.id); // at the limit
    const draft = await makeEvent(one.tenantId, one.admin.id, { status: 'DRAFT' });
    const refused = await publish(draft.id, one.admin);
    expect(refused.body.code).toBe('EVENT_LIMIT_REACHED');
    expect(refused.body.message).toMatch(/limit of 1 active event\(s\) on your Trial \S+ plan/);

    // Ticket 22, Round 3: a vendor-only plan.
    const zero = await setup(0);
    const first = await makeEvent(zero.tenantId, zero.admin.id, { status: 'DRAFT' });
    const none = await publish(first.id, zero.admin);
    expect(none.status).toBe(403);
    expect(none.body.code).toBe('EVENTS_NOT_ON_PLAN');
    expect(none.body.message).toMatch(/Events aren't available on your Trial \S+ plan/);

    const open = await setup(null);
    for (let i = 0; i < 3; i++) await makeEvent(open.tenantId, open.admin.id);
    const another = await makeEvent(open.tenantId, open.admin.id, { status: 'DRAFT' });
    expect((await publish(another.id, open.admin)).status).toBe(200);
  }, 60_000);

  it('a granted event or an Event Pass event publishes at the limit, and stays uncounted', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id); // at the limit
    const granted = await makeEvent(tenantId, admin.id, { status: 'DRAFT', granted: true });
    const passed = await makeEvent(tenantId, admin.id, { status: 'DRAFT', pass: true });
    expect((await publish(granted.id, admin)).status).toBe(200);
    expect((await publish(passed.id, admin)).status).toBe(200);
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it('a draft whose days have all passed publishes at the limit: it would be finished, so it never counts', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id); // at the limit
    const past = await makeEvent(tenantId, admin.id, { status: 'DRAFT', day: -4 });
    const res = await publish(past.id, admin);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.status).toBe('COMPLETED');
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it('two publishes at once with room for one: exactly one goes through (under the event-limit lock)', async () => {
    const { tenantId, admin } = await setup(1);
    const a = await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    const b = await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    const results = await Promise.all([publish(a.id, admin), publish(b.id, admin)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(results.find((r) => r.status === 403)!.body.code).toBe('EVENT_LIMIT_REACHED');
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);
});

describe('restoring an archived event', () => {
  it('a published, unfinished one is checked; a draft, cancelled or finished one restores freely', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id); // at the limit
    const published = await makeEvent(tenantId, admin.id, { archived: true });
    const draft = await makeEvent(tenantId, admin.id, { status: 'DRAFT', archived: true });
    const cancelled = await makeEvent(tenantId, admin.id, { status: 'CANCELLED', archived: true });
    const finished = await makeEvent(tenantId, admin.id, { day: -5, archived: true });

    const refused = await restore(published.id);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EVENT_LIMIT_REACHED');
    expect((await prisma.event.findUniqueOrThrow({ where: { id: published.id } })).isArchived).toBe(true);

    for (const e of [draft, cancelled, finished]) {
      const res = await restore(e.id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect(await eventRepository.countActive(tenantId)).toBe(1);
  }, 60_000);

  it('an archived Event Pass or granted event restores at the limit', async () => {
    const { tenantId, admin } = await setup(1);
    await makeEvent(tenantId, admin.id);
    const passed = await makeEvent(tenantId, admin.id, { archived: true, pass: true });
    const granted = await makeEvent(tenantId, admin.id, { archived: true, granted: true });
    expect((await restore(passed.id)).status).toBe(200);
    expect((await restore(granted.id)).status).toBe(200);
  }, 60_000);
});

describe('plan usage on GET /api/tenants/me', () => {
  it('eventLimit gives the active events and the limit', async () => {
    const { tenantId, admin } = await setup(3);
    await makeEvent(tenantId, admin.id);
    await makeEvent(tenantId, admin.id, { status: 'DRAFT' });
    await makeEvent(tenantId, admin.id, { day: -3 });
    const res = await me(admin);
    expect(res.status).toBe(200);
    expect(res.body.data.eventLimit).toEqual({ limit: 3, currentCount: 1 });

    const open = await setup(null);
    expect((await me(open.admin)).body.data.eventLimit).toEqual({ limit: null, currentCount: 0 });
  }, 60_000);
});
