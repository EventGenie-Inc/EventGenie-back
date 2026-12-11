import { vendorRepository } from "./vendor.repository.js";
import { userRepository } from "../user/user.repository.js";
import { eventService } from "../event/event.service.js";
import {
  assertVendorSpaceCreatable,
  assertVendorMarketplaceAccessible,
  assertEventVendorMarketplaceAccessible,
} from "./vendor-tier-enforcement.util.js";
import { HttpError } from "../../shared/errors/http-error.js";
import {
  type CreateVendorSpaceDto,
  type UpdateVendorSpaceDto,
  type CreateVendorServiceDto,
  type UpdateVendorServiceDto,
  type CreateProductDto,
  type UpdateProductDto,
} from "./vendor.types.js";
import { type PlatformRole } from "@prisma/client";
import {
  resolveTenantScope,
  isTenantScopeEmptyForList,
} from "../../shared/utils/tenant-scope.util.js";
import { plansWithCapability } from "../subscription-tier-config/effective-plan.util.js";
import { assertNotInternalTenant } from "../tenant/internal-tenant.util.js";
import prisma from "../../shared/prisma/prisma.client.js";
import { vendorMediaService } from "./vendor-media.service.js";
import { adminAuditService } from "../admin-audit/admin-audit.service.js";
import { ADMIN_AUDIT_ACTIONS } from "../admin-audit/admin-audit.types.js";

