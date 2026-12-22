import prisma from '../../shared/prisma/prisma.client.js';
import { type Prisma } from '@prisma/client';
import { publicVendorWebsite, roundPublicCoordinate } from './vendor-area.util.js';
import {
  type CreateVendorSpaceDto,
  type UpdateVendorSpaceDto,
  type CreateVendorServiceDto,
  type UpdateVendorServiceDto,
  type CreateProductDto,
  type UpdateProductDto,
} from './vendor.types.js';

type Db = Prisma.TransactionClient | typeof prisma;
type Tx = Prisma.TransactionClient;

// A listing's, service's or product's ONE image (Ticket 16, Round 4): what a
// save writes, both fields together (vendor-images.service.ts decides it;
// both null: no image).
export interface VendorImage {
  imageUrl: string | null;
  imagePublicId: string | null;
}

const imageData = (image: VendorImage | undefined) =>
  image ? { imageUrl: image.imageUrl, imagePublicId: image.imagePublicId } : {};

// The old image lists (imageUrls, imagePublicIds; replaced by imageUrl and
// imagePublicId in Ticket 16, Round 4): left out of every vendor read, so
// no response carries them and no code can read them. Their columns stay
// until a later clean-up drops them.
export const OLD_IMAGE_LISTS = { imageUrls: true, imagePublicIds: true } as const;

// A record's image cleared (the archived-images purge).
const NO_IMAGE = { imageUrl: null, imagePublicId: null };

// What a space's response says about each linked person: never their
// Firebase uid or anything else of the User row.
export const vendorMemberUserSelect = {
  id: true,
  username: true,
  email: true,
  role: true,
  isActive: true,
  isArchived: true,
} as const;

// ─────────────────────────────────────────
//  THE VENDOR ADMIN RULE (vendor admins, 2026-12-14)
//
//  An EVENT_VENDOR reaches a space only when they are linked to it
//  (VendorSpaceUser) AND it is in their own organisation (the space's
//  tenantId is the user's; for a platform-level vendor both are null).
//  Every vendor-admin check goes through this one where clause:
//  requireVendorSpaceOwner and requireVendorSpaceAccess (role.middleware.ts),
//  getSpaceForViewer and the space lists (vendor.service.ts) and image
//  signing (vendor-images.service.ts).
// ─────────────────────────────────────────
export interface VendorAdminActor {
  id: string;
  tenantId: string | null;
}

export const vendorAdminSpaceWhere = (actor: VendorAdminActor, includeArchived = false): Prisma.VendorSpaceWhereInput => ({
  tenantId: actor.tenantId,
  ...(includeArchived ? {} : { isArchived: false }),
  vendorSpaceUsers: { some: { userId: actor.id } },
});

// ─────────────────────────────────────────
//  A SPACE'S STATE (Ticket 16, Round 1: the lists' filter pill)
//
//  ACTIVE: not archived (the lists' default, as before). Within it, LISTED
//  (isActive: shown in the marketplace) and HIDDEN (switched off by its
//  owner). ARCHIVED: archived, whatever isActive says. ALL: everything.
//  Each space in a list carries its own state: LISTED, HIDDEN or ARCHIVED.
// ─────────────────────────────────────────
export const VENDOR_SPACE_STATES = ['ACTIVE', 'LISTED', 'HIDDEN', 'ARCHIVED', 'ALL'] as const;
export type VendorSpaceState = (typeof VENDOR_SPACE_STATES)[number];
export type VendorSpaceItemState = 'LISTED' | 'HIDDEN' | 'ARCHIVED';

export const vendorSpaceStateWhere = (state: VendorSpaceState): Prisma.VendorSpaceWhereInput => {
  switch (state) {
    case 'ACTIVE':
      return { isArchived: false };
    case 'LISTED':
      return { isArchived: false, isActive: true };
    case 'HIDDEN':
      return { isArchived: false, isActive: false };
    case 'ARCHIVED':
      return { isArchived: true };
    case 'ALL':
      return {};
  }
};

export const vendorSpaceStateOf = (space: { isArchived: boolean; isActive: boolean }): VendorSpaceItemState =>
  space.isArchived ? 'ARCHIVED' : space.isActive ? 'LISTED' : 'HIDDEN';

// The card's picture (Ticket 16): the space's own image (imageUrl, Round
// 4), else null (the frontend shows its default card). Never a public id.
export const vendorCardImageUrl = (space: { imageUrl: string | null }): string | null => space.imageUrl ?? null;

