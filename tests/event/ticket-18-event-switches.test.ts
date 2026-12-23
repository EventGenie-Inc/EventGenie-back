import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { eventRepository } from '../../src/modules/event/event.repository.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 1: the control centre's two switches
//
//  PUT /api/events/:id/visibility is an event edit with only the
//  visibility: every outcome (status, code, words, what's stored) is the
//  same as Edit event's, PUT /api/events/:id and the full update. PUT
//  /api/events/:id/website switches "Show on e-velope's website": public
//  events only, on the organisation's plan (publicEventsOnWebsite); making
//  an event private, by any path, switches it off.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
let celebrate: { tenantId: string; admin: Actor };
let free: { tenantId: string; admin: Actor };
let noWebsite: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { publicEventsEnabled: false, publicEventsOnWebsite: false });
  await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  await writeTierConfig('ELEVATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
  free = await createOrganisation(tenantIds, 'FREE');
  // Public events, but not on the website.
  const tier = await createCustomTier({ publicEventsEnabled: true, publicEventsOnWebsite: false } as never);
  customTierIds.push(tier.id);
  noWebsite = await createOrganisation(tenantIds, 'ELEVATE');
  await onCustomTier(noWebsite.tenantId, tier.id);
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

// A published event with a host name and a day (what every edit needs).
const makeEvent = async (tenantId: string, userId: string, data: Partial<Prisma.EventUncheckedCreateInput> = {}) => {
  const event = await prisma.event.create({
    data: {
      tenantId,
      createdByUserId: userId,
      name: `Switch ${randomUUID().slice(0, 8)}`,
      hostName: 'The Hosts',
      status: 'PUBLISHED',
      createdBy: userId,
      updatedBy: userId,
      ...data,
    },
  });
  await prisma.eventDay.create({
    data: { eventId: event.id, label: 'Day 1', date: new Date('2027-05-01'), location: 'Hall', address: '1 Road, Cape Town', createdBy: userId, updatedBy: userId },
  });
  return event;
};

const stored = (id: string) => prisma.event.findUniqueOrThrow({ where: { id } });

type Path = 'edit' | 'full' | 'switch';
const change = (path: Path, actor: Actor, id: string, visibility: unknown) => {
  const h = headersFor(actor);
  if (path === 'edit') return request(app).put(`/api/events/${id}`).set(h).send({ visibility });
  if (path === 'full') return request(app).put(`/api/events/${id}/full`).set(h).send({ event: { visibility } });
  return request(app).put(`/api/events/${id}/visibility`).set(h).send({ visibility });
};

const outcome = async (res: request.Response, id: string) => ({
  status: res.status,
  code: res.body.code,
  message: res.status >= 400 ? res.body.message : undefined,
  visibility: res.status < 400 ? res.body.data.visibility : undefined,
  storedVisibility: (await prisma.event.findUnique({ where: { id } }))?.visibility,
});

// The same change on three identical events, one per path: every outcome
// is the same.
const sameOnEveryPath = async (
  actor: Actor,
  make: () => Promise<{ id: string }>,
  visibility: unknown,
  paths: Path[] = ['edit', 'full', 'switch']
) => {
  const results: Record<string, unknown> = {};
  for (const path of paths) {
    const event = await make();
    results[path] = await outcome(await change(path, actor, event.id, visibility), event.id);
  }
  for (const path of paths) expect(results[path], `${path} vs switch: ${JSON.stringify(results)}`).toEqual(results['switch']);
  return results['switch'] as Awaited<ReturnType<typeof outcome>>;
};

describe('PUT /api/events/:id/visibility: Edit event\'s rules exactly', () => {
  it('private to public on a plan with public events: saved', async () => {
    const result = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id), 'PUBLIC');
    expect(result).toMatchObject({ status: 200, visibility: 'PUBLIC', storedVisibility: 'PUBLIC' });
  }, 60_000);

  it('private to public on a plan without public events: the plan\'s 403, the same words', async () => {
    const result = await sameOnEveryPath(free.admin, () => makeEvent(free.tenantId, free.admin.id), 'PUBLIC');
    expect(result).toMatchObject({ status: 403, storedVisibility: 'PRIVATE' });
    expect(result.message).toBeTruthy();
  }, 60_000);

  it('only a change is checked: an already-public event on a plan that lapsed re-saves as public', async () => {
    const result = await sameOnEveryPath(free.admin, () => makeEvent(free.tenantId, free.admin.id, { visibility: 'PUBLIC' }), 'PUBLIC');
    expect(result).toMatchObject({ status: 200, storedVisibility: 'PUBLIC' });
  }, 60_000);

  it('public events switched off (publicEvents): the 422, before any plan check', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicEvents');
    const result = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id), 'PUBLIC');
    expect(result).toMatchObject({ status: 422, storedVisibility: 'PRIVATE' });
    // Making one private still works while it's off.
    const priv = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' }), 'PRIVATE');
    expect(priv).toMatchObject({ status: 200, storedVisibility: 'PRIVATE' });
  }, 60_000);

  it('a paid event stays public: TICKET_SALES_PUBLIC_ONLY', async () => {
    const result = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC', ticketing: 'PAID' }), 'PRIVATE');
    expect(result).toMatchObject({ status: 422, code: 'TICKET_SALES_PUBLIC_ONLY', storedVisibility: 'PUBLIC' });
  }, 60_000);

  it('an event with no host name: every edit asks for one, this one too', async () => {
    const result = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id, { hostName: null }), 'PUBLIC');
    expect(result).toMatchObject({ status: 422, storedVisibility: 'PRIVATE' });
  }, 60_000);

  it('scope: another organisation\'s or an archived event is a 404; a vendor is refused', async () => {
    const other = await sameOnEveryPath(free.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id), 'PUBLIC');
    expect(other).toMatchObject({ status: 404, storedVisibility: 'PRIVATE' });
    const archived = await sameOnEveryPath(celebrate.admin, () => makeEvent(celebrate.tenantId, celebrate.admin.id, { isArchived: true, archivedAt: new Date() }), 'PUBLIC');
    expect(archived).toMatchObject({ status: 404, storedVisibility: 'PRIVATE' });
    const vendor = await createActor('EVENT_VENDOR', celebrate.tenantId);
    const refused = await sameOnEveryPath(vendor, () => makeEvent(celebrate.tenantId, celebrate.admin.id), 'PUBLIC');
    expect(refused).toMatchObject({ status: 403, storedVisibility: 'PRIVATE' });
  }, 60_000);

  it('the same answer as PUT /api/events/:id', async () => {
    const a = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    const b = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    const viaEdit = await change('edit', celebrate.admin, a.id, 'PUBLIC');
    const viaSwitch = await change('switch', celebrate.admin, b.id, 'PUBLIC');
    expect(Object.keys(viaSwitch.body.data).sort()).toEqual(Object.keys(viaEdit.body.data).sort());
    expect(viaSwitch.body.data).toMatchObject({ id: b.id, visibility: 'PUBLIC', showOnWebsite: false });
  }, 60_000);

  it('anything but PUBLIC or PRIVATE is a 422, nothing saved', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    for (const bad of [undefined, null, 'public', 'OPEN', true]) {
      const res = await change('switch', celebrate.admin, event.id, bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
      expect(res.body.code).toBe('EVENT_VISIBILITY_INVALID');
    }
    expect((await stored(event.id)).visibility).toBe('PRIVATE');
  }, 60_000);

  it('records who changed it; a super admin\'s change is audited the way their event edits are', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    const res = await change('switch', superAdmin, event.id, 'PUBLIC');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await stored(event.id)).updatedBy).toBe(superAdmin.id);

    // Recorded after the response (admin-audit.middleware.ts).
    const findEntry = () =>
      prisma.adminAuditEntry.findFirst({
        where: { actorUserId: superAdmin.id, action: 'API_WRITE', details: { path: ['path'], equals: `/api/events/${event.id}/visibility` } },
      });
    let entry = await findEntry();
    for (let i = 0; !entry && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      entry = await findEntry();
    }
    expect(entry?.tenantId).toBe(celebrate.tenantId);
    expect(entry?.details).toMatchObject({ method: 'PUT', status: 200, fields: ['visibility'] });

    const byOrganiser = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    await change('switch', celebrate.admin, byOrganiser.id, 'PUBLIC');
    expect((await stored(byOrganiser.id)).updatedBy).toBe(celebrate.admin.id);
  }, 60_000);
});