// The tiers whose vendor spaces rank first in discovery: a tier setting
// (vendorPriorityPlacement), read once per search.
const priorityPlans = () => plansWithCapability("vendorPriorityPlacement");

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
//  DISCOVERY RESULTS deliberately include full vendor contact details
//  (email, phoneNumber) — recorded decision, not an oversight: without
//  in-app messaging there is no other way for an organiser to reach a
//  vendor they've found. Known, accepted tradeoff: any CELEBRATE/ELEVATE
//  tenant can retrieve every vendor's contact info across the platform
//  via these endpoints — a scrapeable directory. Revisit when in-app
//  messaging exists, or if discovery abuse appears. Do not "fix" this
//  by stripping fields here without re-raising it first.
// ─────────────────────────────────────────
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
  getAllSpaces: (
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    if (requestingRole === "SUPER_ADMIN")
      return vendorRepository.findAllSpaces(undefined, includeArchived);
    if (isTenantScopeEmptyForList(requestingRole, tenantId))
      return Promise.resolve([]);
    return vendorRepository.findAllSpaces(
      tenantId ?? undefined,
      includeArchived,
    );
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
  getSpaceById: async (
    id: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    const scope = resolveTenantScope(
      requestingRole,
      tenantId,
      "Vendor space not found",
    );
    const space = await vendorRepository.findSpaceById(
      id,
      includeArchived,
      scope,
    );

    if (!space) throw new HttpError(404, "Vendor space not found");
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
  getSpaceForViewer: async (
    id: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    userId: string,
  ) => {
    if (requestingRole !== "EVENT_VENDOR") {
      return vendorService.getSpaceById(id, requestingRole, tenantId);
    }
    const space = await vendorRepository.findSpaceById(id, false);
    const membership = space
      ? await vendorRepository.findMembership(id, userId)
      : null;
    if (!space || !membership)
      throw new HttpError(404, "Vendor space not found");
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
  findNearbyVendors: async (
    latitude: number,
    longitude: number,
    requestingTenantId: string | null,
    radiusKm?: number,
  ) => {
    // Gate on the SEARCHING tenant's plan, not a target being created —
    // a SPARK tenant is blocked from the marketplace both as a vendor
    // (assertVendorSpaceCreatable) and as a searcher (here).
    await assertVendorMarketplaceAccessible(requestingTenantId);
    return vendorRepository.findSpacesNearLocation(
      latitude,
      longitude,
      await priorityPlans(),
      radiusKm,
    );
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
    radiusKm?: number,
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
    if (firstDay?.locationType === "ONLINE") {
      throw new HttpError(
        422,
        "This event's first day is online, so there's no venue to find vendors near.",
      );
    }
    if (
      !firstDay ||
      firstDay.latitude === null ||
      firstDay.longitude === null
    ) {
      throw new HttpError(
        422,
        "This event's first day doesn't have a located venue yet. Search for and select the day's address before looking for nearby vendors.",
      );
    }
    const { latitude, longitude } = firstDay;

    return vendorRepository.findSpacesNearLocation(
      latitude,
      longitude,
      await priorityPlans(),
      radiusKm,
    );
  },

  createSpace: async (
    userId: string,
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    data: CreateVendorSpaceDto,
  ) => {
    // TENANT_ADMIN: tenantId is forced to the requester's own tenant —
    // data.tenantId is never read on this path (mirrors userService.create's
    // exact reasoning: a client-supplied tenantId here would let a
    // Tenant Admin create a space for another tenant). SUPER_ADMIN may
    // specify any tenantId, or omit it for a platform-level space.
    if (requestingRole !== "SUPER_ADMIN" && !requestingTenantId) {
      throw new HttpError(400, "User has no associated tenant");
    }
    const resolvedTenantId =
      requestingRole === "SUPER_ADMIN"
        ? (data.tenantId ?? null)
        : requestingTenantId;

    // Never the internal organisation's: discovery would show it to tenants.
    await assertNotInternalTenant(resolvedTenantId);
    await assertVendorSpaceCreatable(resolvedTenantId);

    const createData = {
      ...data,
      imageUrls: [],
      imagePublicIds: [],
      ...(resolvedTenantId !== null && { tenantId: resolvedTenantId }),
    };
    const hasMedia =
      (data.imageUrls?.length ?? 0) > 0 ||
      (data.imagePublicIds?.length ?? 0) > 0;
    if (!hasMedia) return vendorRepository.createSpace(userId, createData);
    if (!resolvedTenantId || !data.vendorDraftId) {
      throw new HttpError(
        422,
        "A valid vendor listing upload draft is required.",
        "VENDOR_MEDIA_PUBLIC_ID_INVALID",
      );
    }
    return prisma.$transaction(async (tx) => {
      const created = await vendorRepository.createSpace(
        userId,
        createData,
        tx,
      );
      const media = await vendorMediaService.validate(
        "VENDOR_SPACE",
        resolvedTenantId,
        created.id,
        null,
        null,
        userId,
        data,
        data.vendorDraftId!,
      );
      if (!media)
        throw new HttpError(
          422,
          "Vendor listing media is invalid.",
          "VENDOR_MEDIA_PUBLIC_ID_INVALID",
        );
      const updated = await vendorRepository.updateSpace(
        created.id,
        userId,
        { imageUrls: media.imageUrls, imagePublicIds: media.imagePublicIds },
        tx,
      );
      await vendorMediaService.attachDraft(
        tx,
        resolvedTenantId,
        data.vendorDraftId!,
        userId,
        { vendorSpaceId: created.id },
        media,
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: resolvedTenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_MEDIA_ADDED,
          details: {
            vendorSpaceId: created.id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  updateSpace: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    data: UpdateVendorSpaceDto,
  ) => {
    const current = await vendorService.getSpaceById(
      id,
      requestingRole,
      tenantId,
    );
    if (data.imageUrls === undefined && data.imagePublicIds === undefined)
      return vendorRepository.updateSpace(id, userId, data);
    if (!current.tenantId)
      throw new HttpError(
        422,
        "Vendor media requires a tenant-owned vendor space.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    const media = await vendorMediaService.validate(
      "VENDOR_SPACE",
      current.tenantId,
      id,
      null,
      null,
      userId,
      data,
    );
    if (!media) return vendorRepository.updateSpace(id, userId, data);
    return prisma.$transaction(async (tx) => {
      const updated = await vendorRepository.updateSpace(
        id,
        userId,
        {
          ...data,
          imageUrls: media.imageUrls,
          imagePublicIds: media.imagePublicIds,
        },
        tx,
      );
      await vendorMediaService.attach(
        tx,
        "VENDOR_SPACE",
        current.tenantId!,
        { vendorSpaceId: id },
        userId,
        media,
      );
      await vendorMediaService.releaseRemoved(
        tx,
        current.imagePublicIds,
        media.imagePublicIds,
        { vendorSpaceId: id },
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: current.tenantId,
          action: current.imagePublicIds.some(
            (publicId) => !media.imagePublicIds.includes(publicId),
          )
            ? ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_MEDIA_REMOVED
            : ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_MEDIA_ADDED,
          details: {
            vendorSpaceId: id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  archiveSpace: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    await vendorService.getSpaceById(id, requestingRole, tenantId);
    return vendorRepository.archiveSpace(id, userId);
  },

  // Self-service restore (TENANT_ADMIN of the owning tenant, or
  // SUPER_ADMIN) — mirrors Guest/Invite's precedent (already
  // self-service, transitively tenant-scoped) rather than Event/User/
  // Tenant's precedent (SUPER_ADMIN-only "support" action), since vendor
  // space management is already self-service at every other step.
  reactivateSpace: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    // Must look up including archived — the whole point of reactivate is
    // to find a vendor space that is currently archived and un-archive it.
    await vendorService.getSpaceById(id, requestingRole, tenantId, true);
    await vendorRepository.reactivateSpace(id, userId);
    return vendorService.getSpaceById(id, requestingRole, tenantId, true);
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
    targetUserId: string,
  ) => {
    // 404s if the space belongs to a different tenant than the caller.
    const space = await vendorService.getSpaceById(
      vendorSpaceId,
      requestingRole,
      requestingTenantId,
    );

    const user = await userRepository.findById(targetUserId);
    if (!user) throw new HttpError(404, "User not found");
    if (user.role !== "EVENT_VENDOR") {
      throw new HttpError(
        400,
        "User must have EVENT_VENDOR role to be assigned to a vendor space",
      );
    }

    // Cross-tenant guard: a vendor space owned by tenant A must only
    // ever get users from tenant A assigned to it. Reported as the SAME
    // 404 as a genuinely nonexistent user, per STEERING's cross-tenant
    // rule — confirming a real user exists in a different tenant is
    // itself a leak. Skipped when the space has no tenant (a
    // SUPER_ADMIN-managed, platform-level space) — nothing to match.
    if (space.tenantId !== null && user.tenantId !== space.tenantId) {
      throw new HttpError(404, "User not found");
    }

    const existing = await vendorRepository.findMembership(
      vendorSpaceId,
      targetUserId,
    );
    if (existing) {
      throw new HttpError(
        409,
        "This user is already assigned to this vendor space",
      );
    }

    return vendorRepository.assignVendorUser(
      vendorSpaceId,
      targetUserId,
      actingUserId,
    );
  },

  unassignVendorUser: async (
    vendorSpaceId: string,
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    targetUserId: string,
  ) => {
    // Same two checks as assign, in the same order — unassign must not
    // reintroduce the hole the single-FK version was fixed for either.
    const space = await vendorService.getSpaceById(
      vendorSpaceId,
      requestingRole,
      requestingTenantId,
    );

    const user = await userRepository.findById(targetUserId);
    if (!user) throw new HttpError(404, "User not found");
    if (space.tenantId !== null && user.tenantId !== space.tenantId) {
      throw new HttpError(404, "User not found");
    }

    const existing = await vendorRepository.findMembership(
      vendorSpaceId,
      targetUserId,
    );
    if (!existing) {
      throw new HttpError(
        404,
        "This user is not assigned to this vendor space",
      );
    }

    return vendorRepository.unassignVendorUser(vendorSpaceId, targetUserId);
  },

  // Self-service: "which spaces do I personally manage" — no tenant
  // scoping needed, membership itself is the scope (a vendor user's
  // memberships were only ever created within their own tenant's
  // spaces, enforced above at assign time).
  getMySpaces: (userId: string) => vendorRepository.findSpacesForUser(userId),

  // ── Vendor Service ────────────────────────
  // VendorService has no tenantId of its own — ownership is transitive
  // through vendorSpaceId. Every method gates through getSpaceById
  // first, exactly like event-day/guest/invite gate through
  // eventService.getById.

  getAllServices: async (
    vendorSpaceId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    await vendorService.getSpaceById(vendorSpaceId, requestingRole, tenantId); // throws 404 if wrong tenant
    return vendorRepository.findAllServices(vendorSpaceId, includeArchived);
  },

  getServiceById: async (
    id: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    const service = await vendorRepository.findServiceById(id, includeArchived);
    if (!service) throw new HttpError(404, "Vendor service not found");
    // Ownership gate via the parent space — throws 404 if it belongs to
    // a different tenant, indistinguishable from the service not
    // existing. Deliberately uses the DEFAULT (non-archived-required)
    // lookup even when includeArchived is true for the service itself —
    // same precedent as invite.service.ts's reactivate: a child can't be
    // restored while its parent is still archived; restore the parent
    // first.
    await vendorService.getSpaceById(
      service.vendorSpaceId,
      requestingRole,
      tenantId,
    );
    return service;
  },

  createService: async (
    vendorSpaceId: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    data: CreateVendorServiceDto,
  ) => {
    const space = await vendorService.getSpaceById(
      vendorSpaceId,
      requestingRole,
      tenantId,
    );
    const hasMedia =
      (data.imageUrls?.length ?? 0) > 0 ||
      (data.imagePublicIds?.length ?? 0) > 0;
    if (!hasMedia)
      return vendorRepository.createService(vendorSpaceId, userId, data);
    if (!space.tenantId || !data.vendorDraftId) {
      throw new HttpError(
        422,
        "A valid vendor service upload draft is required.",
        "VENDOR_MEDIA_PUBLIC_ID_INVALID",
      );
    }
    return prisma.$transaction(async (tx) => {
      const created = await vendorRepository.createService(
        vendorSpaceId,
        userId,
        { ...data, imageUrls: [], imagePublicIds: [] },
        tx,
      );
      const media = await vendorMediaService.validate(
        "VENDOR_SERVICE",
        space.tenantId!,
        vendorSpaceId,
        created.id,
        null,
        userId,
        data,
        data.vendorDraftId!,
      );
      if (!media)
        throw new HttpError(
          422,
          "Vendor service media is invalid.",
          "VENDOR_MEDIA_PUBLIC_ID_INVALID",
        );
      const updated = await vendorRepository.updateService(
        created.id,
        userId,
        { imageUrls: media.imageUrls, imagePublicIds: media.imagePublicIds },
        tx,
      );
      await vendorMediaService.attachServiceDraft(
        tx,
        space.tenantId!,
        vendorSpaceId,
        data.vendorDraftId!,
        userId,
        { vendorServiceId: created.id },
        media,
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: space.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_SERVICE_MEDIA_ADDED,
          details: {
            vendorSpaceId,
            vendorServiceId: created.id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  updateService: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    data: UpdateVendorServiceDto,
  ) => {
    const current = await vendorService.getServiceById(
      id,
      requestingRole,
      tenantId,
    );
    if (data.imageUrls === undefined && data.imagePublicIds === undefined)
      return vendorRepository.updateService(id, userId, data);
    const space = await vendorService.getSpaceById(
      current.vendorSpaceId,
      requestingRole,
      tenantId,
    );
    if (!space.tenantId)
      throw new HttpError(
        422,
        "Vendor media requires a tenant-owned vendor space.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    const media = await vendorMediaService.validate(
      "VENDOR_SERVICE",
      space.tenantId,
      current.vendorSpaceId,
      id,
      null,
      userId,
      data,
    );
    if (!media) return vendorRepository.updateService(id, userId, data);
    return prisma.$transaction(async (tx) => {
      const updated = await vendorRepository.updateService(
        id,
        userId,
        {
          ...data,
          imageUrls: media.imageUrls,
          imagePublicIds: media.imagePublicIds,
        },
        tx,
      );
      await vendorMediaService.attach(
        tx,
        "VENDOR_SERVICE",
        space.tenantId!,
        { vendorSpaceId: current.vendorSpaceId, vendorServiceId: id },
        userId,
        media,
      );
      await vendorMediaService.releaseRemoved(
        tx,
        current.imagePublicIds,
        media.imagePublicIds,
        { vendorSpaceId: current.vendorSpaceId, vendorServiceId: id },
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: space.tenantId,
          action: current.imagePublicIds.some(
            (publicId) => !media.imagePublicIds.includes(publicId),
          )
            ? ADMIN_AUDIT_ACTIONS.VENDOR_SERVICE_MEDIA_REMOVED
            : ADMIN_AUDIT_ACTIONS.VENDOR_SERVICE_MEDIA_ADDED,
          details: {
            vendorSpaceId: current.vendorSpaceId,
            vendorServiceId: id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  archiveService: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    await vendorService.getServiceById(id, requestingRole, tenantId);
    return vendorRepository.archiveService(id, userId);
  },

  reactivateService: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    await vendorService.getServiceById(id, requestingRole, tenantId, true);
    await vendorRepository.reactivateService(id, userId);
    return vendorService.getServiceById(id, requestingRole, tenantId, true);
  },

  // ── Product ───────────────────────────────
  // Product has no tenantId either — ownership is transitive two hops
  // up (vendorServiceId -> VendorService.vendorSpaceId ->
  // VendorSpace.tenantId), enforced by gating through getServiceById,
  // which itself cascades into getSpaceById.

  getAllProducts: async (
    vendorServiceId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    await vendorService.getServiceById(
      vendorServiceId,
      requestingRole,
      tenantId,
    );
    return vendorRepository.findAllProducts(vendorServiceId, includeArchived);
  },

  getProductById: async (
    id: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    includeArchived = false,
  ) => {
    const product = await vendorRepository.findProductById(id, includeArchived);
    if (!product) throw new HttpError(404, "Product not found");
    await vendorService.getServiceById(
      product.vendorServiceId,
      requestingRole,
      tenantId,
    );
    return product;
  },

  createProduct: async (
    vendorServiceId: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    data: CreateProductDto,
  ) => {
    const service = await vendorService.getServiceById(
      vendorServiceId,
      requestingRole,
      tenantId,
    );
    if (
      (data.imageUrls === undefined && data.imagePublicIds === undefined) ||
      ((data.imageUrls?.length ?? 0) === 0 &&
        (data.imagePublicIds?.length ?? 0) === 0)
    )
      return vendorRepository.createProduct(vendorServiceId, userId, data);
    if (
      !data.vendorDraftId &&
      ((data.imageUrls?.length ?? 0) > 0 ||
        (data.imagePublicIds?.length ?? 0) > 0)
    )
      throw new HttpError(
        422,
        "A valid vendor product upload draft is required.",
        "VENDOR_MEDIA_PUBLIC_ID_INVALID",
      );
    const space = await vendorService.getSpaceById(
      service.vendorSpaceId,
      requestingRole,
      tenantId,
    );
    if (!space.tenantId)
      throw new HttpError(
        422,
        "Vendor media requires a tenant-owned vendor space.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    return prisma.$transaction(async (tx) => {
      const product = await vendorRepository.createProduct(
        vendorServiceId,
        userId,
        { ...data, imageUrls: [], imagePublicIds: [] },
        tx,
      );
      const media = await vendorMediaService.validate(
        "VENDOR_PRODUCT",
        space.tenantId!,
        service.vendorSpaceId,
        vendorServiceId,
        product.id,
        userId,
        data,
        data.vendorDraftId ?? null,
      );
      if (!media) return product;
      const updated = await vendorRepository.updateProduct(
        product.id,
        userId,
        { imageUrls: media.imageUrls, imagePublicIds: media.imagePublicIds },
        tx,
      );
      await vendorMediaService.attachProductDraft(
        tx,
        space.tenantId!,
        service.vendorSpaceId,
        vendorServiceId,
        data.vendorDraftId!,
        userId,
        { productId: product.id },
        media,
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: space.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_PRODUCT_MEDIA_ADDED,
          details: {
            vendorSpaceId: service.vendorSpaceId,
            vendorServiceId: vendorServiceId,
            vendorProductId: product.id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  updateProduct: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    data: UpdateProductDto,
  ) => {
    const current = await vendorService.getProductById(
      id,
      requestingRole,
      tenantId,
    );
    if (data.imageUrls === undefined && data.imagePublicIds === undefined)
      return vendorRepository.updateProduct(id, userId, data);
    const service = await vendorService.getServiceById(
      current.vendorServiceId,
      requestingRole,
      tenantId,
    );
    const space = await vendorService.getSpaceById(
      service.vendorSpaceId,
      requestingRole,
      tenantId,
    );
    if (!space.tenantId)
      throw new HttpError(
        422,
        "Vendor media requires a tenant-owned vendor space.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    const media = await vendorMediaService.validate(
      "VENDOR_PRODUCT",
      space.tenantId,
      service.vendorSpaceId,
      current.vendorServiceId,
      id,
      userId,
      data,
    );
    if (!media) return vendorRepository.updateProduct(id, userId, data);
    return prisma.$transaction(async (tx) => {
      const updated = await vendorRepository.updateProduct(
        id,
        userId,
        {
          ...data,
          imageUrls: media.imageUrls,
          imagePublicIds: media.imagePublicIds,
        },
        tx,
      );
      await vendorMediaService.attach(
        tx,
        "VENDOR_PRODUCT",
        space.tenantId!,
        {
          vendorSpaceId: service.vendorSpaceId,
          vendorServiceId: current.vendorServiceId,
          productId: id,
        },
        userId,
        media,
      );
      await vendorMediaService.releaseRemoved(
        tx,
        current.imagePublicIds,
        media.imagePublicIds,
        {
          vendorSpaceId: service.vendorSpaceId,
          vendorServiceId: current.vendorServiceId,
          productId: id,
        },
      );
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: space.tenantId,
          action: current.imagePublicIds.some(
            (publicId) => !media.imagePublicIds.includes(publicId),
          )
            ? ADMIN_AUDIT_ACTIONS.VENDOR_PRODUCT_MEDIA_REMOVED
            : ADMIN_AUDIT_ACTIONS.VENDOR_PRODUCT_MEDIA_ADDED,
          details: {
            vendorSpaceId: service.vendorSpaceId,
            vendorServiceId: current.vendorServiceId,
            vendorProductId: id,
            actorRole: requestingRole,
            mediaCount: media.imagePublicIds.length,
          },
        },
        tx,
      );
      return updated;
    });
  },

  archiveProduct: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    await vendorService.getProductById(id, requestingRole, tenantId);
    return vendorRepository.archiveProduct(id, userId);
  },

  reactivateProduct: async (
    id: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
  ) => {
    await vendorService.getProductById(id, requestingRole, tenantId, true);
    await vendorRepository.reactivateProduct(id, userId);
    return vendorService.getProductById(id, requestingRole, tenantId, true);
  },
};