const withCardImage = <T extends { isArchived: boolean; isActive: boolean; imageUrl: string | null }>(space: T) => ({
  ...space,
  state: vendorSpaceStateOf(space),
  cardImageUrl: vendorCardImageUrl(space),
});

// ─────────────────────────────────────────
//  DECIMAL -> NUMBER
//
//  VendorSpace.latitude/longitude and Product.price are Prisma Decimal
//  columns. On read they come back as Decimal instances, which
//  JSON.stringify (via Decimal's own toJSON) renders as STRINGS, not
//  numbers — and distance math (Haversine, bounding-box deltas) needs
//  real numbers, not Decimal objects (no +/-/* operators on them).
//  Converted explicitly here, once, at the repository boundary, so
//  every caller — service layer, JSON response, distance calculation —
//  always sees a plain number. Number(decimal) is the same coercion
//  already used elsewhere in this codebase (rsvp.service.ts's
//  totalPaid calculation).
// ─────────────────────────────────────────

const withPlainCoords = <T extends { latitude: Prisma.Decimal; longitude: Prisma.Decimal }>(
  space: T
): Omit<T, 'latitude' | 'longitude'> & { latitude: number; longitude: number } => ({
  ...space,
  latitude: Number(space.latitude),
  longitude: Number(space.longitude),
});

const withPlainPrice = <T extends { price: Prisma.Decimal | null }>(
  product: T
): Omit<T, 'price'> & { price: number | null } => ({
  ...product,
  price: product.price === null ? null : Number(product.price),
});

// ─────────────────────────────────────────
//  THE PUBLIC LISTING (vendor admins, 2026-12-14; Levy)
//
//  What discovery (/nearby, /browse, the event-scoped search) returns about
//  another organisation's vendor space: an explicit allowlist, so a column
//  added later never leaks by default. The business's name, description,
//  area (suburb and city, never the street address), coordinates rounded to
//  2 places (distanceKm is worked out from the exact ones and sent in whole
//  kilometres), verified mark,
//  listing image (imageUrl), its active services with their active products
//  and their images, and each of email, phone number and website only when the
//  space switches it on (showEmail, showPhone, showWebsite; Levy,
//  2026-12-14). Never: a user record, the owning organisation's id or plan,
//  who created or edited it, Cloudinary public ids, or status timestamps.
//  (Replaces the earlier recorded decision that discovery includes the
//  vendor's email and phone number: Levy, 2026-12-14.)
// ─────────────────────────────────────────
const publicListingSelect = {
  id: true,
  name: true,
  description: true,
  // The area, never the street address (Levy, 2026-12-14).
  area: true,
  // Exact here; rounded to 2 places in the response, the distance worked
  // out from the exact ones first.
  latitude: true,
  longitude: true,
  isVerified: true,
  imageUrl: true,
  // Contact fields: in the response only when the space's switch is on.
  email: true,
  phoneNumber: true,
  website: true,
  showEmail: true,
  showPhone: true,
  showWebsite: true,
  vendorServices: {
    where: { isArchived: false },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      category: true,
      description: true,
      operatingDays: true,
      operatingHours: true,
      imageUrl: true,
      products: {
        where: { isArchived: false },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, description: true, price: true, currency: true, isAvailable: true, imageUrl: true },
      },
    },
  },
} as const satisfies Prisma.VendorSpaceSelect;

type PublicListingRow = Prisma.VendorSpaceGetPayload<{ select: typeof publicListingSelect }>;

// The response: rounded coordinates (about 1 km), and each contact field
// only when its switch is on (the key left out otherwise). The switches
// themselves aren't sent. The website also only when it passes today's
// rule (publicVendorWebsite; Levy, 2026-12-15), so an older saved value
// that wouldn't is left out like an empty one.
const toPublicListing = (space: PublicListingRow) => {
  const { email, phoneNumber, website: savedWebsite, showEmail, showPhone, showWebsite, ...rest } = withPlainCoords(space);
  const website = showWebsite ? publicVendorWebsite(savedWebsite) : null;
  return {
    ...rest,
    latitude: roundPublicCoordinate(rest.latitude),
    longitude: roundPublicCoordinate(rest.longitude),
    ...(showEmail && { email }),
    ...(showPhone && phoneNumber && { phoneNumber }),
    ...(website && { website }),
    vendorServices: rest.vendorServices.map((service) => ({ ...service, products: service.products.map(withPlainPrice) })),
  };
};

