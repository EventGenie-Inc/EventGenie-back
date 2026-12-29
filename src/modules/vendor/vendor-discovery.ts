import { Prisma, type VendorCategory } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { publicVendorWebsite, roundPublicCoordinate } from './vendor-area.util.js';

// ─────────────────────────────────────────
//  THE VENDOR DISCOVERY ENGINE (Ticket 16, Round 6; Levy, 23 Dec)
//
//  One function and one query behind every way of finding vendors: Browse
//  (GET /api/vendors/browse), Nearby (GET /api/vendors/nearby, by coordinates
//  or by an event) and one profile (GET /api/vendors/discover/:id). Ticket
//  18's public vendor pages import it unchanged, so it takes plain inputs and
//  returns plain outputs: no request, no response, no signed-in user. Who may
//  SEARCH (the searcher's plan, the Event Pass exception, roles) is the
//  caller's (vendor.service.ts); what may be FOUND is decided here only.
//
//  WHAT IS FOUND (discoveryVisibility, the one place):
//   - the space is listed: not archived, and isActive (not hidden by its owner);
//   - its organisation is neither archived nor suspended, and its plan has
//     the vendor marketplace (resolveTenantPlan's vendorMarketplace, so a
//     custom tier, a once-off or a lapsed subscription counts as everywhere
//     else). A space with no organisation (a super admin's, platform-level)
//     is found. This half is new in Round 6 (Levy, decision A): before it,
//     only the searcher's plan was checked;
//   - the vendors feature is on (a super admin's search goes on while it is
//     off, as the routes let them: ignoreFeatureFlag);
//   - for the public website (audience WEBSITE, Ticket 18), also: the
//     organisation's plan has publicVendorListing and publicWebsite is on;
//     a space with no organisation isn't on the website;
//   - for a vendor's own public page (audience PAGE, Ticket 21), also: the
//     organisation's plan has vendorPublicPage (not publicVendorListing:
//     the page and the website's listing are separate settings) and
//     publicWebsite is on; a space with no organisation has no page. The
//     page's own switch is livePageSlug's (below), the one rule of whether a
//     page is live, for vendor-page.service.ts and the website's pageSlug.
//
//  INPUTS, all optional:
//   - q: words, each matched (case and accent-insensitive, Postgres unaccent)
//     against the space's name, its description, or the name of one of its
//     non-archived services;
//   - categories: the space has a non-archived service in one of them
//     (category lives on services, never on the space; Levy, 23 Dec);
//   - location: coordinates, or a region (words matched like q against the
//     space's area, its "Suburb, City": the only area data a space has);
//   - radiusKm: a hard cap on the distance (coordinates only), at most
//     MAX_RADIUS_KM, as before;
//   - paging: page and pageSize; without it, every result;
//   - spaceId: one space (a profile).
//
//  ORDER: with coordinates, nearest first. The rings (10, 30, 50, 100 km,
//  then everything) widen outwards, and each result says which ring it is in
//  (ringKm, null beyond 100 km) beside its distance in whole km. q and
//  categories only filter: they never reorder. Without coordinates, by name.
//
//  THE LISTING (unchanged from earlier rounds): the public allowlist below,
//  coordinates rounded to 2 places, the area and never the address, the
//  email, phone and website only when switched on (the website only when it
//  passes today's rule), services and products not archived. Each product
//  with its gallery (images: url and position, in the vendor's order) and
//  coverImageUrl, the first picture's (Ticket 16, Round 11); services carry
//  no picture. For the website only, also pageSlug: the name of the vendor's
//  public page while it is live, else null (Ticket 18, Round 4a).
// ─────────────────────────────────────────

export const DISCOVERY_RINGS_KM = [10, 30, 50, 100] as const;
export const MAX_RADIUS_KM = 200;
export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export type DiscoveryLocation = { latitude: number; longitude: number } | { region: string };

export interface DiscoveryQuery {
  q?: string;
  categories?: VendorCategory[];
  location?: DiscoveryLocation;
  radiusKm?: number;
  paging?: { page: number; pageSize: number };
  spaceId?: string;
  // One organisation's spaces. Never from a request.
  tenantId?: string;
}

