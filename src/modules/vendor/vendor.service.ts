import { vendorRepository } from './vendor.repository.js';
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
import { plansWithCapability } from '../subscription-tier-config/effective-plan.util.js';
import { assertNotInternalTenant } from '../tenant/internal-tenant.util.js';
import { vendorImagesService } from './vendor-images.service.js';
import { deriveVendorArea, parseListingSwitch, parseVendorArea, parseVendorWebsite } from './vendor-area.util.js';
import { userInviteService } from '../user/user-invite.service.js';
import { isUniqueViolationOfIndex } from '../../shared/utils/prisma-error.util.js';

// The space (and service) in the URL a service or product must belong to:
// /api/vendors/:vendorSpaceId/services/:serviceId/... A record of another
// space is the same 404 as one that doesn't exist, so a vendor admin linked
// to one space can't reach a sibling space's services and products through
// it (the vendor admin rule, 2026-12-14). Optional for internal callers.
export interface VendorRouteScope {
  vendorSpaceId: string;
  vendorServiceId?: string;
}

// The organisation a service's or product's images are stored under: its
// space's (null for a platform-level space, which can't hold images).
const spaceTenantId = async (vendorSpaceId: string): Promise<string | null> =>
  (await vendorRepository.findSpaceRow(vendorSpaceId))?.tenantId ?? null;

// The tiers whose vendor spaces rank first in discovery: a tier setting
// (vendorPriorityPlacement), read once per search.
const priorityPlans = () => plansWithCapability('vendorPriorityPlacement');

