import { vendorRepository, type VendorSpaceState } from './vendor.repository.js';
import { userRepository } from '../user/user.repository.js';
import { eventService } from '../event/event.service.js';
import { assertVendorSpaceCreatable, assertVendorMarketplaceAccessible, assertEventVendorMarketplaceAccessible } from './vendor-tier-enforcement.util.js';
import { HttpError } from '../../shared/errors/http-error.js';
import {
  type CreateVendorSpaceDto,
  type UpdateVendorSpaceDto,
  type CreateVendorServiceDto,
  type UpdateVendorServiceDto,
  type CreateProductDto,
  type UpdateProductDto,
} from './vendor.types.js';
import { type PlatformRole } from '@prisma/client';
import { resolveTenantScope, isTenantScopeEmptyForList } from '../../shared/utils/tenant-scope.util.js';
import { assertNotInternalTenant } from '../tenant/internal-tenant.util.js';
import { vendorImagesService } from './vendor-images.service.js';
import { deriveVendorArea, parseListingSwitch, parseVendorArea, parseVendorWebsite } from './vendor-area.util.js';
import { userInviteService } from '../user/user-invite.service.js';
import { isUniqueViolationOfIndex } from '../../shared/utils/prisma-error.util.js';
import { discoverVendor, discoverVendors, type DiscoveryQuery } from './vendor-discovery.js';
import { parseServiceCategory } from './vendor-categories.js';
import { parseOperatingSchedule } from './vendor-service-schedule.util.js';

// Who is searching the marketplace: their role (a super admin searches while
// the vendors feature is off) and organisation (whose plan is checked).
export interface DiscoverySearcher {
  role: PlatformRole;
  tenantId: string | null;
}

// The space (and service) in the URL a service or product must belong to:
// /api/vendors/:vendorSpaceId/services/:serviceId/... A record of another
// space is the same 404 as one that doesn't exist, so a vendor admin linked
// to one space can't reach a sibling space's services and products through
// it (the vendor admin rule, 2026-12-14). Optional for internal callers.
export interface VendorRouteScope {
  vendorSpaceId: string;
  vendorServiceId?: string;
}

// The organisation a product's images are stored under: its space's (null
// for a platform-level space, which can't hold images).
const spaceTenantId = async (vendorSpaceId: string): Promise<string | null> =>
  (await vendorRepository.findSpaceRow(vendorSpaceId))?.tenantId ?? null;

// ─────────────────────────────────────────
//  VENDOR SERVICE
//
//  MANAGEMENT (space CRUD, service/product CRUD, user assignment) is
//  strictly tenant-scoped — every single-record method below gates
//  through a scoped lookup, exactly like every other module in this
//  codebase. DISCOVERY (searchVendors, getPublicVendor,
//  getNearbyVendorsForEvent, all through vendor-discovery.ts) is the
//  deliberate exception — see those methods for why.
//
//  VendorSpace.tenantId is nullable — a SUPER_ADMIN-managed vendor
//  space with no owning tenant is a real, distinct case (not an
//  oversight): nobody's tenant plan applies to it, and no TENANT_ADMIN
//  can manage it (their tenant-scoped lookups will never match a null
//  tenantId). Only SUPER_ADMIN can create, edit, or assign users to one.
//
//  DISCOVERY RESULTS are the public listing only (vendor-discovery.ts's
//  publicListingSelect): name, description, area, images, services and
//  products, an area (suburb and city) instead of the street address,
//  coordinates rounded to 2 places, and the email, phone number or website
//  only when the space switches it on. No user record or internal id beyond
//  the listing's own (Levy, 2026-12-14, replacing the earlier decision that
//  discovery carried the vendor's email and phone number).
// ─────────────────────────────────────────
// The public listing fields of a space's create or update (Levy,
// 2026-12-14): the area (blank or absent: derived from the address; on an
// update, re-derived when the address changes and the space has none yet),
// the contact switches, and the website (parseVendorWebsite, 2026-12-15).
// Anything not sent is left out.
const listingFields = (
  data: { area?: unknown; address?: string; website?: unknown; showEmail?: unknown; showPhone?: unknown; showWebsite?: unknown },
  current?: { area: string | null; address: string | null }
) => {
  const typed = parseVendorArea(data.area);
  let area: string | null | undefined;
  if (current === undefined) {
    area = typed ?? deriveVendorArea(data.address);
  } else if (typed !== undefined) {
    area = typed ?? deriveVendorArea(data.address ?? current.address);
  } else if (data.address !== undefined && !current.area) {
    area = deriveVendorArea(data.address);
  }
  const showEmail = parseListingSwitch(data.showEmail, 'showEmail');
  const showPhone = parseListingSwitch(data.showPhone, 'showPhone');
  const showWebsite = parseListingSwitch(data.showWebsite, 'showWebsite');
  const website = parseVendorWebsite(data.website);
  return {
    ...(area !== undefined && { area }),
    ...(website !== undefined && { website }),
    ...(showEmail !== undefined && { showEmail }),
    ...(showPhone !== undefined && { showPhone }),
    ...(showWebsite !== undefined && { showWebsite }),
  };
};

