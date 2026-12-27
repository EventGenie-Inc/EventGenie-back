import { Prisma, type EventDayLocationType, type Tenant } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { publicEventLinkFor } from '../../shared/utils/share-url.util.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { CARD_DESIGN_INCLUDE, eventCardImage } from '../event/event-card-image.util.js';
import { endOfDayUtc } from '../event/event-status.util.js';
import { unfinishedDay } from '../event/event-state-where.util.js';
import { deriveVendorArea } from '../vendor/vendor-area.util.js';
import { haversineDistanceKm, ringOf, type DiscoveryPage } from '../vendor/vendor-discovery.js';
import { eventRef, eventWebsitePath, newWebsiteId } from './event-ref.util.js';
import { type PublicEventQuery } from './public-query.util.js';

// ─────────────────────────────────────────
//  UPCOMING EVENTS ON E-VELOPE'S WEBSITE (Ticket 18, Round 2; Levy, 23 Dec)
//
//  GET /public/v1/events. Every rule is checked on every search (nothing
//  relies on what was true when a switch was turned on). An event is listed
//  only while ALL of these hold:
//   - it is PUBLIC and its own "Show on e-velope's website" is on;
//   - it is published, not archived, and at least one of its live days has
//     not ended (event-state-where.util.ts's unfinishedDay, the event lists'
//     own rule): a draft, a cancelled event and a finished one are out, and a
//     multi-day event stays until its last day ends;
//   - it has a share token, so it has a public page to link to (made when
//     the switch is turned on; an event somehow without one is left out,
//     never an error);
//   - its organisation is not archived, suspended or e-velope's own (the
//     templates' internal organisation), and its OWN plan has
//     publicEventsOnWebsite (resolveTenantPlan: never an Event Pass or a
//     grant);
//   - the publicEvents and publicWebsite features are on (the routes too).
//
//  SEARCH: q (words, each matching the name, the description, or one of the
//  event's live days' venue name or area) and region (words, each matching
//  a live day's area), both case- and accent-insensitive (unaccent), as the
//  vendor engine matches. A day's area is its address without the street
//  (the first comma-separated part), shown as the vendors' rule derives it
//  (deriveVendorArea: "Claremont, Cape Town").
//
//  ORDER:
//   - no q, with coordinates: located events first, by the distance to the
//     nearest of their days not yet ended, in the vendors' rings (10, 30, 50,
//     100 km, then beyond; ringOf), soonest first within a ring; then the
//     events with no distance (online only, or no venue coordinates),
//     soonest first;
//   - with q: soonest first. A search replaces the distance order; the
//     distance is still shown when coordinates were sent;
//   - no coordinates (none, or a region): soonest first.
//  "Soonest" is the start of the event's next day not yet ended (its start
//  time, else its date); then the name, then the id.
//
//  EACH ITEM is built by hand (an allowlist): the event's id and name, its
//  card picture (the app's cards' rule, eventCardImage), its public page's
//  URL, its page's path on the website (websitePath, event-ref.util.ts:
//  Ticket 19), its live days (label, date, times, venue or online, venue name and
//  area, whether it has ended), whether it is in person, online or mixed,
//  and whether it is free, takes registration or sells tickets; distanceKm
//  (whole km) and ringKm with coordinates. Never the address, coordinates,
//  online link, organisation or any other id.
// ─────────────────────────────────────────

export type PublicEventFormat = 'IN_PERSON' | 'ONLINE' | 'MIXED';
export type PublicEventAdmission = 'FREE' | 'REGISTRATION' | 'TICKETS';

export interface PublicEventDay {
  label: string;
  date: Date;
  startTime: Date | null;
  endTime: Date | null;
  locationType: EventDayLocationType;
  venueName: string | null;
  area: string | null;
  ended: boolean;
}

export interface PublicEventListing {
  id: string;
  name: string;
  cardImageUrl: string | null;
  url: string;
  websitePath: string;
  format: PublicEventFormat;
  admission: PublicEventAdmission;
  days: PublicEventDay[];
  distanceKm?: number;
  ringKm?: number | null;
}

// One event's own page (Ticket 19): the listing's item, and what its
// registration page already shows anyone.
export interface PublicEventDetail extends PublicEventListing {
  ref: string;
  hostName: string | null;
  description: string | null;
}