// ─────────────────────────────────────────
//  VENDOR SERVICE
//
//  MANAGEMENT (space CRUD, service/product CRUD, user assignment) is
//  strictly tenant-scoped — every single-record method below gates
//  through a scoped lookup, exactly like every other module in this
//  codebase. DISCOVERY (findNearbyVendors, getBrowseVendors,
//  getNearbyVendorsForEvent) is the deliberate exception — see those
//  methods for why.
//
//  VendorSpace.tenantId is nullable — a SUPER_ADMIN-managed vendor
//  space with no owning tenant is a real, distinct case (not an
//  oversight): nobody's tenant plan applies to it, and no TENANT_ADMIN
//  can manage it (their tenant-scoped lookups will never match a null
//  tenantId). Only SUPER_ADMIN can create, edit, or assign users to one.
//
//  DISCOVERY RESULTS are the public listing only (vendor.repository.ts's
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
  getAllSpaces: (requestingRole: PlatformRole, tenantId: string | null, includeArchived = false, userId?: string) => {
    if (requestingRole === 'SUPER_ADMIN') return vendorRepository.findAllSpaces(undefined, includeArchived);
    if (requestingRole === 'EVENT_VENDOR') {
      return userId ? vendorRepository.findSpacesForUser({ id: userId, tenantId }, includeArchived) : Promise.resolve([]);
    }
    if (isTenantScopeEmptyForList(requestingRole, tenantId)) return Promise.resolve([]);
    return vendorRepository.findAllSpaces(tenantId ?? undefined, includeArchived);
  },

  // includeArchived is true only for the restore flow below (and a
  // tenant admin explicitly browsing their own archived spaces via
  // getAllSpaces) — every other call site relies on the default so an
  // archived space stays a 404, cross-tenant-access included.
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
  //  DISCOVERY — deliberately CROSS-TENANT.
  //
  //  This is the marketplace: an organiser searching "vendors near my
  //  venue" must see every tenant's vendors, not their own tenant's
  //  alone (which would usually be zero or a handful and defeat the
  //  point of a marketplace). No tenantId is threaded into this call at
  //  all — see vendor.repository.ts's findSpacesNearLocation for the
  //  query itself and its own comment.
  // ─────────────────────────────────────────
  findNearbyVendors: async (latitude: number, longitude: number, requestingTenantId: string | null, radiusKm?: number) => {
    // Gate on the SEARCHING tenant's plan, not a target being created —
    // a FREE tenant is blocked from the marketplace both as a vendor
    // (assertVendorSpaceCreatable) and as a searcher (here).
    await assertVendorMarketplaceAccessible(requestingTenantId);
    return vendorRepository.findSpacesNearLocation(latitude, longitude, await priorityPlans(), radiusKm);
  },

  // ─────────────────────────────────────────
  //  GENERAL BROWSE — the third discovery surface. Cross-tenant, same
  //  gate as findNearbyVendors, but no location filter at all — "show
  //  me the whole marketplace." isPriority is present here too, same as
  //  the other two; a vendor being priority in nearby search but not in
  //  browse (or vice versa) would be worse than no priority feature at
  //  all.
  // ─────────────────────────────────────────
  getBrowseVendors: async (requestingTenantId: string | null) => {
    await assertVendorMarketplaceAccessible(requestingTenantId);
    return vendorRepository.findSpacesForBrowse(await priorityPlans());
  },

  // ─────────────────────────────────────────
  //  ONE PUBLIC PROFILE — a vendor's page opened by direct link. Cross-
  //  tenant, the same gate as search (the caller's organisation's plan has
  //  the marketplace), the same public listing. An archived or inactive
  //  space, or no such space, is the same 404.
  // ─────────────────────────────────────────
  getPublicVendor: async (id: string, requestingTenantId: string | null) => {
    await assertVendorMarketplaceAccessible(requestingTenantId);
    const space = await vendorRepository.findPublicSpaceById(id, await priorityPlans());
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
  getNearbyVendorsForEvent: async (
    eventId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    radiusKm?: number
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

    return vendorRepository.findSpacesNearLocation(latitude, longitude, await priorityPlans(), radiusKm);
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

    // Listing images: accepted first, outside the transaction (Cloudinary).
    const images = await vendorImagesService.planImages(data, { kind: 'VENDOR_SPACE', tenantId: resolvedTenantId, vendorSpaceId: null }, null);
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
        images?.images,
        tx
      );
      if (images) await vendorImagesService.applyImages(tx, images, 'VENDOR_SPACE', resolvedTenantId, { vendorSpaceId: space.id }, now);
      return space;
    });
  },

  updateSpace: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateVendorSpaceDto) => {
    const current = await vendorService.getSpaceById(id, requestingRole, tenantId); // throws 404 if wrong tenant
    const fields = { ...withoutListingFields(data), ...listingFields(data, current) };
    const images = await vendorImagesService.planImages(data, { kind: 'VENDOR_SPACE', tenantId: current.tenantId, vendorSpaceId: id }, current);
    if (!images) return vendorRepository.updateSpace(id, userId, fields);
    return vendorRepository.withTransaction(async (tx) => {
      const space = await vendorRepository.updateSpace(id, userId, fields, images.images, tx);
      await vendorImagesService.applyImages(tx, images, 'VENDOR_SPACE', current.tenantId, { vendorSpaceId: id });
      return space;
    });
  },

  // Archived, with archivedAt: its images go 30 days later (storage
  // retention, rule 6) unless it is restored first; its unsaved uploads go
  // now. Restoring is a request a super admin decides, or a super admin's
  // own restore (vendor-restore.service.ts).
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

  createService: async (vendorSpaceId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: CreateVendorServiceDto) => {
    const space = await vendorService.getSpaceById(vendorSpaceId, requestingRole, tenantId);
    const images = await vendorImagesService.planImages(data, { kind: 'VENDOR_SERVICE', tenantId: space.tenantId, vendorSpaceId, vendorServiceId: null }, null);
    if (!images) return vendorRepository.createService(vendorSpaceId, userId, data);
    return vendorRepository.withTransaction(async (tx) => {
      const service = await vendorRepository.createService(vendorSpaceId, userId, data, images.images, tx);
      await vendorImagesService.applyImages(tx, images, 'VENDOR_SERVICE', space.tenantId, { vendorSpaceId, vendorServiceId: service.id });
      return service;
    });
  },

  updateService: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateVendorServiceDto, scope?: VendorRouteScope) => {
    const current = await vendorService.getServiceById(id, requestingRole, tenantId, false, scope);
    const ownerTenantId = await spaceTenantId(current.vendorSpaceId);
    const images = await vendorImagesService.planImages(
      data,
      { kind: 'VENDOR_SERVICE', tenantId: ownerTenantId, vendorSpaceId: current.vendorSpaceId, vendorServiceId: id },
      current
    );
    if (!images) return vendorRepository.updateService(id, userId, data);
    return vendorRepository.withTransaction(async (tx) => {
      const service = await vendorRepository.updateService(id, userId, data, images.images, tx);
      await vendorImagesService.applyImages(tx, images, 'VENDOR_SERVICE', ownerTenantId, { vendorSpaceId: current.vendorSpaceId, vendorServiceId: id });
      return service;
    });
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

  // A product's images come only from our uploader (imageUrls with their
  // imagePublicIds); a bare list of links is no longer saved.
  createProduct: async (vendorServiceId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: CreateProductDto, scope?: VendorRouteScope) => {
    const service = await vendorService.getServiceById(vendorServiceId, requestingRole, tenantId, false, scope);
    const ownerTenantId = await spaceTenantId(service.vendorSpaceId);
    const images = await vendorImagesService.planImages(
      data,
      { kind: 'VENDOR_PRODUCT', tenantId: ownerTenantId, vendorSpaceId: service.vendorSpaceId, vendorServiceId, productId: null },
      null
    );
    if (!images) return vendorRepository.createProduct(vendorServiceId, userId, data);
    return vendorRepository.withTransaction(async (tx) => {
      const product = await vendorRepository.createProduct(vendorServiceId, userId, data, images.images, tx);
      await vendorImagesService.applyImages(tx, images, 'VENDOR_PRODUCT', ownerTenantId, { vendorSpaceId: service.vendorSpaceId, vendorServiceId, productId: product.id });
      return product;
    });
  },

  updateProduct: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateProductDto, scope?: VendorRouteScope) => {
    const current = await vendorService.getProductById(id, requestingRole, tenantId, false, scope);
    const service = await vendorService.getServiceById(current.vendorServiceId, requestingRole, tenantId, false, scope);
    const ownerTenantId = await spaceTenantId(service.vendorSpaceId);
    const owner = { vendorSpaceId: service.vendorSpaceId, vendorServiceId: current.vendorServiceId, productId: id };
    const images = await vendorImagesService.planImages(data, { kind: 'VENDOR_PRODUCT', tenantId: ownerTenantId, ...owner }, current);
    if (!images) return vendorRepository.updateProduct(id, userId, data);
    return vendorRepository.withTransaction(async (tx) => {
      const product = await vendorRepository.updateProduct(id, userId, data, images.images, tx);
      await vendorImagesService.applyImages(tx, images, 'VENDOR_PRODUCT', ownerTenantId, owner);
      return product;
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
