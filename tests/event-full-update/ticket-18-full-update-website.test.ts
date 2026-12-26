import { randomBytes, randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, assign, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { eventRepository } from '../../src/modules/event/event.repository.js';
import { programItemRepository } from '../../src/modules/program-item/program-item.repository.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 3a: Edit event saves the website switch with the rest.
//
//  PUT /api/events/:id/full takes event.showOnWebsite (left out:
//  unchanged), under PUT /api/events/:id/website's own rule, in the save's
//  transaction: any refusal, the switch's or another part's, saves nothing.
// ─────────────────────────────────────────

const HEX_TOKEN = /^[0-9a-f]{64}$/;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
type Org = { tenantId: string; admin: Actor };
let superAdmin: Actor;
let org: Org;
let free: Org;
let noWebsite: Org;
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { publicEventsEnabled: false, publicEventsOnWebsite: false });
  await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  await writeTierConfig('ELEVATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  org = await createOrganisation(tenantIds, 'CELEBRATE');
  free = await createOrganisation(tenantIds, 'FREE');
  // Public events, but not on the website.
  const tier = await createCustomTier({ publicEventsEnabled: true, publicEventsOnWebsite: false } as never);
  customTierIds.push(tier.id);
  noWebsite = await createOrganisation(tenantIds, 'ELEVATE');
  await onCustomTier(noWebsite.tenantId, tier.id);
}, 60_000);

