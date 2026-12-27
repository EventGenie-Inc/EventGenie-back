import { randomBytes, randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { type Prisma } from '@prisma/client';
import { createActor, installFirebaseMock, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { ALLOWED, inDays, kmNorth, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 2: GET /public/v1/events, upcoming events on
//  e-velope's website
//
//  Listed only while every rule holds, checked on every read: public, its
//  own website switch on, published and not ended, cancelled or archived,
//  a share token (its page), its organisation active and its OWN plan with
//  publicEventsOnWebsite. Ordered by rings then soonest with coordinates
//  and no q; soonest otherwise. Public-safe items: no address, coordinates,
//  online link or other ids. This file's events carry its own word in
//  their names, and results are read for this file's events only (`mine`).
// ─────────────────────────────────────────

const run = `Pubev${randomUUID().slice(0, 6)}`;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
const eventIds: string[] = [];
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;
let celebrate: { tenantId: string; admin: Actor };
let free: { tenantId: string; admin: Actor };

const HERE = { latitude: -33.92, longitude: 18.42 };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { publicEventsEnabled: false, publicEventsOnWebsite: false });
  await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  await writeTierConfig('ELEVATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  celebrate = await createOrganisation(tenantIds, 'CELEBRATE');
  free = await createOrganisation(tenantIds, 'FREE');
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('FRONTEND_BASE_URL', 'https://www.e-velope.co.za');
  vi.stubEnv('SHARE_BASE_URL', '');
  // No server cache here (public-cache.test.ts covers it): every read is fresh.
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
});
afterEach(() => vi.unstubAllEnvs());

interface DaySpec {
  inDays?: number;
  label?: string;
  startTime?: Date | null;
  endTime?: Date | null;
  location?: string | null;
  address?: string | null;
  at?: { latitude: number; longitude: number } | null;
  online?: boolean;
  openForRegistration?: boolean;
  isArchived?: boolean;
}

// A listed event (every rule holding) unless told otherwise.
const listed = async (data: Partial<Prisma.EventUncheckedCreateInput> = {}, days: DaySpec[] = [{}], tenantId = celebrate.tenantId) => {
  const userId = celebrate.admin.id;
  const event = await prisma.event.create({
    data: {
      tenantId,
      createdByUserId: userId,
      name: `${run} ${randomUUID().slice(0, 6)}`,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      showOnWebsite: true,
      shareToken: randomBytes(32).toString('hex'),
      createdBy: userId,
      updatedBy: userId,
      ...data,
    },
  });
  eventIds.push(event.id);
  let n = 0;
  for (const d of days) {
    n += 1;
    const at = d.at === undefined ? HERE : d.at;
    await prisma.eventDay.create({
      data: {
        eventId: event.id,
        label: d.label ?? `Day ${n}`,
        date: inDays(d.inDays ?? 7),
        startTime: d.startTime ?? null,
        endTime: d.endTime ?? null,
        locationType: d.online ? 'ONLINE' : 'VENUE',
        location: d.online ? null : d.location === undefined ? 'The Hall' : d.location,
        address: d.online ? null : d.address === undefined ? '12 Secret Lane, Claremont, Cape Town, 7708, South Africa' : d.address,
        latitude: d.online || !at ? null : at.latitude,
        longitude: d.online || !at ? null : at.longitude,
        onlineUrl: d.online ? `https://meet.example.com/${randomUUID()}` : null,
        openForRegistration: d.openForRegistration ?? true,
        isArchived: d.isArchived ?? false,
        createdBy: userId,
        updatedBy: userId,
      },
    });
  }
  return event;
};

type Item = {
  id: string;
  name: string;
  url: string;
  cardImageUrl: string | null;
  format: string;
  admission: string;
  days: Record<string, unknown>[];
  distanceKm?: number;
  ringKm?: number | null;
};

const search = async (query: Record<string, string | number> = {}) => {
  const res = await publicGet('/public/v1/events', key, { pageSize: 100, ...query });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { data: Item[]; page: { page: number; pageSize: number; total: number } };
};

// This file's events among the results, in the results' order.
const mine = (data: Item[], ids: string[]): Item[] => data.filter((i) => ids.includes(i.id));
const idsOf = (data: Item[], ids: string[]): string[] => mine(data, ids).map((i) => i.id);
const listedIds = async (ids: string[], query: Record<string, string | number> = {}) => idsOf((await search(query)).data, ids);

describe('the listing rule: every one of them, checked on every read', () => {
  it('an event for which every rule holds is listed; each rule broken alone leaves it out', async () => {
    const yes = await listed();
    const suspendedOrg = await createOrganisation(tenantIds, 'CELEBRATE');
    await prisma.tenant.update({ where: { id: suspendedOrg.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });
    const archivedOrg = await createOrganisation(tenantIds, 'CELEBRATE');
    await prisma.tenant.update({ where: { id: archivedOrg.tenantId }, data: { isArchived: true } });
    const internalOrg = await createOrganisation(tenantIds, 'CELEBRATE');
    await prisma.tenant.update({ where: { id: internalOrg.tenantId }, data: { isInternal: true } });

    const out = {
      private: await listed({ visibility: 'PRIVATE' }),
      switchOff: await listed({ showOnWebsite: false }),
      planOff: await listed({}, [{}], free.tenantId),
      draft: await listed({ status: 'DRAFT' }),
      finished: await listed({}, [{ inDays: -3 }]),
      cancelled: await listed({ status: 'CANCELLED', cancelledAt: new Date() }),
      archived: await listed({ isArchived: true, archivedAt: new Date() }),
      orgSuspended: await listed({}, [{}], suspendedOrg.tenantId),
      orgArchived: await listed({}, [{}], archivedOrg.tenantId),
      orgInternal: await listed({}, [{}], internalOrg.tenantId),
      noToken: await listed({ shareToken: null }),
      noDays: await listed({}, []),
      onlyArchivedDays: await listed({}, [{ isArchived: true }]),
    };
    const all = [yes.id, ...Object.values(out).map((e) => e.id)];
    expect(await listedIds(all)).toEqual([yes.id]);
  }, 120_000);

  it('the plan is read live, and it is the organisation\'s own: a custom tier gives it to a Free organisation, and takes it away', async () => {
    const org = await createOrganisation(tenantIds, 'FREE');
    const event = await listed({}, [{}], org.tenantId);
    expect(await listedIds([event.id])).toEqual([]);

    const tier = await createCustomTier({ publicEventsEnabled: true, publicEventsOnWebsite: true } as never);
    customTierIds.push(tier.id);
    await onCustomTier(org.tenantId, tier.id);
    expect(await listedIds([event.id])).toEqual([event.id]);

    // The Celebrate tier loses it: its events leave the website at once.
    const celebrateEvent = await listed();
    expect(await listedIds([celebrateEvent.id])).toEqual([celebrateEvent.id]);
    await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: false });
    try {
      expect(await listedIds([celebrateEvent.id])).toEqual([]);
    } finally {
      await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
    }
  }, 120_000);

  it('a switch turned off, an event made private or cancelled, or its organisation suspended after it was listed: gone on the next read', async () => {
    const events = [await listed(), await listed(), await listed()];
    const ids = events.map((e) => e.id);
    expect((await listedIds(ids)).sort()).toEqual([...ids].sort());
    await prisma.event.update({ where: { id: events[0]!.id }, data: { showOnWebsite: false } });
    await prisma.event.update({ where: { id: events[1]!.id }, data: { visibility: 'PRIVATE' } });
    await prisma.event.update({ where: { id: events[2]!.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    expect(await listedIds(ids)).toEqual([]);

    const org = await createOrganisation(tenantIds, 'CELEBRATE');
    const event = await listed({}, [{}], org.tenantId);
    expect(await listedIds([event.id])).toEqual([event.id]);
    await prisma.tenant.update({ where: { id: org.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });
    expect(await listedIds([event.id])).toEqual([]);
  }, 120_000);

  it('a multi-day event stays listed until its last day ends: a day ending later today counts, one that ended earlier doesn\'t', async () => {
    const started = await listed({}, [{ inDays: -2 }, { inDays: 2 }]);
    const laterToday = await listed({}, [{ inDays: 0, endTime: new Date(Date.now() + 60 * 60 * 1000) }]);
    const endedToday = await listed({}, [{ inDays: 0, endTime: new Date(Date.now() - 60 * 1000) }]);
    const today = await listed({}, [{ inDays: 0 }]);
    expect((await listedIds([started.id, laterToday.id, endedToday.id, today.id])).sort()).toEqual([started.id, laterToday.id, today.id].sort());
    const item = mine((await search()).data, [started.id])[0]!;
    expect(item.days.map((d) => d['ended'])).toEqual([true, false]);
  }, 60_000);

  it('behind publicEvents as well as publicWebsite', async () => {
    const event = await listed();
    vi.stubEnv('FEATURES_DISABLED', 'publicEvents');
    const res = await publicGet('/public/v1/events', key);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
    vi.stubEnv('FEATURES_DISABLED', '');
    expect(await listedIds([event.id])).toEqual([event.id]);
  }, 60_000);
});

describe('the order', () => {
  // Distances from HERE, and dates: within a ring, soonest first.
  const fixtures = async () => {
    const a = await listed({}, [{ inDays: 30, at: kmNorth(HERE, 5) }]); // ring 10, later
    const b = await listed({}, [{ inDays: 10, at: kmNorth(HERE, 8) }]); // ring 10, sooner
    const c = await listed({}, [{ inDays: 5, at: kmNorth(HERE, 20) }]); // ring 30
    const d = await listed({}, [{ inDays: 2, at: kmNorth(HERE, 150) }]); // beyond 100
    const e = await listed({}, [{ inDays: 1, online: true }]); // online only
    const f = await listed({}, [{ inDays: 3, at: null }]); // in person, no coordinates
    return { a, b, c, d, e, f, ids: [a, b, c, d, e, f].map((x) => x.id) };
  };

  it('with coordinates and no q: rings outwards, soonest within a ring; events with no distance last, soonest first', async () => {
    const { a, b, c, d, e, f, ids } = await fixtures();
    const data = mine((await search(HERE)).data, ids);
    expect(data.map((i) => i.id)).toEqual([b.id, a.id, c.id, d.id, e.id, f.id]);
    expect(data.map((i) => [i.distanceKm, i.ringKm])).toEqual([[8, 10], [5, 10], [20, 30], [150, null], [undefined, undefined], [undefined, undefined]]);
    expect(data[4]).not.toHaveProperty('distanceKm');
    expect(data[5]).not.toHaveProperty('ringKm');
  }, 120_000);

  it('q replaces the distance order with soonest first; the distance is still shown', async () => {
    const { a, b, c, d, e, f, ids } = await fixtures();
    const data = mine((await search({ ...HERE, q: run })).data, ids);
    expect(data.map((i) => i.id)).toEqual([e.id, d.id, f.id, c.id, b.id, a.id]);
    expect(data.map((i) => i.distanceKm)).toEqual([undefined, 150, undefined, 20, 8, 5]);
  }, 120_000);

  it('no location (or a region): soonest first, no distance', async () => {
    const { a, b, c, d, e, f, ids } = await fixtures();
    const data = mine((await search()).data, ids);
    expect(data.map((i) => i.id)).toEqual([e.id, d.id, f.id, c.id, b.id, a.id]);
    expect(data.every((i) => !('distanceKm' in i) && !('ringKm' in i))).toBe(true);
    const regional = mine((await search({ region: 'Claremont' })).data, ids);
    expect(regional.map((i) => i.id)).toEqual([d.id, f.id, c.id, b.id, a.id]);
  }, 120_000);

  it('the distance is to the nearest day not yet ended; soonest is the next day not yet ended, by its start time', async () => {
    // A day 1 km away that has ended, the next one 60 km away.
    const far = await listed({}, [{ inDays: -1, at: kmNorth(HERE, 1) }, { inDays: 4, at: kmNorth(HERE, 60) }]);
    const near = await listed({}, [{ inDays: 9, at: kmNorth(HERE, 70) }, { inDays: 4, at: kmNorth(HERE, 2) }]);
    const data = mine((await search(HERE)).data, [far.id, near.id]);
    expect(data.map((i) => [i.id, i.distanceKm, i.ringKm])).toEqual([[near.id, 2, 10], [far.id, 60, 100]]);

    // The same date: the earlier start first (names the other way round,
    // so the name can't be what orders them).
    const late = await listed({ name: `${run} AAA late` }, [{ inDays: 6, startTime: new Date(inDays(6).getTime() + 18 * 3600_000) }]);
    const early = await listed({ name: `${run} ZZZ early` }, [{ inDays: 6, startTime: new Date(inDays(6).getTime() + 9 * 3600_000) }]);
    expect(await listedIds([late.id, early.id])).toEqual([early.id, late.id]);

    // Started two days ago, next day in 40 days: after an event in 20 days.
    const started = await listed({ name: `${run} AAA started` }, [{ inDays: -2 }, { inDays: 40 }]);
    const inTwenty = await listed({ name: `${run} ZZZ twenty` }, [{ inDays: 20 }]);
    expect(await listedIds([started.id, inTwenty.id])).toEqual([inTwenty.id, started.id]);
  }, 120_000);
});

describe('the search', () => {
  it('q matches the name, the description, a venue name or an area; case and accents aside; every word must match', async () => {
    const word = `Zw${randomUUID().slice(0, 5)}`;
    const byName = await listed({ name: `${run} Crème ${word}` });
    const byDescription = await listed({ description: `A night of jazz ${word}` });
    const byVenue = await listed({}, [{ location: `Café ${word} Hall` }]);
    const byArea = await listed({}, [{ address: `1 Long Rd, ${word}ville, Cape Town` }]);
    const none = await listed();
    const ids = [byName.id, byDescription.id, byVenue.id, byArea.id, none.id];

    expect((await listedIds(ids, { q: word.toUpperCase() })).sort()).toEqual([byName.id, byDescription.id, byVenue.id, byArea.id].sort());
    expect(await listedIds(ids, { q: `creme ${word}` })).toEqual([byName.id]);
    expect(await listedIds(ids, { q: `CAFE ${word.toLowerCase()}` })).toEqual([byVenue.id]);
    // Every word must match.
    expect(await listedIds(ids, { q: `${word} nowhere${randomUUID().slice(0, 4)}` })).toEqual([]);
    // LIKE's wildcards are literal.
    expect(await listedIds(ids, { q: '%' })).toEqual([]);
  }, 120_000);

  it('the street (the address\'s first part) is never searched; region matches the area only', async () => {
    const word = `Zs${randomUUID().slice(0, 5)}`;
    const other = `Zn${randomUUID().slice(0, 5)}`;
    const event = await listed({ name: `${run} ${other}` }, [{ address: `7 ${word} Street, Rondebosch, Cape Town` }]);
    expect(await listedIds([event.id], { q: word })).toEqual([]);
    expect(await listedIds([event.id], { q: 'rondebosch' })).toEqual([event.id]);
    expect(await listedIds([event.id], { region: 'RONDEBOSCH cape' })).toEqual([event.id]);
    expect(await listedIds([event.id], { region: other })).toEqual([]);
    expect(await listedIds([event.id], { q: other })).toEqual([event.id]);
  }, 60_000);

  it('bad parameters are a 400: region with coordinates, half a location, a category or radius, bad paging', async () => {
    for (const query of [
      { region: 'Cape Town', ...HERE },
      { latitude: -33.9 },
      { category: 'CATERING' },
      { radius: 10 },
      { pageSize: 101 },
      { page: 0 },
      { latitude: 'north', longitude: 18 },
    ]) {
      const res = await publicGet('/public/v1/events', key, query as Record<string, string | number>);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.headers['cache-control'] ?? '').not.toMatch(/public/);
    }
  }, 60_000);
});

describe('paging', () => {
  it('always paged: 25 by default, at most 100; data plus page', async () => {
    const res = await publicGet('/public/v1/events', key);
    expect(res.status).toBe(200);
    expect(res.body.page).toMatchObject({ page: 1, pageSize: 25 });
    expect(res.body.data.length).toBeLessThanOrEqual(25);

    const word = `Zp${randomUUID().slice(0, 5)}`;
    const events = [];
    for (let i = 0; i < 3; i++) events.push(await listed({ name: `${run} ${word} ${i}` }, [{ inDays: 20 + i }]));
    const first = await search({ q: word, pageSize: 2 });
    expect(first.page).toEqual({ page: 1, pageSize: 2, total: 3 });
    expect(first.data.map((i) => i.id)).toEqual([events[0]!.id, events[1]!.id]);
    const second = await search({ q: word, pageSize: 2, page: 2 });
    expect(second.data.map((i) => i.id)).toEqual([events[2]!.id]);
    expect((await search({ q: word, pageSize: 2, page: 3 })).data).toEqual([]);
  }, 60_000);
});

describe('each item: public-safe, built by hand', () => {
  it('the name, card picture, page URL, days with labels, venue and area, format and admission; never the address, coordinates, online link or other ids', async () => {
    const event = await listed(
      { coverImageUrl: 'https://res.cloudinary.com/demo/image/upload/cover.jpg', description: 'Secret description words' },
      [
        { label: 'Opening night', inDays: 5, startTime: new Date(inDays(5).getTime() + 18 * 3600_000), at: kmNorth(HERE, 3) },
        { label: 'Online day', inDays: 6, online: true },
      ]
    );
    const item = mine((await search(HERE)).data, [event.id])[0]!;
    const stored = await prisma.event.findUniqueOrThrow({ where: { id: event.id }, include: { eventDays: true } });

    expect(Object.keys(item).sort()).toEqual(['admission', 'cardImageUrl', 'days', 'distanceKm', 'format', 'id', 'name', 'ringKm', 'url', 'websitePath'].sort());
    expect(item).toMatchObject({
      id: event.id,
      name: event.name,
      cardImageUrl: 'https://res.cloudinary.com/demo/image/upload/cover.jpg',
      url: `https://www.e-velope.co.za/register?token=${stored.shareToken}`,
      websitePath: expect.stringMatching(new RegExp(`-${stored.websiteId}$`)),
      format: 'MIXED',
      admission: 'REGISTRATION',
      distanceKm: 3,
      ringKm: 10,
    });
    expect(item.days).toEqual([
      {
        label: 'Opening night',
        date: inDays(5).toISOString(),
        startTime: new Date(inDays(5).getTime() + 18 * 3600_000).toISOString(),
        endTime: null,
        locationType: 'VENUE',
        venueName: 'The Hall',
        area: 'Claremont, Cape Town',
        ended: false,
      },
      { label: 'Online day', date: inDays(6).toISOString(), startTime: null, endTime: null, locationType: 'ONLINE', venueName: null, area: null, ended: false },
    ]);

    const body = JSON.stringify(item);
    for (const secret of [
      'Secret Lane',
      '7708',
      stored.eventDays.find((d) => d.onlineUrl)!.onlineUrl!,
      String(Number(stored.eventDays.find((d) => d.latitude)!.latitude)),
      String(Number(stored.eventDays.find((d) => d.longitude)!.longitude)),
      celebrate.tenantId,
      ...stored.eventDays.map((d) => d.id),
      'Secret description',
    ]) {
      expect(body, secret).not.toContain(secret);
    }
    for (const field of ['address', 'latitude', 'longitude', 'onlineUrl', 'tenantId', 'shareToken', 'description', 'status', 'visibility']) {
      expect(body).not.toContain(`"${field}"`);
    }
  }, 60_000);

  it('format and admission: in person, online; tickets, registration, free', async () => {
    const paid = await listed({ ticketing: 'PAID' }, [{ online: true }]);
    const closed = await listed({}, [{ openForRegistration: false }]);
    const open = await listed({}, [{ openForRegistration: false, inDays: -2 }, { openForRegistration: true }]);
    const items = mine((await search()).data, [paid.id, closed.id, open.id]);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(paid.id)).toMatchObject({ format: 'ONLINE', admission: 'TICKETS' });
    expect(byId.get(closed.id)).toMatchObject({ format: 'IN_PERSON', admission: 'FREE' });
    expect(byId.get(open.id)).toMatchObject({ format: 'IN_PERSON', admission: 'REGISTRATION' });
  }, 60_000);

  it('the page URL follows SHARE_BASE_URL when set, as the organiser\'s share link does; no picture is null', async () => {
    vi.stubEnv('SHARE_BASE_URL', 'https://go.e-velope.co.za');
    const event = await listed();
    const item = mine((await search()).data, [event.id])[0]!;
    const { shareToken } = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(item.url).toBe(`https://go.e-velope.co.za/e/${shareToken}`);
    expect(item.cardImageUrl).toBeNull();
  }, 60_000);
});