// The body without its raw listing fields (only the checked ones are written).
const withoutListingFields = <T extends { area?: unknown; website?: unknown; showEmail?: unknown; showPhone?: unknown; showWebsite?: unknown }>(data: T) => {
  const { area: _area, website: _site, showEmail: _email, showPhone: _phone, showWebsite: _website, ...rest } = data;
  return rest;
};

// A service's body without any image field (Ticket 16, Round 11: a service
// takes no picture; they are ignored like unknown keys, never refused).
const withoutServiceImage = <T extends object>(body: T) => {
  const { imageUrl: _u, imagePublicId: _p, imageUrls: _us, imagePublicIds: _ps, ...rest } = body as T & {
    imageUrl?: unknown;
    imagePublicId?: unknown;
    imageUrls?: unknown;
    imagePublicIds?: unknown;
  };
  return rest;
};

// A product's body without its gallery and the old image fields (written
// only through planProductImages and applyProductImages).
const withoutProductImages = <T extends object>(body: T) => {
  const { images: _i, imageUrl: _u, imagePublicId: _p, imageUrls: _us, imagePublicIds: _ps, ...rest } = body as T & {
    images?: unknown;
    imageUrl?: unknown;
    imagePublicId?: unknown;
    imageUrls?: unknown;
    imagePublicIds?: unknown;
  };
  return rest;
};

