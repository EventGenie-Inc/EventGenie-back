import prisma from '../../shared/prisma/prisma.client.js';
import { Prisma } from '@prisma/client';
import { type OperatingSchedule } from './vendor-service-schedule.util.js';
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

// A service's old free-text hours (operatingDays, operatingHours; replaced
// by operatingSchedule in Ticket 16, Round 8) and its old image lists: left
// out of every service read, so no response carries them. Their columns
// stay until the later clean-up drops them.
export const OLD_SERVICE_FIELDS = { ...OLD_IMAGE_LISTS, operatingDays: true, operatingHours: true } as const;

// The hours a save writes: left out when not sent (kept, or none on a
// create), SQL NULL when cleared, else the checked list
// (parseOperatingSchedule, vendor-service-schedule.util.ts).
const scheduleData = (schedule: OperatingSchedule | null | undefined) =>
  schedule === undefined ? {} : { operatingSchedule: schedule === null ? Prisma.DbNull : (schedule as unknown as Prisma.InputJsonArray) };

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
        vendorServices: { where: { isArchived: false }, omit: OLD_SERVICE_FIELDS },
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
          omit: OLD_SERVICE_FIELDS,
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

  // DISCOVERY (nearby, browse, one public profile) is vendor-discovery.ts's
  // one query since Ticket 16, Round 6, with the public listing's allowlist.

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

  // The team list's vendor spaces (GET /api/users, Ticket 16 Round 8): each
  // vendor admin's links to this organisation's own spaces (the vendor
  // admin rule's half that a list can check), archived spaces included as
  // an event admin's archived events are, oldest link first. The caller
  // keeps only EVENT_VENDOR members' rows.
  findSpaceLinksForTenant: (tenantId: string) =>
    prisma.vendorSpaceUser.findMany({
      where: { vendorSpace: { tenantId }, user: { tenantId } },
      select: { userId: true, vendorSpace: { select: { id: true, name: true, isArchived: true } } },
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
      include: { vendorServices: { where: { isArchived: false }, omit: OLD_SERVICE_FIELDS } },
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
      omit: OLD_SERVICE_FIELDS,
      include: { products: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
      orderBy: { createdAt: 'desc' },
    }),

  findServiceById: (id: string, includeArchived = false) =>
    prisma.vendorService.findFirst({
      where: { id, ...(includeArchived ? {} : { isArchived: false }) },
      omit: OLD_SERVICE_FIELDS,
      include: { products: { where: { isArchived: false }, omit: OLD_IMAGE_LISTS } },
    }),

  createService: (vendorSpaceId: string, userId: string, data: CreateVendorServiceDto, image?: VendorImage, db: Db = prisma) =>
    db.vendorService.create({
      omit: OLD_SERVICE_FIELDS,
      data: {
        ...imageData(image),
        vendorSpaceId,
        name: data.name,
        category: data.category,
        description: data.description ?? null,
        ...scheduleData(data.operatingSchedule),
        isArchived: false,
        createdBy: userId,
        updatedBy: userId,
      },
    }),

  updateService: (id: string, userId: string, data: UpdateVendorServiceDto, image?: VendorImage, db: Db = prisma) =>
    db.vendorService.update({
      where: { id },
      omit: OLD_SERVICE_FIELDS,
      data: {
        ...imageData(image),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.category !== undefined && { category: data.category }),
        ...(data.description !== undefined && { description: data.description ?? null }),
        ...scheduleData(data.operatingSchedule),
        updatedBy: userId,
      },
    }),

  archiveService: (id: string, userId: string, now: Date, db: Db = prisma) =>
    db.vendorService.update({
      where: { id },
      omit: OLD_SERVICE_FIELDS,
      data: { isArchived: true, archivedAt: now, updatedBy: userId },
    }),

  reactivateService: (id: string, userId: string) =>
    prisma.vendorService.update({
      where: { id },
      omit: OLD_SERVICE_FIELDS,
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