// Who the results are for (Ticket 18). APP (the default): signed-in
// discovery, by the rules above. WEBSITE: e-velope's public website, the
// same rules and, on top, the space's organisation's plan has
// publicVendorListing (Levy, 23 Dec), with the publicWebsite feature on. A
// space with no organisation has no plan to give it, so it isn't on the
// website.
// PAGE (Ticket 21): one vendor's public page, the app's rules and, on top,
// the organisation's plan has vendorPublicPage, with publicWebsite on; never
// a space with no organisation.
export type DiscoveryAudience = 'APP' | 'WEBSITE' | 'PAGE';

export interface DiscoveryOptions {
  // A super admin searching while the vendors feature is off.
  ignoreFeatureFlag?: boolean;
  audience?: DiscoveryAudience;
  now?: Date;
}

export interface DiscoveryPage {
  page: number;
  // null: not paged, every result.
  pageSize: number | null;
  total: number;
}

// ── The public listing ────────────────────
// What discovery returns about a space: an explicit allowlist, so a column
// added later never leaks by default. Never a user record, the owning
// organisation's id or plan, who created or edited it, Cloudinary public
// ids or status timestamps.
const publicListingSelect = {
  id: true,
  name: true,
  description: true,
  area: true,
  // Exact here; rounded in the response, the distance worked out first.
  latitude: true,
  longitude: true,
  isVerified: true,
  imageUrl: true,
  email: true,
  phoneNumber: true,
  website: true,
  showEmail: true,
  showPhone: true,
  showWebsite: true,
  // The page's switch and name: never sent as they are (livePageSlug).
  publicPageEnabled: true,
  pageSlug: true,
  vendorServices: {
    where: { isArchived: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      category: true,
      description: true,
      operatingSchedule: true,
      // No picture on a service (Ticket 16, Round 11); each product carries
      // its gallery, url and position only (never a public id), and its
      // coverImageUrl (toPublicListing).
      products: {
        where: { isArchived: false },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          description: true,
          price: true,
          currency: true,
          isAvailable: true,
          images: { orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { url: true, position: true } },
        },
      },
    },
  },
} as const satisfies Prisma.VendorSpaceSelect;

type PublicListingRow = Prisma.VendorSpaceGetPayload<{ select: typeof publicListingSelect }>;

const toPublicListing = (space: PublicListingRow) => {
  const {
    email, phoneNumber, website: savedWebsite, showEmail, showPhone, showWebsite, latitude, longitude,
    publicPageEnabled: _pageEnabled, pageSlug: _pageSlug,
    ...rest
  } = space;
  const website = showWebsite ? publicVendorWebsite(savedWebsite) : null;
  return {
    ...rest,
    latitude: roundPublicCoordinate(Number(latitude)),
    longitude: roundPublicCoordinate(Number(longitude)),
    ...(showEmail && { email }),
    ...(showPhone && phoneNumber && { phoneNumber }),
    ...(website && { website }),
    vendorServices: rest.vendorServices.map((service) => ({
      ...service,
      products: service.products.map((p) => ({ ...p, price: p.price === null ? null : Number(p.price), coverImageUrl: p.images[0]?.url ?? null })),
    })),
  };
};

export type PublicVendorListing = ReturnType<typeof toPublicListing> & {
  distanceKm?: number;
  ringKm?: number | null;
  // The website's listing only (audience WEBSITE).
  pageSlug?: string | null;
};

// ── Distance ──────────────────────────────
const EARTH_RADIUS_KM = 6371;

export const haversineDistanceKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// The ring a whole-km distance is in: the first that holds it, null past
// the last. From the rounded distance, the one the response shows, so the
// two never disagree and the ring tells nothing finer.
export const ringOf = (distanceKm: number): number | null => DISCOVERY_RINGS_KM.find((r) => distanceKm <= r) ?? null;

// ── The query ─────────────────────────────

// LIKE's wildcards and escape typed literally.
const likePattern = (word: string): string => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Up to 10 words, as typed; blank: none.
const wordsOf = (text: string | undefined): string[] => (text ?? '').split(/[\s,]+/).filter(Boolean).slice(0, 10);