const website = (actor: Actor, id: string, showOnWebsite: unknown) =>
  request(app).put(`/api/events/${id}/website`).set(headersFor(actor)).send({ showOnWebsite });

describe('PUT /api/events/:id/website: "Show on e-velope\'s website"', () => {
  it('a public event on a plan that allows it: on, then off', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' });
    const on = await website(celebrate.admin, event.id, true);
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data).toMatchObject({ id: event.id, showOnWebsite: true });
    expect((await stored(event.id)).showOnWebsite).toBe(true);
    const detail = await request(app).get(`/api/events/${event.id}`).set(headersFor(celebrate.admin));
    expect(detail.body.data.showOnWebsite).toBe(true);

    const off = await website(celebrate.admin, event.id, false);
    expect(off.status).toBe(200);
    expect((await stored(event.id)).showOnWebsite).toBe(false);
  }, 60_000);

  it('a private event is refused (422 EVENT_WEBSITE_PUBLIC_ONLY), whatever the plan', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    const res = await website(celebrate.admin, event.id, true);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('EVENT_WEBSITE_PUBLIC_ONLY');
    expect((await stored(event.id)).showOnWebsite).toBe(false);
  }, 60_000);

  it('a plan without it is refused (403 EVENT_WEBSITE_NOT_ON_PLAN), naming a custom plan; Free too', async () => {
    const custom = await makeEvent(noWebsite.tenantId, noWebsite.admin.id, { visibility: 'PUBLIC' });
    const res = await website(noWebsite.admin, custom.id, true);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EVENT_WEBSITE_NOT_ON_PLAN');
    const tierName = (await prisma.customTier.findUniqueOrThrow({ where: { id: customTierIds[0]! } })).name;
    expect(res.body.message).toContain(tierName);
    expect((await stored(custom.id)).showOnWebsite).toBe(false);

    // An older public event on Free.
    const onFree = await makeEvent(free.tenantId, free.admin.id, { visibility: 'PUBLIC' });
    const freeRes = await website(free.admin, onFree.id, true);
    expect(freeRes.status).toBe(403);
    expect(freeRes.body.code).toBe('EVENT_WEBSITE_NOT_ON_PLAN');
  }, 60_000);

  it('the organisation\'s plan only: a Large Event Pass doesn\'t give it', async () => {
    const event = await makeEvent(free.tenantId, free.admin.id, { visibility: 'PUBLIC' });
    await prisma.eventPass.create({ data: { eventId: event.id, tenantId: free.tenantId, passTier: 'LARGE' } });
    const res = await website(free.admin, event.id, true);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EVENT_WEBSITE_NOT_ON_PLAN');
  }, 60_000);

  it('the plan is read live: switched on for the tier, allowed at once', async () => {
    const event = await makeEvent(free.tenantId, free.admin.id, { visibility: 'PUBLIC' });
    await writeTierConfig('FREE', { publicEventsEnabled: false, publicEventsOnWebsite: true });
    try {
      expect((await website(free.admin, event.id, true)).status).toBe(200);
    } finally {
      await writeTierConfig('FREE', { publicEventsEnabled: false, publicEventsOnWebsite: false });
    }
  }, 60_000);

  it('only a change is checked: re-sending on after the plan lapsed saves; off is always allowed', async () => {
    const event = await makeEvent(noWebsite.tenantId, noWebsite.admin.id, { visibility: 'PUBLIC', showOnWebsite: true });
    expect((await website(noWebsite.admin, event.id, true)).status).toBe(200);
    expect((await stored(event.id)).showOnWebsite).toBe(true);
    expect((await website(noWebsite.admin, event.id, false)).status).toBe(200);
    expect((await stored(event.id)).showOnWebsite).toBe(false);
    // Off on a private event (nothing to do) is fine too.
    const priv = await makeEvent(free.tenantId, free.admin.id);
    expect((await website(free.admin, priv.id, false)).status).toBe(200);
  }, 60_000);

  it('public events switched off: switching it on is the 422 of a feature not on offer', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' });
    vi.stubEnv('FEATURES_DISABLED', 'publicEvents');
    const res = await website(celebrate.admin, event.id, true);
    expect(res.status).toBe(422);
    expect((await stored(event.id)).showOnWebsite).toBe(false);
  }, 60_000);

  it('anything but true or false is a 422; scope as every event write; behind publicWebsite', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' });
    for (const bad of [undefined, null, 'true', 1]) {
      const res = await website(celebrate.admin, event.id, bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
      expect(res.body.code).toBe('EVENT_WEBSITE_INVALID');
    }
    expect((await website(free.admin, event.id, true)).status).toBe(404);
    const archived = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC', isArchived: true, archivedAt: new Date() });
    expect((await website(celebrate.admin, archived.id, true)).status).toBe(404);
    expect((await stored(archived.id)).showOnWebsite).toBe(false);
    expect((await website(await createActor('EVENT_VENDOR', celebrate.tenantId), event.id, true)).status).toBe(403);

    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const off = await website(celebrate.admin, event.id, true);
    expect(off.status).toBe(404);
    expect(off.body).toEqual({ status: 'error', message: 'Route not found' });
    expect((await stored(event.id)).showOnWebsite).toBe(false);
  }, 60_000);

  it('a super admin\'s change is audited against the event\'s organisation', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' });
    expect((await website(superAdmin, event.id, true)).status).toBe(200);
    expect((await stored(event.id)).updatedBy).toBe(superAdmin.id);
    const findEntry = () =>
      prisma.adminAuditEntry.findFirst({
        where: { actorUserId: superAdmin.id, action: 'API_WRITE', details: { path: ['path'], equals: `/api/events/${event.id}/website` } },
      });
    let entry = await findEntry();
    for (let i = 0; !entry && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      entry = await findEntry();
    }
    expect(entry?.tenantId).toBe(celebrate.tenantId);
    expect(entry?.details).toMatchObject({ method: 'PUT', fields: ['showOnWebsite'] });
  }, 60_000);

  it('the write itself holds: a private event is never switched on, even if read as public a moment before', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id);
    expect(await eventRepository.setShowOnWebsite(event.id, celebrate.admin.id, true)).toBe(0);
    expect((await stored(event.id)).showOnWebsite).toBe(false);
    const pub = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC' });
    expect(await eventRepository.setShowOnWebsite(pub.id, celebrate.admin.id, true)).toBe(1);
  }, 60_000);
});