export const vendorService = {

  // ── Vendor Space ──────────────────────────

  // NOTE — an EVENT_VENDOR managing a platform-level space (tenantId
  // null on both the space and the user, see the header comment) reaches
  // here with tenantId=null too. That is a real, reachable case, not
  // just a misconfigured admin — it used to fall through to `tenantId ??
  // undefined` and get every tenant's spaces back. It now gets an empty
  // list/404 from these two like anyone else without a tenant; their own
  // spaces are unaffected — those come from getMySpaces below (GET
  // /api/vendors/mine), scoped by VendorSpaceUser membership, not tenantId.
  // A vendor admin gets only the spaces they are linked to in their own
  // organisation (the vendor admin rule, vendor.repository.ts), not every
  // space of it.
  // state: the list's filter (Ticket 16; vendor.repository.ts's
  // vendorSpaceStateWhere), ACTIVE (not archived) by default.
  getAllSpaces: (requestingRole: PlatformRole, tenantId: string | null, state: VendorSpaceState = 'ACTIVE', userId?: string) => {
    if (requestingRole === 'SUPER_ADMIN') return vendorRepository.findAllSpaces(undefined, state);
    if (requestingRole === 'EVENT_VENDOR') {
      return userId ? vendorRepository.findSpacesForUser({ id: userId, tenantId }, state) : Promise.resolve([]);
    }
    if (isTenantScopeEmptyForList(requestingRole, tenantId)) return Promise.resolve([]);
    return vendorRepository.findAllSpaces(tenantId ?? undefined, state);
  },

  // includeArchived is never true here today: every caller relies on the
  // default so an archived space stays a 404, cross-tenant access included
  // (a tenant sees its archived spaces only in the list; a super admin
  // restores one through vendor-admin.service.ts).
  //
  // Unchanged for every role, including EVENT_VENDOR — this is the
  // shared gate every write and every service/product lookup below
  // still goes through. An EVENT_VENDOR reading THEIR OWN space by
  // membership (not tenantId) is handled by getSpaceForViewer below
  // instead, deliberately kept separate so this function's existing
  // callers (createService, updateSpace, ...) can't regress.
  getSpaceById: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    const scope = resolveTenantScope(requestingRole, tenantId, 'Vendor space not found');
    const space = await vendorRepository.findSpaceById(id, includeArchived, scope);

    if (!space) throw new HttpError(404, 'Vendor space not found');
    return space;
  },

  // READ, single-record — used ONLY by GET /api/vendors/:id. SUPER_ADMIN/
  // TENANT_ADMIN/EVENT_ADMIN behave EXACTLY as getSpaceById above (this
  // just delegates). EVENT_VENDOR is the one case that differs: their
  // scope is VendorSpaceUser membership, not tenantId, which is what lets
  // a platform-level vendor (tenantId null on both the user and a
  // SUPER_ADMIN-managed space — see this file's header comment) read
  // their own space, while any space they are NOT a member of — including
  // one merely sharing their tenantId — still 404s. Archived spaces 404
  // for them too, same as every other role. Kept as its own method
  // (rather than changing getSpaceById itself) so getServiceById/
  // createService/updateSpace/... — every OTHER caller of getSpaceById —
  // are untouched; membership-based reads for services/products are not
  // part of this fix.
  getSpaceForViewer: async (id: string, requestingRole: PlatformRole, tenantId: string | null, userId: string) => {
    if (requestingRole !== 'EVENT_VENDOR') {
      return vendorService.getSpaceById(id, requestingRole, tenantId);
    }
    // The vendor admin rule: linked, in their own organisation, not archived.
    const allowed = await vendorRepository.findSpaceForVendorAdmin(id, { id: userId, tenantId });
    const space = allowed ? await vendorRepository.findSpaceById(id, false) : null;
    if (!space) throw new HttpError(404, 'Vendor space not found');
    return space;
  },

  // ─────────────────────────────────────────
  //  DISCOVERY — deliberately CROSS-TENANT, through the one engine
  //  (vendor-discovery.ts, Ticket 16 Round 6): what may be FOUND, the
  //  query, the order and the listing are all there. What these add is
  //  who may SEARCH: the searcher's organisation's plan has the
  //  marketplace (a super admin, or no organisation, always may), or for
  //  an event's search, the event's plan (the Event Pass exception).
  //
  //  This is the marketplace: an organiser searching "vendors near my
  //  venue" must see every tenant's vendors, not their own tenant's
  //  alone. No tenantId of the searcher is threaded into the search.
  // ─────────────────────────────────────────

  // GET /api/vendors/nearby?latitude&longitude, and GET /api/vendors/browse
  // (with or without a location): the same engine, the same gate, so the
  // same inputs give the same results.
  searchVendors: async (query: DiscoveryQuery, searcher: DiscoverySearcher) => {
    await assertVendorMarketplaceAccessible(searcher.tenantId);
    return discoverVendors(query, { ignoreFeatureFlag: searcher.role === 'SUPER_ADMIN' });
  },

  // ─────────────────────────────────────────
  //  ONE PUBLIC PROFILE — a vendor's page opened by direct link. The same
  //  gate as search and the same engine, for one space (with a distance
  //  when a location is sent). Not findable, or no such space: 404.
  // ─────────────────────────────────────────
  getPublicVendor: async (id: string, searcher: DiscoverySearcher, location?: { latitude: number; longitude: number }) => {
    await assertVendorMarketplaceAccessible(searcher.tenantId);
    const space = await discoverVendor(id, location, { ignoreFeatureFlag: searcher.role === 'SUPER_ADMIN' });
    if (!space) throw new HttpError(404, 'Vendor space not found');
    return space;
  },

  // ─────────────────────────────────────────
  //  EVENT-SCOPED DISCOVERY — the subtle one.
  //
  //  The EVENT is resolved through the normal tenant-scoped path
  //  (eventService.getById — 404s on a cross-tenant eventId, same as
  //  every other event-scoped read), but the SEARCH performed once its
  //  coordinates are known is NOT tenant-scoped — same marketplace
  //  reasoning as findNearbyVendors above. Only the "which event am I
  //  allowed to look up" question is tenant-scoped; "which vendors can
  //  it see" deliberately is not.
  // ─────────────────────────────────────────
  // query: the rest of the search (q, categories, radius, paging); its
  // location is the event's.
  getNearbyVendorsForEvent: async (
    eventId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    query: DiscoveryQuery = {}
  ) => {
    // Fetched FIRST (unlike findNearbyVendors/getBrowseVendors above,
    // which have no event to fetch) — the gate below is EVENT-scoped
    // (Event Pass batch: "uses the event's own coordinates"), so it
    // needs the event's pass/day fields, not just the tenant.
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    await assertEventVendorMarketplaceAccessible(event);

    // The venue belongs to each event day now; the event-level columns are
    // retired. "Near the event" means near its FIRST day's venue (days
    // arrive ordered by date from eventRepository.findById) — the same
    // venue an organiser list shows. Coordinates are already plain numbers
    // (withPlainCoordinates converts eventDays too).
    const firstDay = event.eventDays[0];
    // An online first day has no place to be near (event-day-venue.util.ts).
    if (firstDay?.locationType === 'ONLINE') {
      throw new HttpError(422, "This event's first day is online, so there's no venue to find vendors near.");
    }
    if (!firstDay || firstDay.latitude === null || firstDay.longitude === null) {
      throw new HttpError(
        422,
        "This event's first day doesn't have a located venue yet. Search for and select the day's address before looking for nearby vendors."
      );
    }
    const { latitude, longitude } = firstDay;

    return discoverVendors({ ...query, location: { latitude, longitude } }, { ignoreFeatureFlag: requestingRole === 'SUPER_ADMIN' });
  },

  createSpace: async (
    userId: string,
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    data: CreateVendorSpaceDto
  ) => {
    // TENANT_ADMIN: tenantId is forced to the requester's own tenant —
    // data.tenantId is never read on this path (mirrors userService.create's
    // exact reasoning: a client-supplied tenantId here would let a
    // Tenant Admin create a space for another tenant). SUPER_ADMIN may
    // specify any tenantId, or omit it for a platform-level space.
    if (requestingRole !== 'SUPER_ADMIN' && !requestingTenantId) {
      throw new HttpError(400, 'User has no associated tenant');
    }
    const resolvedTenantId = requestingRole === 'SUPER_ADMIN' ? (data.tenantId ?? null) : requestingTenantId;

    // Never the internal organisation's: discovery would show it to tenants.
    await assertNotInternalTenant(resolvedTenantId);
    const listing = listingFields(data);
    // Refused before any image is measured; checked again below, under the
    // lock, where it counts.
    await assertVendorSpaceCreatable(resolvedTenantId);

    // The listing's image: accepted first, outside the transaction (Cloudinary).
    const change = await vendorImagesService.planImage(data, { kind: 'VENDOR_SPACE', tenantId: resolvedTenantId, vendorSpaceId: null }, null);
    const now = new Date();

    // Under the organisation's vendor-space lock, as restoring takes it, so
    // a create and a restore (or two creates) at once can't both pass a
    // limit only one fits.
    return vendorRepository.withTransaction(async (tx) => {
      if (resolvedTenantId) {
        await vendorRepository.lockVendorSpaces(tx, resolvedTenantId);
        await assertVendorSpaceCreatable(resolvedTenantId, tx);
      }
      const space = await vendorRepository.createSpace(
        userId,
        { ...withoutListingFields(data), ...listing, ...(resolvedTenantId !== null && { tenantId: resolvedTenantId }) },
        change?.image,
        tx
      );
      if (change) await vendorImagesService.applyImage(tx, change, 'VENDOR_SPACE', resolvedTenantId, { vendorSpaceId: space.id }, now);
      return space;
    });
  },

  updateSpace: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateVendorSpaceDto) => {
    const current = await vendorService.getSpaceById(id, requestingRole, tenantId); // throws 404 if wrong tenant
    const fields = { ...withoutListingFields(data), ...listingFields(data, current) };
    const change = await vendorImagesService.planImage(data, { kind: 'VENDOR_SPACE', tenantId: current.tenantId, vendorSpaceId: id }, current);
    if (!change) return vendorRepository.updateSpace(id, userId, fields);
    return vendorRepository.withTransaction(async (tx) => {
      const space = await vendorRepository.updateSpace(id, userId, fields, change.image, tx);
      await vendorImagesService.applyImage(tx, change, 'VENDOR_SPACE', current.tenantId, { vendorSpaceId: id });
      return space;
    });
  },

  // Archived, with archivedAt: its images go 30 days later (storage
  // retention, rule 6) unless it is restored first; its unsaved uploads go
  // now. No email and no notification (Ticket 16): an organisation that
  // wants it back asks support, and a super admin restores it
  // (vendor-admin.service.ts).
  archiveSpace: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    await vendorService.getSpaceById(id, requestingRole, tenantId);
    const now = new Date();
    return vendorRepository.withTransaction(async (tx) => {
      const space = await vendorRepository.archiveSpace(id, userId, now, tx);
      await vendorImagesService.requestUnsavedForArchive(tx, { vendorSpaceId: id }, now);
      return space;
    });
  },

  // ── Vendor User Assignment (VendorSpaceUser join table) ───────────
  //
  //  Many-to-many, deliberately unrestricted in both directions: one
  //  vendor user across several spaces (the reason for this migration —
  //  a person may run more than one vendor business), and several users
  //  on one space (not explicitly asked for, but falls out of a join
  //  table and is plausible — a vendor business with multiple staff).
  //  No concrete reason found to cap either side, so neither is capped.

  assignVendorUser: async (
    vendorSpaceId: string,
    actingUserId: string,
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    targetUserId: string
  ) => {
    // 404s if the space belongs to a different tenant than the caller.
    const space = await vendorService.getSpaceById(vendorSpaceId, requestingRole, requestingTenantId);

    const user = await userRepository.findById(targetUserId);
    if (!user) throw new HttpError(404, 'User not found');
    if (user.role !== 'EVENT_VENDOR') {
      throw new HttpError(400, 'User must have EVENT_VENDOR role to be assigned to a vendor space');
    }

    // Cross-tenant guard: a vendor space owned by tenant A must only
    // ever get users from tenant A assigned to it. Reported as the SAME
    // 404 as a genuinely nonexistent user, per STEERING's cross-tenant
    // rule — confirming a real user exists in a different tenant is
    // itself a leak. Skipped when the space has no tenant (a
    // SUPER_ADMIN-managed, platform-level space) — nothing to match.
    if (space.tenantId !== null && user.tenantId !== space.tenantId) {
      throw new HttpError(404, 'User not found');
    }

    const existing = await vendorRepository.findMembership(vendorSpaceId, targetUserId);
    if (existing) {
      throw new HttpError(409, 'This user is already assigned to this vendor space');
    }

    // A link is not a seat (seat-tier-enforcement.util.ts counts the person,
    // once): no seat check here. Two assigns at once: the unique link stops
    // the second, the same 409.
    try {
      return await vendorRepository.assignVendorUser(vendorSpaceId, targetUserId, actingUserId);
    } catch (err) {
      if (isUniqueViolationOfIndex(err, 'VendorSpaceUser_vendorSpaceId_userId_key')) throw new HttpError(409, 'This user is already assigned to this vendor space');
      throw err;
    }
  },

  // GET /api/vendors/:vendorSpaceId/users: the space's vendor admins (each
  // with ACTIVE or SUSPENDED) and the open invitations naming it (PENDING
  // or EXPIRED, as the team list shows them). Tenant admins of the space's
  // organisation and super admins (the route); a platform-level space has
  // no invitations.
  listVendorAdmins: async (vendorSpaceId: string, requestingRole: PlatformRole, requestingTenantId: string | null) => {
    const space = await vendorService.getSpaceById(vendorSpaceId, requestingRole, requestingTenantId);
    const [links, invitations] = await Promise.all([
      vendorRepository.findMembersOfSpace(vendorSpaceId),
      space.tenantId ? userInviteService.listForVendorSpace(space.tenantId, vendorSpaceId) : Promise.resolve([]),
    ]);
    return {
      members: links.map((link) => ({
        id: link.user.id,
        username: link.user.username,
        email: link.user.email,
        role: link.user.role,
        status: link.user.isActive && !link.user.isArchived ? ('ACTIVE' as const) : ('SUSPENDED' as const),
        linkedAt: link.createdAt,
      })),
      invitations,
    };
  },

  unassignVendorUser: async (
    vendorSpaceId: string,
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    targetUserId: string
  ) => {
    // Same two checks as assign, in the same order — unassign must not
    // reintroduce the hole the single-FK version was fixed for either.
    const space = await vendorService.getSpaceById(vendorSpaceId, requestingRole, requestingTenantId);

    const user = await userRepository.findById(targetUserId);
    if (!user) throw new HttpError(404, 'User not found');
    if (space.tenantId !== null && user.tenantId !== space.tenantId) {
      throw new HttpError(404, 'User not found');
    }

    const existing = await vendorRepository.findMembership(vendorSpaceId, targetUserId);
    if (!existing) {
      throw new HttpError(404, 'This user is not assigned to this vendor space');
    }

    return vendorRepository.unassignVendorUser(vendorSpaceId, targetUserId);
  },

  // Self-service: "which spaces do I personally manage": the vendor admin
  // rule (linked, in their own organisation). Assign already refuses a
  // link across organisations; the rule holds even if one existed.
  getMySpaces: (userId: string, tenantId: string | null) => vendorRepository.findSpacesForUser({ id: userId, tenantId }),

  // ── Vendor Service ────────────────────────
  // VendorService has no tenantId of its own — ownership is transitive
  // through vendorSpaceId. Every method gates through getSpaceById
  // first, exactly like event-day/guest/invite gate through
  // eventService.getById.

  getAllServices: async (vendorSpaceId: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    await vendorService.getSpaceById(vendorSpaceId, requestingRole, tenantId); // throws 404 if wrong tenant
    return vendorRepository.findAllServices(vendorSpaceId, includeArchived);
  },

  getServiceById: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false, scope?: VendorRouteScope) => {
    const service = await vendorRepository.findServiceById(id, includeArchived);
    if (!service) throw new HttpError(404, 'Vendor service not found');
    // Held to the URL's space (VendorRouteScope): another space's service is
    // the same 404.
    if (scope && service.vendorSpaceId !== scope.vendorSpaceId) throw new HttpError(404, 'Vendor service not found');
    // Ownership gate via the parent space — throws 404 if it belongs to
    // a different tenant, indistinguishable from the service not
    // existing. Deliberately uses the DEFAULT (non-archived-required)
    // lookup even when includeArchived is true for the service itself —
    // same precedent as invite.service.ts's reactivate: a child can't be
    // restored while its parent is still archived; restore the parent
    // first.
    await vendorService.getSpaceById(service.vendorSpaceId, requestingRole, tenantId);
    return service;
  },

  // The category: one of VendorCategory, else 422 (Ticket 16, Round 6; it
  // used to reach Prisma and fail as a 500). Required on create.
  // The hours (operatingSchedule, Ticket 16 Round 8): checked and sorted by
  // parseOperatingSchedule, else 422; optional (left out: none set). The old
  // operatingDays and operatingHours are ignored (the repository never
  // writes them). No image (Ticket 16, Round 11): imageUrl, imagePublicId
  // and the old lists are ignored like unknown keys.
  createService: async (vendorSpaceId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: CreateVendorServiceDto) => {
    await vendorService.getSpaceById(vendorSpaceId, requestingRole, tenantId);
    const { operatingSchedule: rawSchedule, ...rest } = withoutServiceImage(body);
    const schedule = parseOperatingSchedule(rawSchedule);
    const data = { ...rest, category: parseServiceCategory(body.category, true), ...(schedule !== undefined && { operatingSchedule: schedule }) };
    return vendorRepository.createService(vendorSpaceId, userId, data);
  },

  updateService: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: UpdateVendorServiceDto, scope?: VendorRouteScope) => {
    await vendorService.getServiceById(id, requestingRole, tenantId, false, scope);
    const category = parseServiceCategory(body.category, false);
    // null clears the hours; left out keeps them.
    const { operatingSchedule: rawSchedule, ...rest } = withoutServiceImage(body);
    const schedule = parseOperatingSchedule(rawSchedule);
    const data = { ...rest, ...(category !== undefined && { category }), ...(schedule !== undefined && { operatingSchedule: schedule }) };
    return vendorRepository.updateService(id, userId, data);
  },

  // As a space's archive: archivedAt starts its images' (and its products')
  // 30 days; its unsaved uploads go now.
  archiveService: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, scope?: VendorRouteScope) => {
    const service = await vendorService.getServiceById(id, requestingRole, tenantId, false, scope);
    const now = new Date();
    return vendorRepository.withTransaction(async (tx) => {
      const archived = await vendorRepository.archiveService(id, userId, now, tx);
      await vendorImagesService.requestUnsavedForArchive(tx, { vendorSpaceId: service.vendorSpaceId, vendorServiceId: id }, now);
      return archived;
    });
  },

  reactivateService: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, scope?: VendorRouteScope) => {
    await vendorService.getServiceById(id, requestingRole, tenantId, true, scope);
    await vendorRepository.reactivateService(id, userId);
    return vendorService.getServiceById(id, requestingRole, tenantId, true, scope);
  },

  // ── Product ───────────────────────────────
  // Product has no tenantId either — ownership is transitive two hops
  // up (vendorServiceId -> VendorService.vendorSpaceId ->
  // VendorSpace.tenantId), enforced by gating through getServiceById,
  // which itself cascades into getSpaceById.

  getAllProducts: async (vendorServiceId: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false, scope?: VendorRouteScope) => {
    await vendorService.getServiceById(vendorServiceId, requestingRole, tenantId, false, scope);
    return vendorRepository.findAllProducts(vendorServiceId, includeArchived);
  },

  getProductById: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false, scope?: VendorRouteScope) => {
    const product = await vendorRepository.findProductById(id, includeArchived);
    if (!product) throw new HttpError(404, 'Product not found');
    // Held to the URL's service (and, through it, the URL's space).
    if (scope?.vendorServiceId && product.vendorServiceId !== scope.vendorServiceId) throw new HttpError(404, 'Product not found');
    await vendorService.getServiceById(product.vendorServiceId, requestingRole, tenantId, false, scope);
    return product;
  },

  // A product's gallery (Ticket 16, Round 11): images, the whole ordered
  // list, only from our uploader (planProductImages); left out on an update
  // keeps it. The old single imageUrl and imagePublicId are refused (422).
  // The answer is the product with its gallery (images, coverImageUrl).
  createProduct: async (vendorServiceId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: CreateProductDto, scope?: VendorRouteScope) => {
    const service = await vendorService.getServiceById(vendorServiceId, requestingRole, tenantId, false, scope);
    const ownerTenantId = await spaceTenantId(service.vendorSpaceId);
    const change = await vendorImagesService.planProductImages(
      body,
      { tenantId: ownerTenantId, vendorSpaceId: service.vendorSpaceId, vendorServiceId, productId: null },
      []
    );
    const data = withoutProductImages(body);
    return vendorRepository.withTransaction(async (tx) => {
      const product = await vendorRepository.createProduct(vendorServiceId, userId, data, tx);
      if (change) {
        await vendorImagesService.applyProductImages(tx, change, ownerTenantId, { vendorSpaceId: service.vendorSpaceId, vendorServiceId, productId: product.id });
      }
      return (await vendorRepository.findProductById(product.id, true, tx))!;
    });
  },

  updateProduct: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: UpdateProductDto, scope?: VendorRouteScope) => {
    const current = await vendorService.getProductById(id, requestingRole, tenantId, false, scope);
    const service = await vendorService.getServiceById(current.vendorServiceId, requestingRole, tenantId, false, scope);
    const ownerTenantId = await spaceTenantId(service.vendorSpaceId);
    const owner = { vendorSpaceId: service.vendorSpaceId, vendorServiceId: current.vendorServiceId, productId: id };
    const change = await vendorImagesService.planProductImages(body, { tenantId: ownerTenantId, ...owner }, await vendorRepository.findProductImageRows(id));
    const data = withoutProductImages(body);
    return vendorRepository.withTransaction(async (tx) => {
      await vendorRepository.updateProduct(id, userId, data, tx);
      if (change) await vendorImagesService.applyProductImages(tx, change, ownerTenantId, owner);
      return (await vendorRepository.findProductById(id, true, tx))!;
    });
  },

  archiveProduct: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, scope?: VendorRouteScope) => {
    const product = await vendorService.getProductById(id, requestingRole, tenantId, false, scope);
    const service = await vendorService.getServiceById(product.vendorServiceId, requestingRole, tenantId, false, scope);
    const now = new Date();
    return vendorRepository.withTransaction(async (tx) => {
      const archived = await vendorRepository.archiveProduct(id, userId, now, tx);
      await vendorImagesService.requestUnsavedForArchive(tx, { vendorSpaceId: service.vendorSpaceId, productId: id }, now);
      return archived;
    });
  },

  reactivateProduct: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, scope?: VendorRouteScope) => {
    await vendorService.getProductById(id, requestingRole, tenantId, true, scope);
    await vendorRepository.reactivateProduct(id, userId);
    return vendorService.getProductById(id, requestingRole, tenantId, true, scope);
  },
};