const matches = (column: Prisma.Sql, word: string): Prisma.Sql => Prisma.sql`unaccent(${column}) ILIKE unaccent(${likePattern(word)})`;

const liveService = Prisma.sql`v."vendorSpaceId" = s."id" AND v."isArchived" = false`;

// The rule of what may be found, as SQL: the space listed; its organisation
// (if any) not archived or suspended. Its plan is checked after (planAllows),
// since a plan is resolved in code (custom tiers, once-offs, grace).
const discoveryVisibility = Prisma.sql`s."isArchived" = false AND s."isActive" = true
  AND (s."tenantId" IS NULL OR (t."isArchived" = false AND t."subscriptionStatus" <> 'SUSPENDED'))`;

interface CandidateRow {
  id: string;
  tenantId: string | null;
  name: string;
  latitude: number;
  longitude: number;
}

// A candidate that may be found, and whether the PAGE audience would find it
// too: a space with no organisation never.
type VisibleRow = CandidateRow & { foundByPage: boolean };

const findCandidates = (query: DiscoveryQuery, coords: { latitude: number; longitude: number } | null, radiusKm: number | null) => {
  const where: Prisma.Sql[] = [discoveryVisibility];

  for (const word of wordsOf(query.q)) {
    where.push(Prisma.sql`(${matches(Prisma.sql`s."name"`, word)}
      OR ${matches(Prisma.sql`coalesce(s."description", '')`, word)}
      OR EXISTS (SELECT 1 FROM "VendorService" v WHERE ${liveService} AND ${matches(Prisma.sql`v."name"`, word)}))`);
  }
  if (query.categories && query.categories.length > 0) {
    where.push(Prisma.sql`EXISTS (SELECT 1 FROM "VendorService" v WHERE ${liveService}
      AND v."category"::text IN (${Prisma.join(query.categories)}))`);
  }
  if (query.location && 'region' in query.location) {
    for (const word of wordsOf(query.location.region)) where.push(matches(Prisma.sql`coalesce(s."area", '')`, word));
  }
  if (query.spaceId !== undefined) where.push(Prisma.sql`s."id" = ${query.spaceId}`);
  if (query.tenantId !== undefined) where.push(Prisma.sql`s."tenantId" = ${query.tenantId}`);
  // A cap: the bounding box first (cheap), the exact distance after.
  if (coords && radiusKm !== null) {
    const latDelta = radiusKm / 111;
    const lngDelta = radiusKm / (111 * Math.max(Math.cos((coords.latitude * Math.PI) / 180), 1e-6));
    where.push(Prisma.sql`s."latitude" BETWEEN ${coords.latitude - latDelta} AND ${coords.latitude + latDelta}
      AND s."longitude" BETWEEN ${coords.longitude - lngDelta} AND ${coords.longitude + lngDelta}`);
  }

  return prisma.$queryRaw<CandidateRow[]>`
    SELECT s."id", s."tenantId", s."name", s."latitude"::float8 AS "latitude", s."longitude"::float8 AS "longitude"
    FROM "VendorSpace" s
    LEFT JOIN "Tenant" t ON t."id" = s."tenantId"
    WHERE ${Prisma.join(where, ' AND ')}`;
};

// The audience's own plan setting, on top of the marketplace.
const audienceAllows = (audience: DiscoveryAudience, values: { publicVendorListing: boolean; vendorPublicPage: boolean }): boolean =>
  audience === 'APP' ? true : audience === 'WEBSITE' ? values.publicVendorListing : values.vendorPublicPage;

// Whether an organisation's plan lets an audience find its vendors: the
// marketplace, and the audience's own setting.
const planFinds = (
  audience: DiscoveryAudience,
  values: { vendorMarketplace: boolean; publicVendorListing: boolean; vendorPublicPage: boolean }
): boolean => values.vendorMarketplace && audienceAllows(audience, values);