afterAll(async () => {
  await prisma.eventPass.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => installFirebaseMock());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const makeEvent = async (owner: Org, data: Partial<Prisma.EventUncheckedCreateInput> = {}) => {
  const by = owner.admin.id;
  const event = await prisma.event.create({
    data: {
      tenantId: owner.tenantId,
      createdByUserId: by,
      name: `Full ${randomUUID().slice(0, 8)}`,
      hostName: 'The Hosts',
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      createdBy: by,
      updatedBy: by,
      ...data,
    },
  });
  await prisma.memoryHub.create({ data: { eventId: event.id, isPublic: false, createdBy: by, updatedBy: by } });
  const day = await prisma.eventDay.create({
    data: { eventId: event.id, label: 'Day 1', date: new Date('2027-05-01'), location: 'Hall', address: '1 Road, Cape Town', createdBy: by, updatedBy: by },
  });
  return { ...event, dayId: day.id };
};

const stored = (id: string) => prisma.event.findUniqueOrThrow({ where: { id } });
const full = (actor: Actor, id: string, body: object) => request(app).put(`/api/events/${id}/full`).set(headersFor(actor)).send(body);
const website = (actor: Actor, id: string, showOnWebsite: unknown) =>
  request(app).put(`/api/events/${id}/website`).set(headersFor(actor)).send({ showOnWebsite });

// Everything a save here could write, updatedAt included.
const snapshot = async (eventId: string) =>
  JSON.stringify({
    event: await prisma.event.findUnique({ where: { id: eventId } }),
    days: await prisma.eventDay.findMany({ where: { eventId }, orderBy: { id: 'asc' } }),
    fields: await prisma.rsvpField.findMany({ where: { eventId }, orderBy: { id: 'asc' } }),
    program: await prisma.eventProgram.findMany({ where: { eventId }, include: { programItems: true } }),
    hub: await prisma.memoryHub.findMany({ where: { eventId } }),
  });

// The rest of an edit, each part of it valid.
const restOfEdit = (dayId: string) => ({
  days: [{ id: dayId, label: 'The day' }, { label: 'Brunch', date: '2027-05-02', location: 'Cafe', address: '3 Beach Rd' }],
  memoryHub: { opensAt: '2027-05-01T18:00:00' },
});

// Refused by the full update with the rest of the edit unsaved, and in
// PUT /website's own status, code and words on the same event.
const refusedAsWebsite = async (actor: Actor, event: { id: string; dayId: string }) => {
  const before = await snapshot(event.id);
  const res = await full(actor, event.id, { event: { name: 'Not saved', showOnWebsite: true }, ...restOfEdit(event.dayId) });
  expect(await snapshot(event.id)).toBe(before);
  const own = await website(actor, event.id, true);
  expect(own.status).toBeGreaterThanOrEqual(400);
  expect({ status: res.status, body: res.body }).toEqual({ status: own.status, body: own.body });
  return res;
};

describe('on, off and left out', () => {
  it('on, with the rest of the edit; the answer has it, as GET does', async () => {
    const event = await makeEvent(org);
    const res = await full(org.admin, event.id, { event: { name: 'Renamed', showOnWebsite: true }, ...restOfEdit(event.dayId) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: event.id, name: 'Renamed', visibility: 'PUBLIC', showOnWebsite: true });
    expect(res.body.data.eventDays.map((d: { label: string }) => d.label)).toEqual(['The day', 'Brunch']);
    expect(await stored(event.id)).toMatchObject({ name: 'Renamed', showOnWebsite: true });
    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(org.admin));
    expect(detail.body.data.showOnWebsite).toBe(true);
  }, 60_000);

  it('the switch alone is a change: saved, recording who', async () => {
    const event = await makeEvent(org, { updatedBy: 'someone-else' });
    const on = await full(org.admin, event.id, { event: { showOnWebsite: true } });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(await stored(event.id)).toMatchObject({ showOnWebsite: true, updatedBy: org.admin.id });
    const off = await full(org.admin, event.id, { event: { showOnWebsite: false } });
    expect(off.status).toBe(200);
    expect(off.body.data.showOnWebsite).toBe(false);
    expect((await stored(event.id)).showOnWebsite).toBe(false);
  }, 60_000);

  it('left out: unchanged, on or off, and still in the answer', async () => {
    for (const showOnWebsite of [true, false]) {
      const event = await makeEvent(org, { showOnWebsite });
      const res = await full(org.admin, event.id, { event: { name: 'Renamed' } });
      expect(res.status).toBe(200);
      expect(res.body.data.showOnWebsite).toBe(showOnWebsite);
      expect(await stored(event.id)).toMatchObject({ name: 'Renamed', showOnWebsite });
    }
  }, 60_000);

  it('the stored value re-sent writes nothing', async () => {
    const event = await makeEvent(org, { showOnWebsite: true, shareToken: randomBytes(32).toString('hex') });
    const before = await snapshot(event.id);
    expect((await full(org.admin, event.id, { event: { showOnWebsite: true } })).status).toBe(200);
    expect(await snapshot(event.id)).toBe(before);
  }, 60_000);

  it('off is always allowed: off the plan, public events off, or on a private event; a lapsed plan re-sending on still saves', async () => {
    const lapsed = await makeEvent(noWebsite, { showOnWebsite: true });
    const resent = await full(noWebsite.admin, lapsed.id, { event: { name: 'Still saves', showOnWebsite: true } });
    expect(resent.status, JSON.stringify(resent.body)).toBe(200);
    expect(await stored(lapsed.id)).toMatchObject({ name: 'Still saves', showOnWebsite: true });

    vi.stubEnv('FEATURES_DISABLED', 'publicEvents,publicWebsite');
    expect((await full(noWebsite.admin, lapsed.id, { event: { showOnWebsite: false } })).status).toBe(200);
    expect((await stored(lapsed.id)).showOnWebsite).toBe(false);
    const priv = await makeEvent(free, { visibility: 'PRIVATE' });
    expect((await full(free.admin, priv.id, { event: { showOnWebsite: false } })).status).toBe(200);
  }, 60_000);
});

describe('judged on the visibility the save leaves', () => {
  it('public and on in one request: both saved', async () => {
    const event = await makeEvent(org, { visibility: 'PRIVATE' });
    const res = await full(org.admin, event.id, { event: { visibility: 'PUBLIC', showOnWebsite: true } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ visibility: 'PUBLIC', showOnWebsite: true });
    expect(await stored(event.id)).toMatchObject({ visibility: 'PUBLIC', showOnWebsite: true, shareToken: expect.stringMatching(HEX_TOKEN) });
  }, 60_000);

  it('private and on in one request: refused, whether it was on or off, nothing saved', async () => {
    for (const showOnWebsite of [true, false]) {
      const event = await makeEvent(org, { showOnWebsite });
      const before = await snapshot(event.id);
      const res = await full(org.admin, event.id, { event: { name: 'Not saved', visibility: 'PRIVATE', showOnWebsite: true }, ...restOfEdit(event.dayId) });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('EVENT_WEBSITE_PUBLIC_ONLY');
      expect(await snapshot(event.id)).toBe(before);
    }
  }, 60_000);

  it('going private clears it, sent as off or left out', async () => {
    for (const extra of [{}, { showOnWebsite: false }]) {
      const event = await makeEvent(org, { showOnWebsite: true });
      const res = await full(org.admin, event.id, { event: { visibility: 'PRIVATE', ...extra } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ visibility: 'PRIVATE', showOnWebsite: false });
      expect(await stored(event.id)).toMatchObject({ visibility: 'PRIVATE', showOnWebsite: false });
    }
  }, 60_000);
});