// ─────────────────────────────────────────
//  PROXIMITY — Haversine over a bounding-box pre-filter
//
//  Resolves the "proximity calculation method" open decision: the
//  bounding box alone (kept as the SQL WHERE clause, cheap and
//  index-friendly) returns a SQUARE region, which includes corner
//  points outside the true circular radius. Haversine below computes
//  real great-circle distance in JS to (a) filter those false-positive
//  corners out and (b) sort by actual proximity, and exposes the result
//  as `distanceKm` on every returned space. Still not PostGIS — the
//  existing code comment already flagged that as a future upgrade for
//  accuracy/performance at real scale; this is the honest middle step,
//  not a full solution.
// ─────────────────────────────────────────
const EARTH_RADIUS_KM = 6371;

const haversineDistanceKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
};

// Resolves "radius defaults and maximums": 50km default (a reasonable
// metro-area search), 200km hard cap (generous for a rural/regional
// search while bounding worst-case scan cost — nothing stops a caller
// from requesting radius=999999 today). Both raised as open decisions
// in the earlier batch report; proceeding with these while flagged.
const DEFAULT_RADIUS_KM = 50;
const MAX_RADIUS_KM = 200;

// ─────────────────────────────────────────
//  RANKING — nearest first, by the exact distance (computed in JS, see
//  Haversine above), the name breaking a tie. Priority placement is gone
//  (Ticket 16, Round 1; Levy, 22 Dec): there is no prioritisation rule
//  yet, so no plan ranks a space higher. (Its column stays until it is
//  dropped later, like maxGuestsPerEvent.)
// ─────────────────────────────────────────
const byDistanceThenName = <T extends { distanceKm: number; name: string }>(a: T, b: T): number =>
  a.distanceKm - b.distanceKm || a.name.localeCompare(b.name);