// WHETHER A VENDOR'S PUBLIC PAGE IS LIVE, and its current name: null unless
// the page is switched on, has its name, and its space is found by the PAGE
// audience (listed, its organisation active, its plan with the marketplace
// and vendorPublicPage). The one rule: /public/v1/vendor-pages, the share
// host and the settings screen read it (vendor-page.service.ts), and so does
// the website listing's pageSlug.
export const livePageSlug = (space: { publicPageEnabled: boolean; pageSlug: string | null }, foundByPage: boolean): string | null =>
  foundByPage && space.publicPageEnabled && space.pageSlug ? space.pageSlug : null;

// The organisations among the candidates whose plan lets the audience find
// them, each with whether the PAGE audience would too (the same plan, so
// it costs no query).
const planAllows = async (tenantIds: string[], audience: DiscoveryAudience, now: Date): Promise<Map<string, { foundByPage: boolean }>> => {
  if (tenantIds.length === 0) return new Map();
  const tenants = await prisma.tenant.findMany({ where: { id: { in: tenantIds } } });
  const allowed = await Promise.all(
    tenants.map(async (t) => {
      const { values } = await resolveTenantPlan(t, now);
      return planFinds(audience, values) ? ([t.id, { foundByPage: planFinds('PAGE', values) }] as const) : null;
    })
  );
  return new Map(allowed.filter((entry) => entry !== null));
};

// Whether the features the audience needs are on (a super admin's search
// may ignore the flags, as the routes let them).
const featuresAllow = (options: DiscoveryOptions): boolean =>
  !!options.ignoreFeatureFlag ||
  (isFeatureEnabled('vendors') && ((options.audience ?? 'APP') === 'APP' || isFeatureEnabled('publicWebsite')));

// The candidates that may be found: the SQL rule, then each organisation's
// plan. Platform-level spaces (no organisation) for the app only.
const findVisible = async (
  query: DiscoveryQuery,
  coords: { latitude: number; longitude: number } | null,
  radiusKm: number | null,
  options: DiscoveryOptions,
  now: Date
): Promise<VisibleRow[]> => {
  const audience = options.audience ?? 'APP';
  const candidates = await findCandidates(query, coords, radiusKm);
  const allowed = await planAllows([...new Set(candidates.map((c) => c.tenantId).filter((id): id is string => id !== null))], audience, now);
  return candidates.flatMap((c) => {
    if (c.tenantId === null) return audience === 'APP' ? [{ ...c, foundByPage: false }] : [];
    const plan = allowed.get(c.tenantId);
    return plan ? [{ ...c, ...plan }] : [];
  });
};

// How many spaces may be found by an audience, with no other filter: the
// super admin dashboard's "on the website" (Ticket 18), by exactly the rule
// the website's listing uses.
export const countDiscoverableVendors = async (options: DiscoveryOptions = {}): Promise<number> => {
  if (!featuresAllow(options)) return 0;
  return (await findVisible({}, null, null, options, options.now ?? new Date())).length;
};

// Every live vendor page, for the website's sitemap (Ticket 19): its current
// name, and when what it shows last changed (the space, a service or a
// product). The PAGE audience and livePageSlug, as everywhere.
export const listLiveVendorPages = async (now: Date = new Date()): Promise<{ slug: string; lastModified: Date }[]> => {
  if (!featuresAllow({ audience: 'PAGE' })) return [];
  const found = new Set((await findVisible({}, null, null, { audience: 'PAGE' }, now)).filter((v) => v.foundByPage).map((v) => v.id));
  const spaces = await prisma.vendorSpace.findMany({
    where: { publicPageEnabled: true, pageSlug: { not: null } },
    select: {
      id: true,
      publicPageEnabled: true,
      pageSlug: true,
      updatedAt: true,
      vendorServices: { select: { updatedAt: true, products: { select: { updatedAt: true } } } },
    },
    orderBy: { pageSlug: 'asc' },
  });
  return spaces.flatMap((space) => {
    const slug = livePageSlug(space, found.has(space.id));
    if (!slug) return [];
    const times = [space.updatedAt, ...space.vendorServices.flatMap((s) => [s.updatedAt, ...s.products.map((p) => p.updatedAt)])];
    return [{ slug, lastModified: new Date(Math.max(...times.map((t) => t.getTime()))) }];
  });
};