describe('going private switches it off, by every path', () => {
  for (const path of ['edit', 'full', 'switch'] as const) {
    it(`via ${path === 'edit' ? 'PUT /api/events/:id' : path === 'full' ? 'the full update' : 'the control centre\'s switch'}`, async () => {
      const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC', showOnWebsite: true });
      const res = await change(path, celebrate.admin, event.id, 'PRIVATE');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const after = await stored(event.id);
      expect(after.visibility).toBe('PRIVATE');
      expect(after.showOnWebsite).toBe(false);
      // Public again: it stays off until switched on.
      expect((await change(path, celebrate.admin, event.id, 'PUBLIC')).status).toBe(200);
      expect((await stored(event.id)).showOnWebsite).toBe(false);
    }, 60_000);
  }

  it('an edit that leaves it public, or doesn\'t touch the visibility, keeps it on', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC', showOnWebsite: true });
    expect((await change('edit', celebrate.admin, event.id, 'PUBLIC')).status).toBe(200);
    expect((await request(app).put(`/api/events/${event.id}`).set(headersFor(celebrate.admin)).send({ name: 'Renamed' })).status).toBe(200);
    expect((await stored(event.id)).showOnWebsite).toBe(true);
  }, 60_000);

  it('a refused change to private leaves it on', async () => {
    const event = await makeEvent(celebrate.tenantId, celebrate.admin.id, { visibility: 'PUBLIC', ticketing: 'PAID', showOnWebsite: true });
    expect((await change('switch', celebrate.admin, event.id, 'PRIVATE')).status).toBe(422);
    expect((await stored(event.id)).showOnWebsite).toBe(true);
  }, 60_000);
});