export const vendorRepository = {

  // ── Vendor Space ──────────────────────────

  // A list in one state (vendorSpaceStateWhere; ACTIVE by default), each
  // space with its state and its card's picture (withCardImage).
  findAllSpaces: async (tenantId?: string, state: VendorSpaceState = 'ACTIVE') => {
    const spaces = await prisma.vendorSpace.findMany({
      where: {
        ...vendorSpaceStateWhere(state),
        ...(tenantId ? { tenantId } : {}),
      },
      omit: OLD_IMAGE_LISTS,
      include: {
        vendorSpaceUsers: { where: { user: { isArchived: false } }, include: { user: { select: vendorMemberUserSelect } } },
        vendorServices: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return spaces.map((space) => withCardImage(withPlainCoords(space)));
  },

  // MANAGEMENT lookup — tenant-scoped like every other by-id method in
  // this codebase. This is the one the earlier security audit found
  // missing: findAllSpaces was correctly scoped, this was not.
  findSpaceById: async (id: string, includeArchived = false, tenantId?: string) => {
    const space = await prisma.vendorSpace.findFirst({
      where: {
        id,
        ...(includeArchived ? {} : { isArchived: false }),
        ...(tenantId ? { tenantId } : {}),
      },
      omit: OLD_IMAGE_LISTS,
      include: {
        vendorSpaceUsers: { where: { user: { isArchived: false } }, include: { user: { select: vendorMemberUserSelect } } },
        vendorServices: {
          where: { isArchived: false },
          omit: OLD_IMAGE_LISTS,
          include: { products: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
        },
      },
    });
    if (!space) return null;

    return {
      ...withPlainCoords(space),
      vendorServices: space.vendorServices.map((service) => ({
        ...service,
        products: service.products.map(withPlainPrice),
      })),
    };
  },

  countActiveSpacesForTenant: (tenantId: string, db: Db = prisma) =>
    db.vendorSpace.count({ where: { tenantId, isArchived: false } }),

  // THE VENDOR-SPACE LOCK: one per organisation, held until the transaction
  // ends. Every path that makes a space active (creating one, restoring an
  // archived one) takes it and then counts (assertVendorSpaceCreatable /
  // assertVendorSpaceRestorable with the tx), so two at once queue and the
  // second counts the first. An advisory lock, like the event limit's
  // (eventRepository.lockEventCreation), not the Tenant row.
  lockVendorSpaces: async (tx: Tx, tenantId: string): Promise<void> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`vendor-space:${tenantId}`}, 0))`;
  },

  // The bare rows the image and restore paths check, without the includes.
  findSpaceRow: (id: string, db: Db = prisma) =>
    db.vendorSpace.findUnique({
      where: { id },
      select: { id: true, tenantId: true, name: true, isArchived: true, archivedAt: true, imageUrl: true, imagePublicId: true },
    }),

  findServiceInSpace: (id: string, vendorSpaceId: string) =>
    prisma.vendorService.findFirst({ where: { id, vendorSpaceId, isArchived: false }, select: { id: true } }),

  findProductInService: (id: string, vendorServiceId: string) =>
    prisma.product.findFirst({ where: { id, vendorServiceId, isArchived: false }, select: { id: true } }),

  // ─────────────────────────────────────────
  //  DISCOVERY — deliberately CROSS-TENANT.
  //
  //  This is the marketplace search: an organiser looking for vendors
  //  near their venue must see every tenant's vendors, not just their
  //  own (which would usually be zero or a handful — scoping this to
  //  one tenant would make the marketplace pointless). No tenantId
  //  filter anywhere in this query, on purpose. isArchived/isActive ARE
  //  still applied — this is "cross-tenant", not "cross-status".
  // ─────────────────────────────────────────
  findSpacesNearLocation: async (latitude: number, longitude: number, radiusKm = DEFAULT_RADIUS_KM) => {
    const clampedRadiusKm = Math.min(radiusKm, MAX_RADIUS_KM);
    const latDelta = clampedRadiusKm / 111;
    const lngDelta = clampedRadiusKm / (111 * Math.cos((latitude * Math.PI) / 180));

    const candidates = await prisma.vendorSpace.findMany({
      where: {
        isArchived: false,
        isActive: true,
        latitude: { gte: latitude - latDelta, lte: latitude + latDelta },
        longitude: { gte: longitude - lngDelta, lte: longitude + lngDelta },
      },
      select: publicListingSelect,
    });

    return candidates
      .map((space) => {
        const plain = toPublicListing(space);
        // From the exact coordinates, server-side; the response's are rounded.
        const distanceKm = haversineDistanceKm(latitude, longitude, Number(space.latitude), Number(space.longitude));
        return { ...plain, distanceKm };
      })
      .filter((space) => space.distanceKm <= clampedRadiusKm)
      .sort(byDistanceThenName)
      // Levy, 14 Dec: the response carries whole kilometres. The exact
      // distance filters and sorts above and is never sent: exact distances
      // from three chosen search points would pinpoint a space despite the
      // rounded coordinates.
      .map((space) => ({ ...space, distanceKm: Math.round(space.distanceKm) }));
  },

  // ─────────────────────────────────────────
  //  GENERAL BROWSE — the third discovery surface (Vendor Space
  //  Follow-up, Task 2). Cross-tenant, same as nearby search, but with
  //  no location at all to compute a distance from: by name (no
  //  priority placement, Ticket 16).
  // ─────────────────────────────────────────
  findSpacesForBrowse: async () => {
    const spaces = await prisma.vendorSpace.findMany({
      where: { isArchived: false, isActive: true },
      select: publicListingSelect,
    });

    return spaces.map(toPublicListing).sort((a, b) => a.name.localeCompare(b.name));
  },

  // ─────────────────────────────────────────
  //  ONE PUBLIC PROFILE (GET /api/vendors/discover/:id; 2026-12-15) — the
  //  same cross-tenant listing as search, for one space: listed exactly when
  //  search would list it (not archived, active), the same allowlist and
  //  response (toPublicListing), with no distance (there's no search point).
  //  null otherwise, which the service answers with a 404.
  // ─────────────────────────────────────────
  findPublicSpaceById: async (id: string) => {
    const space = await prisma.vendorSpace.findFirst({
      where: { id, isArchived: false, isActive: true },
      select: publicListingSelect,
    });
    return space ? toPublicListing(space) : null;
  },

  createSpace: async (userId: string, data: CreateVendorSpaceDto, image?: VendorImage, db: Db = prisma) => {
    const space = await db.vendorSpace.create({
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        name: data.name,
        description: data.description ?? null,
        email: data.email,
        phoneNumber: data.phoneNumber ?? null,
        website: data.website ?? null,
        address: data.address ?? null,
        area: data.area ?? null,
        showEmail: data.showEmail ?? false,
        showPhone: data.showPhone ?? false,
        showWebsite: data.showWebsite ?? false,
        latitude: data.latitude,
        longitude: data.longitude,
        tenantId: data.tenantId ?? null,
        isVerified: false,
        isActive: true,
        isArchived: false,
        createdBy: userId,
        updatedBy: userId,
      },
    });
    return withPlainCoords(space);
  },

  updateSpace: async (id: string, userId: string, data: UpdateVendorSpaceDto, image?: VendorImage, db: Db = prisma) => {
    const space = await db.vendorSpace.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description ?? null }),
        ...(data.email !== undefined && { email: data.email }),
        ...(data.phoneNumber !== undefined && { phoneNumber: data.phoneNumber ?? null }),
        ...(data.website !== undefined && { website: data.website ?? null }),
        ...(data.address !== undefined && { address: data.address ?? null }),
        ...(data.latitude !== undefined && { latitude: data.latitude }),
        ...(data.longitude !== undefined && { longitude: data.longitude }),
        ...(data.isVerified !== undefined && { isVerified: data.isVerified }),
        ...(data.isActive !== undefined && { isActive: data.isActive }),
        ...(data.area !== undefined && { area: data.area }),
        ...(data.showEmail !== undefined && { showEmail: data.showEmail }),
        ...(data.showPhone !== undefined && { showPhone: data.showPhone }),
        ...(data.showWebsite !== undefined && { showWebsite: data.showWebsite }),
        updatedBy: userId,
      },
    });
    return withPlainCoords(space);
  },

  // archivedAt starts the images' 30 days (storage-retention.service.ts,
  // rule 6); restoring clears it.
  archiveSpace: (id: string, userId: string, now: Date, db: Db = prisma) =>
    db.vendorSpace.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: { isArchived: true, archivedAt: now, updatedBy: userId },
    }),

  // Only an archived space; false when it was restored meanwhile. isActive
  // is left as the owner set it.
  restoreSpace: async (tx: Tx, id: string, userId: string): Promise<boolean> =>
    (await tx.vendorSpace.updateMany({
      where: { id, isArchived: true },
      data: { isArchived: false, archivedAt: null, updatedBy: userId },
    })).count === 1,

  // ── Vendor User Assignment (VendorSpaceUser join table) ───────────
  // Many-to-many: one vendor user across several spaces, several users
  // on one space — see vendor.service.ts for the "why no restriction"
  // reasoning. Ownership/role/cross-tenant validation happens in
  // vendor.service.ts (and user-invite.service.ts for an invitation)
  // before these are called; these writes are intentionally dumb.

  findMembership: (vendorSpaceId: string, userId: string) =>
    prisma.vendorSpaceUser.findUnique({
      where: { vendorSpaceId_userId: { vendorSpaceId, userId } },
    }),

  assignVendorUser: (vendorSpaceId: string, userId: string, createdBy: string) =>
    prisma.vendorSpaceUser.create({
      data: { vendorSpaceId, userId, createdBy },
      include: { user: { select: vendorMemberUserSelect } },
    }),

  // Links a person to several spaces at once, inside the caller's
  // transaction: accepting a vendor-admin invitation
  // (userInviteRepository.accept). An existing link is left as it is.
  linkVendorUser: (tx: Tx, vendorSpaceIds: string[], userId: string, createdBy: string) =>
    tx.vendorSpaceUser.createMany({
      data: vendorSpaceIds.map((vendorSpaceId) => ({ vendorSpaceId, userId, createdBy })),
      skipDuplicates: true,
    }),

  unassignVendorUser: (vendorSpaceId: string, userId: string) =>
    prisma.vendorSpaceUser.delete({
      where: { vendorSpaceId_userId: { vendorSpaceId, userId } },
    }),

  // A space's vendor admins (GET /api/vendors/:id/users), suspended ones
  // included (they keep their links and their seat until removed), oldest
  // link first.
  findMembersOfSpace: (vendorSpaceId: string) =>
    prisma.vendorSpaceUser.findMany({
      where: { vendorSpaceId },
      include: { user: { select: vendorMemberUserSelect } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),

  // The spaces of this organisation among ids (archived ones only when
  // asked): what a vendor-admin invitation may name, and what its
  // acceptance links. tenantId is required: a platform-level space is
  // never offered here.
  findSpacesInTenant: (tenantId: string, ids: string[], includeArchived = false, db: Db = prisma) =>
    db.vendorSpace.findMany({
      where: { tenantId, id: { in: ids }, ...(includeArchived ? {} : { isArchived: false }) },
      select: { id: true, name: true },
    }),

  // THE VENDOR ADMIN RULE, for one space: the space when this vendor admin
  // may reach it, else null (see vendorAdminSpaceWhere).
  findSpaceForVendorAdmin: (vendorSpaceId: string, actor: VendorAdminActor, includeArchived = false) =>
    prisma.vendorSpace.findFirst({
      where: { id: vendorSpaceId, ...vendorAdminSpaceWhere(actor, includeArchived) },
      select: { id: true },
    }),

  // "Which spaces does this vendor admin manage": GET /api/vendors/mine and
  // GET /api/vendors for a vendor. Only those the rule allows (linked, in
  // their own organisation), in the state asked (ACTIVE by default).
  findSpacesForUser: async (actor: VendorAdminActor, state: VendorSpaceState = 'ACTIVE') => {
    const spaces = await prisma.vendorSpace.findMany({
      where: { ...vendorAdminSpaceWhere(actor, true), ...vendorSpaceStateWhere(state) },
      omit: OLD_IMAGE_LISTS,
      include: { vendorServices: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return spaces.map((space) => withCardImage(withPlainCoords(space)));
  },

  // ── Vendor Service ────────────────────────
  // VendorService has no tenantId of its own — ownership is transitive
  // through vendorSpaceId -> VendorSpace.tenantId, enforced in
  // vendor.service.ts by gating through getSpaceById first, exactly
  // like event-day/guest/invite gate through eventService.getById.

  findAllServices: (vendorSpaceId: string, includeArchived = false) =>
    prisma.vendorService.findMany({
      where: { vendorSpaceId, ...(includeArchived ? {} : { isArchived: false }) },
      omit: OLD_IMAGE_LISTS,
      include: { products: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
      orderBy: { createdAt: 'desc' },
    }),

  findServiceById: (id: string, includeArchived = false) =>
    prisma.vendorService.findFirst({
      where: { id, ...(includeArchived ? {} : { isArchived: false }) },
      omit: OLD_IMAGE_LISTS,
      include: { products: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
    }),

  createService: (vendorSpaceId: string, userId: string, data: CreateVendorServiceDto, image?: VendorImage, db: Db = prisma) =>
    db.vendorService.create({
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        vendorSpaceId,
        name: data.name,
        category: data.category,
        description: data.description ?? null,
        operatingDays: data.operatingDays ?? null,
        operatingHours: data.operatingHours ?? null,
        isArchived: false,
        createdBy: userId,
        updatedBy: userId,
      },
    }),

  updateService: (id: string, userId: string, data: UpdateVendorServiceDto, image?: VendorImage, db: Db = prisma) =>
    db.vendorService.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.category !== undefined && { category: data.category }),
        ...(data.description !== undefined && { description: data.description ?? null }),
        ...(data.operatingDays !== undefined && { operatingDays: data.operatingDays ?? null }),
        ...(data.operatingHours !== undefined && { operatingHours: data.operatingHours ?? null }),
        updatedBy: userId,
      },
    }),

  archiveService: (id: string, userId: string, now: Date, db: Db = prisma) =>
    db.vendorService.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: { isArchived: true, archivedAt: now, updatedBy: userId },
    }),

  reactivateService: (id: string, userId: string) =>
    prisma.vendorService.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: { isArchived: false, archivedAt: null, updatedBy: userId },
    }),

  // ── Product ───────────────────────────────
  // Product has no tenantId of its own either — ownership is transitive
  // two hops up (vendorServiceId -> VendorService.vendorSpaceId ->
  // VendorSpace.tenantId), enforced in vendor.service.ts by gating
  // through getServiceById (which itself gates through getSpaceById).

  findAllProducts: async (vendorServiceId: string, includeArchived = false) => {
    const products = await prisma.product.findMany({
      where: { vendorServiceId, ...(includeArchived ? {} : { isArchived: false }) },
      omit: OLD_IMAGE_LISTS,
      orderBy: { createdAt: 'desc' },
    });
    return products.map(withPlainPrice);
  },

  findProductById: async (id: string, includeArchived = false) => {
    const product = await prisma.product.findFirst({
      where: { id, ...(includeArchived ? {} : { isArchived: false }) },
      omit: OLD_IMAGE_LISTS,
    });
    return product ? withPlainPrice(product) : null;
  },

  createProduct: async (vendorServiceId: string, userId: string, data: CreateProductDto, image?: VendorImage, db: Db = prisma) => {
    const product = await db.product.create({
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        vendorServiceId,
        name: data.name,
        description: data.description ?? null,
        price: data.price ?? null,
        currency: data.currency ?? 'ZAR',
        isAvailable: true,
        isArchived: false,
        createdBy: userId,
        updatedBy: userId,
      },
    });
    return withPlainPrice(product);
  },

  updateProduct: async (id: string, userId: string, data: UpdateProductDto, image?: VendorImage, db: Db = prisma) => {
    const product = await db.product.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: {
        ...imageData(image),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description ?? null }),
        ...(data.price !== undefined && { price: data.price ?? null }),
        ...(data.currency !== undefined && { currency: data.currency }),
        ...(data.isAvailable !== undefined && { isAvailable: data.isAvailable }),
        updatedBy: userId,
      },
    });
    return withPlainPrice(product);
  },

  archiveProduct: (id: string, userId: string, now: Date, db: Db = prisma) =>
    db.product.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: { isArchived: true, archivedAt: now, updatedBy: userId },
    }),

  reactivateProduct: (id: string, userId: string) =>
    prisma.product.update({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      data: { isArchived: false, archivedAt: null, updatedBy: userId },
    }),

  // ── Archived images (storage-retention.service.ts, rule 6) ─────────
  //
  //  What is due: spaces, services and products archived at or before the
  //  cutoff that still have an uploaded image (imagePublicId), on
  //  themselves or below them (a space's services and products go with
  //  it). Cleared by the purge, so each is found once. The purge requests
  //  every vendor file of the owner (requestVendorFiles), not only the one
  //  on the record.

  findArchivedWithImages: async (cutoff: Date, take: number) => {
    const hasImages = { imagePublicId: { not: null } };
    const archivedBy = { isArchived: true, archivedAt: { lte: cutoff } };
    const [spaces, services, products] = await Promise.all([
      prisma.vendorSpace.findMany({
        where: {
          ...archivedBy,
          OR: [hasImages, { vendorServices: { some: hasImages } }, { vendorServices: { some: { products: { some: hasImages } } } }],
        },
        select: { id: true, tenantId: true, archivedAt: true },
        orderBy: { id: 'asc' },
        take,
      }),
      prisma.vendorService.findMany({
        where: { ...archivedBy, OR: [hasImages, { products: { some: hasImages } }] },
        select: { id: true, archivedAt: true, vendorSpace: { select: { tenantId: true } } },
        orderBy: { id: 'asc' },
        take,
      }),
      prisma.product.findMany({
        where: { ...archivedBy, ...hasImages },
        select: { id: true, archivedAt: true, vendorService: { select: { vendorSpace: { select: { tenantId: true } } } } },
        orderBy: { id: 'asc' },
        take,
      }),
    ]);
    return { spaces, services, products };
  },

  // The purge's claim: the owner's images cleared, only while it is still
  // archived from the same moment (a restore, or a restore and a new
  // archive, since it was read is left alone). The row stays locked to the
  // end of the transaction, so a restore racing it waits. True when claimed.
  claimArchivedSpaceImages: async (tx: Tx, id: string, archivedAt: Date): Promise<boolean> => {
    const { count } = await tx.vendorSpace.updateMany({ where: { id, isArchived: true, archivedAt }, data: NO_IMAGE });
    if (count !== 1) return false;
    await tx.vendorService.updateMany({ where: { vendorSpaceId: id }, data: NO_IMAGE });
    await tx.product.updateMany({ where: { vendorService: { vendorSpaceId: id } }, data: NO_IMAGE });
    return true;
  },

  claimArchivedServiceImages: async (tx: Tx, id: string, archivedAt: Date): Promise<boolean> => {
    const { count } = await tx.vendorService.updateMany({ where: { id, isArchived: true, archivedAt }, data: NO_IMAGE });
    if (count !== 1) return false;
    await tx.product.updateMany({ where: { vendorServiceId: id }, data: NO_IMAGE });
    return true;
  },

  claimArchivedProductImages: async (tx: Tx, id: string, archivedAt: Date): Promise<boolean> =>
    (await tx.product.updateMany({ where: { id, isArchived: true, archivedAt }, data: NO_IMAGE })).count === 1,

  withTransaction: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => prisma.$transaction(fn, { maxWait: 10_000, timeout: 30_000 }),
};