// ── Text ─────────────────────────────────────
// The vendor engine's matching: up to 10 words, LIKE's wildcards literal.
const wordsOf = (text: string | undefined): string[] => (text ?? '').split(/[\s,]+/).filter(Boolean).slice(0, 10);
const likePattern = (word: string): string => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const matches = (column: Prisma.Sql, word: string): Prisma.Sql => Prisma.sql`unaccent(${column}) ILIKE unaccent(${likePattern(word)})`;

// A live day's area as searched: its address without the street.
const dayArea = Prisma.sql`regexp_replace(coalesce(d."address", ''), '^[^,]*,?', '')`;
const liveDay = Prisma.sql`d."eventId" = e."id" AND d."isArchived" = false`;

// The events on the website matching the words, or null with no words.
const textMatches = async (query: PublicEventQuery): Promise<string[] | null> => {
  const where: Prisma.Sql[] = [];
  for (const word of wordsOf(query.q)) {
    where.push(Prisma.sql`(${matches(Prisma.sql`e."name"`, word)}
      OR ${matches(Prisma.sql`coalesce(e."description", '')`, word)}
      OR EXISTS (SELECT 1 FROM "EventDay" d WHERE ${liveDay}
        AND (${matches(Prisma.sql`coalesce(d."location", '')`, word)} OR ${matches(dayArea, word)})))`);
  }
  if (query.location && 'region' in query.location) {
    for (const word of wordsOf(query.location.region)) {
      where.push(Prisma.sql`EXISTS (SELECT 1 FROM "EventDay" d WHERE ${liveDay} AND ${matches(dayArea, word)})`);
    }
  }
  if (where.length === 0) return null;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT e."id" FROM "Event" e
    WHERE e."showOnWebsite" = true AND e."isArchived" = false AND ${Prisma.join(where, ' AND ')}`;
  return rows.map((r) => r.id);
};

// ── The listing rule, as a query (the plan is checked after, in code) ──
const listedWhere = (now: Date, ids: string[] | null): Prisma.EventWhereInput => ({
  ...(ids && { id: { in: ids } }),
  visibility: 'PUBLIC',
  showOnWebsite: true,
  status: 'PUBLISHED',
  isArchived: false,
  shareToken: { not: null },
  eventDays: { some: unfinishedDay(now) },
  tenant: { isArchived: false, isInternal: false, subscriptionStatus: { not: 'SUSPENDED' } },
});

const listedInclude = {
  eventDays: { where: { isArchived: false }, orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }] },
  tenant: true,
  ...CARD_DESIGN_INCLUDE,
} as const satisfies Prisma.EventInclude;

type ListedEvent = Prisma.EventGetPayload<{ include: typeof listedInclude }>;
type ListedDay = ListedEvent['eventDays'][number];

const hasEnded = (day: ListedDay, now: Date): boolean => (day.endTime ?? endOfDayUtc(day.date)) < now;
const startOf = (day: ListedDay): number => (day.startTime ?? day.date).getTime();
const isOnline = (day: ListedDay): boolean => day.locationType === 'ONLINE';

// The organisations whose own plan has the website listing, each resolved
// once per search.
const plansAllow = async (tenants: Tenant[], now: Date): Promise<Set<string>> => {
  const unique = [...new Map(tenants.map((t) => [t.id, t])).values()];
  const allowed = await Promise.all(
    unique.map(async (t) => ((await resolveTenantPlan(t, now)).values.publicEventsOnWebsite ? t.id : null))
  );
  return new Set(allowed.filter((id): id is string => id !== null));
};

// ── Each event's id in its website address ──
// Given the first time the website reads the event, so none is ever without
// one, and never changed. Raw SQL: it isn't an edit of the event (updatedAt).
const withWebsiteIds = async <T extends { id: string; websiteId: string | null }>(events: T[]): Promise<(T & { websiteId: string })[]> => {
  for (const event of events) {
    // Another request may give it one first (then that one is read), or an
    // id may be another event's (then another is tried).
    for (let tries = 0; event.websiteId === null && tries < 10; tries += 1) {
      const id = newWebsiteId();
      await prisma.$executeRaw`
        UPDATE "Event" SET "websiteId" = ${id}
        WHERE "id" = ${event.id} AND "websiteId" IS NULL AND NOT EXISTS (SELECT 1 FROM "Event" o WHERE o."websiteId" = ${id})`;
      event.websiteId = (await prisma.event.findUnique({ where: { id: event.id }, select: { websiteId: true } }))?.websiteId ?? null;
    }
  }
  return events.filter((e): e is T & { websiteId: string } => e.websiteId !== null);
};

// ── One event, for the analytics beacon (analytics-track.service.ts) ──
// Named by its id or its share token; its id, or null.
const named = (idOrToken: string): Prisma.EventWhereInput => ({ OR: [{ id: idOrToken }, { shareToken: idOrToken }] });

// Whether it is on the website right now, by exactly the listing's rule.
export const findListedEvent = async (idOrToken: string, now: Date = new Date()): Promise<string | null> => {
  if (!isFeatureEnabled('publicWebsite') || !isFeatureEnabled('publicEvents')) return null;
  const event = await prisma.event.findFirst({ where: { AND: [listedWhere(now, null), named(idOrToken)] }, select: { id: true, tenant: true } });
  return event && (await plansAllow([event.tenant], now)).has(event.tenant.id) ? event.id : null;
};

// Whether its public page opens (event-public.service.ts: PUBLIC, not
// archived) for a published event, on the website or not.
export const findEventWithPublicPage = async (idOrToken: string): Promise<string | null> => {
  if (!isFeatureEnabled('publicEvents')) return null;
  const event = await prisma.event.findFirst({
    where: { ...named(idOrToken), visibility: 'PUBLIC', status: 'PUBLISHED', isArchived: false, shareToken: { not: null } },
    select: { id: true },
  });
  return event?.id ?? null;
};

const formatOf = (days: ListedDay[]): PublicEventFormat => {
  const online = days.filter(isOnline).length;
  return online === 0 ? 'IN_PERSON' : online === days.length ? 'ONLINE' : 'MIXED';
};

const admissionOf = (event: ListedEvent, upcoming: ListedDay[]): PublicEventAdmission => {
  if (event.ticketing === 'PAID') return 'TICKETS';
  return upcoming.some((d) => d.openForRegistration) ? 'REGISTRATION' : 'FREE';
};

const toDay = (day: ListedDay, now: Date): PublicEventDay => {
  const online = isOnline(day);
  return {
    label: day.label,
    date: day.date,
    startTime: day.startTime,
    endTime: day.endTime,
    locationType: online ? 'ONLINE' : 'VENUE',
    venueName: online ? null : day.location?.trim() || null,
    area: online ? null : deriveVendorArea(day.address),
    ended: hasEnded(day, now),
  };
};

// The item every website answer about an event starts from.
const toListing = (event: ListedEvent & { websiteId: string }, upcoming: ListedDay[], now: Date): PublicEventListing => ({
  id: event.id,
  name: event.name,
  cardImageUrl: eventCardImage(event, event.invitationDesigns[0]).cardImageUrl,
  url: publicEventLinkFor(event.shareToken!),
  websitePath: eventWebsitePath(event.name, event.websiteId),
  format: formatOf(event.eventDays),
  admission: admissionOf(event, upcoming),
  days: event.eventDays.map((d) => toDay(d, now)),
});

// ── One event's page, by the id in its address (GET /public/v1/events/:ref) ──
// Null unless it is on the website right now, by exactly the listing's rule.
export const findPublicEvent = async (websiteId: string, now: Date = new Date()): Promise<PublicEventDetail | null> => {
  if (!isFeatureEnabled('publicWebsite') || !isFeatureEnabled('publicEvents')) return null;
  const event = await prisma.event.findFirst({ where: { AND: [listedWhere(now, null), { websiteId }] }, include: listedInclude });
  if (!event || !(await plansAllow([event.tenant], now)).has(event.tenantId)) return null;
  return {
    ...toListing({ ...event, websiteId }, event.eventDays.filter((d) => !hasEnded(d, now)), now),
    ref: eventRef(event.name, websiteId),
    hostName: event.hostName,
    description: event.description,
  };
};

// ── Every event on the website, for its sitemap ──
export const listWebsiteEventPages = async (now: Date = new Date()): Promise<{ websitePath: string; lastModified: Date }[]> => {
  if (!isFeatureEnabled('publicWebsite') || !isFeatureEnabled('publicEvents')) return [];
  const events = await prisma.event.findMany({
    where: listedWhere(now, null),
    select: { id: true, name: true, websiteId: true, updatedAt: true, tenantId: true, tenant: true, eventDays: { select: { updatedAt: true } } },
    orderBy: { id: 'asc' },
  });
  const allowed = await plansAllow(
    events.map((e) => e.tenant),
    now
  );
  return (await withWebsiteIds(events.filter((e) => allowed.has(e.tenantId)))).map((e) => ({
    websitePath: eventWebsitePath(e.name, e.websiteId),
    lastModified: new Date(Math.max(e.updatedAt.getTime(), ...e.eventDays.map((d) => d.updatedAt.getTime()))),
  }));
};

interface Ranked {
  event: ListedEvent;
  upcoming: ListedDay[];
  soonest: number;
  distance: number | null;
}

const bySoonest = (a: Ranked, b: Ranked): number =>
  a.soonest - b.soonest || a.event.name.localeCompare(b.event.name) || (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0);

// Rings outwards (beyond the last ring after it), soonest within a ring,
// the exact distance and then the soonest order breaking a tie; the events
// with no distance after every located one.
const byRingThenSoonest = (a: Ranked, b: Ranked): number => {
  if (a.distance === null || b.distance === null) {
    if (a.distance === null && b.distance === null) return bySoonest(a, b);
    return a.distance === null ? 1 : -1;
  }
  const ringA = ringOf(Math.round(a.distance)) ?? Number.POSITIVE_INFINITY;
  const ringB = ringOf(Math.round(b.distance)) ?? Number.POSITIVE_INFINITY;
  return ringA - ringB || a.soonest - b.soonest || a.distance - b.distance || bySoonest(a, b);
};

export const listPublicEvents = async (
  query: PublicEventQuery,
  options: { now?: Date } = {}
): Promise<{ items: PublicEventListing[]; page: DiscoveryPage }> => {
  const { page, pageSize } = query.paging;
  const empty = { items: [], page: { page, pageSize, total: 0 } };
  if (!isFeatureEnabled('publicWebsite') || !isFeatureEnabled('publicEvents')) return empty;

  const now = options.now ?? new Date();
  const ids = await textMatches(query);
  if (ids && ids.length === 0) return empty;

  const events = await prisma.event.findMany({ where: listedWhere(now, ids), include: listedInclude });
  const allowed = await plansAllow(
    events.map((e) => e.tenant),
    now
  );
  const coords = query.location && 'latitude' in query.location ? query.location : null;

  const ranked: Ranked[] = [];
  for (const event of events) {
    if (!allowed.has(event.tenantId) || !event.shareToken) continue;
    const upcoming = event.eventDays.filter((d) => !hasEnded(d, now)).sort((a, b) => startOf(a) - startOf(b));
    if (upcoming.length === 0) continue;
    let distance: number | null = null;
    if (coords) {
      for (const day of upcoming) {
        if (isOnline(day) || day.latitude === null || day.longitude === null) continue;
        const d = haversineDistanceKm(coords.latitude, coords.longitude, Number(day.latitude), Number(day.longitude));
        if (distance === null || d < distance) distance = d;
      }
    }
    ranked.push({ event, upcoming, soonest: startOf(upcoming[0]!), distance });
  }

  ranked.sort(coords && !query.q ? byRingThenSoonest : bySoonest);

  const total = ranked.length;
  const shown = ranked.slice((page - 1) * pageSize, page * pageSize);
  const websiteIds = new Map((await withWebsiteIds(shown.map((r) => r.event))).map((e) => [e.id, e.websiteId]));
  const items = shown.flatMap(({ event, upcoming, distance }) => {
    const websiteId = websiteIds.get(event.id);
    if (!websiteId) return [];
    const listing = toListing({ ...event, websiteId }, upcoming, now);
    if (coords && distance !== null) {
      // Whole km, as vendors: never a finer distance.
      const distanceKm = Math.round(distance);
      listing.distanceKm = distanceKm;
      listing.ringKm = ringOf(distanceKm);
    }
    return listing;
  });
  return { items, page: { page, pageSize, total } };
};