// How many of an organisation's spaces (`among`: the caller's own) have a
// live page, for its dashboard (EG-87). The PAGE audience and livePageSlug,
// as everywhere.
export const countLiveVendorPages = async (tenantId: string, among: Prisma.VendorSpaceWhereInput, now: Date = new Date()): Promise<number> => {
  if (!featuresAllow({ audience: 'PAGE' })) return 0;
  const spaces = await prisma.vendorSpace.findMany({
    where: { AND: [among, { publicPageEnabled: true }] },
    select: { id: true, publicPageEnabled: true, pageSlug: true },
  });
  if (spaces.length === 0) return 0;
  const visible = await findVisible({ tenantId }, null, null, { audience: 'PAGE' }, now);
  const found = new Set(visible.filter((v) => v.foundByPage).map((v) => v.id));
  return spaces.filter((space) => livePageSlug(space, found.has(space.id)) !== null).length;
};

const byName = (a: { name: string; id: string }, b: { name: string; id: string }): number =>
  a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// ─────────────────────────────────────────
//  discoverVendors: the engine. Inputs are already checked (the route's
//  parseDiscoveryQuery, vendor-discovery-query.util.ts).
// ─────────────────────────────────────────
export const discoverVendors = async (
  query: DiscoveryQuery,
  options: DiscoveryOptions = {}
): Promise<{ items: PublicVendorListing[]; page: DiscoveryPage }> => {
  const paging = query.paging ?? null;
  const empty = { items: [], page: { page: paging?.page ?? 1, pageSize: paging?.pageSize ?? null, total: 0 } };
  if (!featuresAllow(options)) return empty;

  const now = options.now ?? new Date();
  const coords = query.location && 'latitude' in query.location ? query.location : null;
  const radiusKm = coords && query.radiusKm !== undefined ? Math.min(query.radiusKm, MAX_RADIUS_KM) : null;

  const visible = await findVisible(query, coords, radiusKm, options, now);

  // Ordered: nearest first by the exact distance (never sent), the name
  // breaking a tie; or by name.
  let ordered: (VisibleRow & { distance?: number })[];
  if (coords) {
    ordered = visible
      .map((c) => ({ ...c, distance: haversineDistanceKm(coords.latitude, coords.longitude, c.latitude, c.longitude) }))
      .filter((c) => radiusKm === null || c.distance <= radiusKm)
      .sort((a, b) => a.distance - b.distance || byName(a, b));
  } else {
    ordered = [...visible].sort(byName);
  }

  const total = ordered.length;
  const pageRows = paging ? ordered.slice((paging.page - 1) * paging.pageSize, paging.page * paging.pageSize) : ordered;
  const page = { page: paging?.page ?? 1, pageSize: paging?.pageSize ?? null, total };
  if (pageRows.length === 0) return { items: [], page };

  // The page's listings, in the page's order. Listed again here, so a space
  // hidden or archived in between is left out rather than shown.
  const rows = await prisma.vendorSpace.findMany({
    where: { id: { in: pageRows.map((r) => r.id) }, isArchived: false, isActive: true },
    select: publicListingSelect,
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items: PublicVendorListing[] = [];
  for (const row of pageRows) {
    const listing = byId.get(row.id);
    if (!listing) continue;
    const item: PublicVendorListing = {
      ...toPublicListing(listing),
      ...(options.audience === 'WEBSITE' && { pageSlug: livePageSlug(listing, row.foundByPage) }),
    };
    if (row.distance === undefined) {
      items.push(item);
    } else {
      // Whole kilometres (Levy, 14 Dec): exact distances from chosen points
      // would pinpoint a space despite the rounded coordinates.
      const distanceKm = Math.round(row.distance);
      items.push({ ...item, distanceKm, ringKm: ringOf(distanceKm) });
    }
  }
  return { items, page };
};

// One space's public listing (a profile), or null when it may not be found.
export const discoverVendor = async (
  spaceId: string,
  location: { latitude: number; longitude: number } | undefined,
  options: DiscoveryOptions = {}
): Promise<PublicVendorListing | null> =>
  (await discoverVendors({ spaceId, ...(location && { location }) }, options)).items[0] ?? null;