describe('each refusal is PUT /website\'s own, with nothing else saved', () => {
  it('a private event: 422 EVENT_WEBSITE_PUBLIC_ONLY', async () => {
    const res = await refusedAsWebsite(org.admin, await makeEvent(org, { visibility: 'PRIVATE' }));
    expect([res.status, res.body.code]).toEqual([422, 'EVENT_WEBSITE_PUBLIC_ONLY']);
  }, 60_000);

  it('public events switched off: the 422, before the plan', async () => {
    const event = await makeEvent(noWebsite);
    vi.stubEnv('FEATURES_DISABLED', 'publicEvents');
    const res = await refusedAsWebsite(noWebsite.admin, event);
    expect(res.status).toBe(422);
    expect(res.body.code).toBeUndefined();
    expect(res.body.message).toMatch(/Public events aren't available yet/);
  }, 60_000);

  it('the organisation\'s plan: 403 EVENT_WEBSITE_NOT_ON_PLAN; a Large Event Pass doesn\'t give it', async () => {
    const custom = await refusedAsWebsite(noWebsite.admin, await makeEvent(noWebsite));
    expect([custom.status, custom.body.code]).toEqual([403, 'EVENT_WEBSITE_NOT_ON_PLAN']);
    const passed = await makeEvent(free);
    await prisma.eventPass.create({ data: { eventId: passed.id, tenantId: free.tenantId, passTier: 'LARGE' } });
    const res = await refusedAsWebsite(free.admin, passed);
    expect([res.status, res.body.code]).toEqual([403, 'EVENT_WEBSITE_NOT_ON_PLAN']);
  }, 60_000);

  it('anything but true or false: 422 EVENT_WEBSITE_INVALID', async () => {
    const event = await makeEvent(org);
    const before = await snapshot(event.id);
    for (const bad of [null, 'true', 1]) {
      const res = await full(org.admin, event.id, { event: { name: 'Not saved', showOnWebsite: bad } });
      expect([res.status, res.body.code], JSON.stringify(bad)).toEqual([422, 'EVENT_WEBSITE_INVALID']);
    }
    expect(await snapshot(event.id)).toBe(before);
  }, 60_000);

  it('the website feature off (publicWebsite): switching on is a 422 and saves nothing; the rest of the form still saves; a super admin may', async () => {
    const event = await makeEvent(org);
    const on = await makeEvent(org, { showOnWebsite: true });
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const before = await snapshot(event.id);
    const res = await full(org.admin, event.id, { event: { name: 'Not saved', showOnWebsite: true } });
    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Showing events on e-velope's website isn't available yet.");
    expect(await snapshot(event.id)).toBe(before);
    expect((await full(org.admin, on.id, { event: { name: 'Saved', showOnWebsite: true } })).status).toBe(200);
    expect(await stored(on.id)).toMatchObject({ name: 'Saved', showOnWebsite: true });
    expect((await full(superAdmin, event.id, { event: { showOnWebsite: true } })).status).toBe(200);
  }, 60_000);
});

describe('one transaction', () => {
  it('another part refused: the switch isn\'t saved and no token is made', async () => {
    const event = await makeEvent(org);
    const before = await snapshot(event.id);
    const res = await full(org.admin, event.id, {
      event: { showOnWebsite: true },
      program: { items: [{ title: ' ', startTime: '2027-05-01T10:00:00', dayIndex: 0 }] },
    });
    expect(res.status).toBe(422);
    expect(await snapshot(event.id)).toBe(before);
  }, 60_000);

  it('a later write failing rolls the switch and its token back', async () => {
    const event = await makeEvent(org);
    const before = await snapshot(event.id);
    const create = vi.spyOn(programItemRepository, 'create').mockRejectedValueOnce(new Error('write failed'));
    const res = await full(org.admin, event.id, {
      event: { name: 'Not saved', showOnWebsite: true },
      program: { items: [{ title: 'Vows', startTime: '2027-05-01T10:00:00', dayIndex: 0 }] },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(await snapshot(event.id)).toBe(before);
  }, 60_000);

  it('made private between the check and the write: refused, and the rest is rolled back', async () => {
    const event = await makeEvent(org);
    const real = eventRepository.withEventWriteLock;
    vi.spyOn(eventRepository, 'withEventWriteLock').mockImplementationOnce(async (id, fn) => {
      await prisma.event.update({ where: { id }, data: { visibility: 'PRIVATE' } });
      return real(id, fn);
    });
    const res = await full(org.admin, event.id, { event: { name: 'Not saved', showOnWebsite: true } });
    expect([res.status, res.body.code]).toEqual([422, 'EVENT_WEBSITE_PUBLIC_ONLY']);
    expect(await stored(event.id)).toMatchObject({ name: event.name, visibility: 'PRIVATE', showOnWebsite: false, shareToken: null });
  }, 60_000);
});

describe('the share token', () => {
  it('made once: on, off and on again keep it; one already shared is kept; off makes none', async () => {
    const event = await makeEvent(org);
    await full(org.admin, event.id, { event: { showOnWebsite: false } });
    expect((await stored(event.id)).shareToken).toBeNull();
    await full(org.admin, event.id, { event: { showOnWebsite: true } });
    const made = (await stored(event.id)).shareToken;
    expect(made).toMatch(HEX_TOKEN);
    for (const showOnWebsite of [true, false, true]) {
      expect((await full(org.admin, event.id, { event: { showOnWebsite } })).status).toBe(200);
      expect((await stored(event.id)).shareToken).toBe(made);
    }

    const shared = randomBytes(32).toString('hex');
    const withToken = await makeEvent(org, { shareToken: shared });
    await full(org.admin, withToken.id, { event: { showOnWebsite: true } });
    expect(await stored(withToken.id)).toMatchObject({ showOnWebsite: true, shareToken: shared });
  }, 60_000);

  it('a re-send while on with none makes one, as PUT /website does', async () => {
    const event = await makeEvent(org, { showOnWebsite: true });
    expect((await full(org.admin, event.id, { event: { showOnWebsite: true } })).status).toBe(200);
    expect((await stored(event.id)).shareToken).toMatch(HEX_TOKEN);
  }, 60_000);
});

describe('who may', () => {
  it('an event admin on their assigned event only; another organisation 404; a vendor admin 403', async () => {
    const member = await createActor('EVENT_ADMIN', org.tenantId);
    const assigned = await makeEvent(org);
    const other = await makeEvent(org);
    await assign(org.tenantId, member.id, assigned.id, org.admin.id);

    expect((await full(member, assigned.id, { event: { showOnWebsite: true } })).status).toBe(200);
    expect(await stored(assigned.id)).toMatchObject({ showOnWebsite: true, updatedBy: member.id });

    const before = await snapshot(other.id);
    expect((await full(member, other.id, { event: { showOnWebsite: true } })).status).toBe(404);
    expect((await full(free.admin, other.id, { event: { showOnWebsite: true } })).status).toBe(404);
    expect((await full(await createActor('EVENT_VENDOR', org.tenantId), other.id, { event: { showOnWebsite: true } })).status).toBe(403);
    expect(await snapshot(other.id)).toBe(before);
  }, 60_000);

  it('PUT /api/events/:id still doesn\'t take it', async () => {
    const event = await makeEvent(org);
    const res = await request(app).put(`/api/events/${event.id}`).set(headersFor(org.admin)).send({ name: 'Renamed', showOnWebsite: true });
    expect(res.status).toBe(200);
    expect(await stored(event.id)).toMatchObject({ name: 'Renamed', showOnWebsite: false });
  }, 60_000);
});
