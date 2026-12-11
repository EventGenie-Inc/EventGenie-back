import { randomUUID } from "node:crypto";
import { type PlatformRole } from "@prisma/client";
import { HttpError } from "../../shared/errors/http-error.js";
import { eventService } from "../event/event.service.js";
import { tenantRepository } from "../tenant/tenant.repository.js";
import { isFeatureEnabled } from "../../shared/features/feature-flags.js";
import {
  assertMemoryHubAccessible,
  assertMemoryHubQuotaAvailable,
} from "../memory-hub/memory-hub-tier-enforcement.util.js";
import { assertMemoryItemMediaTypeAvailable } from "../memory-hub/memory-item-limits.util.js";
import {
  storedFileService,
  type UploadedBy,
} from "../storage/stored-file.service.js";
import {
  type RequestUploadSignatureDto,
  type UploadSignatureResponse,
} from "./upload.types.js";
import prisma from "../../shared/prisma/prisma.client.js";

// ─────────────────────────────────────────
//  UPLOAD SERVICE
//
//  Issues short-lived, purpose-scoped signatures for direct browser ->
//  Cloudinary uploads. Files never pass through this backend.
//
//  Every signature writes the file's StoredFile row first
//  (storedFileService.signUpload): the folder and public_id are chosen
//  here from the owner alone, and signed, so the browser can't change
//  them. Cloudinary's raw signed-upload API can't carry a byte limit, so
//  size is checked at save, against Cloudinary's own figure for the file
//  (storedFileService.acceptUpload), never the browser's.
// ─────────────────────────────────────────

// One signing implementation for the organiser path (requestSignature
// below) and the guest path (memory-hub.service.ts's
// requestGuestUploadSignature, after invite-token validation instead).
export const signMemoryItemUpload = (
  tenantId: string,
  eventId: string,
  mediaType: "IMAGE" | "VIDEO",
  uploadedBy: UploadedBy,
): Promise<UploadSignatureResponse> =>
  storedFileService.signUpload({
    kind: "MEMORY_ITEM",
    tenantId,
    eventId,
    mediaType,
    uploadedBy,
  });

export const uploadService = {
  requestSignature: async (
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    data: RequestUploadSignatureDto,
    userId: string,
  ): Promise<UploadSignatureResponse> => {
    if (
      data.purpose === "VENDOR_SPACE" ||
      data.purpose === "VENDOR_SERVICE" ||
      data.purpose === "VENDOR_PRODUCT"
    ) {
      if (data.purpose === "VENDOR_SPACE" && !data.vendorSpaceId) {
        let tenantId: string;
        if (requestingRole === "SUPER_ADMIN") {
          if (!data.tenantId)
            throw new HttpError(
              422,
              "tenantId is required for a Super Admin vendor listing upload.",
              "VENDOR_UPLOAD_PURPOSE_INVALID",
            );
          tenantId = data.tenantId;
        } else {
          if (
            !["TENANT_ADMIN", "EVENT_ADMIN"].includes(requestingRole) ||
            !requestingTenantId
          )
            throw new HttpError(
              403,
              "Only tenant administrators or event administrators can prepare a new vendor listing upload.",
              "VENDOR_SPACE_MEMBER_REQUIRED",
            );
          tenantId = requestingTenantId;
        }
        const tenant = await prisma.tenant.findFirst({
          where: { id: tenantId, isArchived: false },
          select: { id: true },
        });
        if (!tenant) throw new HttpError(404, "Tenant not found");
        const vendorDraftId = randomUUID();
        const signature = await storedFileService.signUpload({
          kind: "VENDOR_SPACE",
          tenantId,
          eventId: null,
          vendorSpaceId: null,
          vendorDraftId,
          uploadedBy: { userId },
        });
        return { ...signature, vendorDraftId };
      }
      return uploadService.requestVendorMediaSignature(
        requestingRole,
        requestingTenantId,
        data,
        userId,
      );
    }
    if (data.purpose === "MEMORY_ITEM") {
      return uploadService.requestOrganiserMemoryItemSignature(
        requestingRole,
        requestingTenantId,
        data,
        userId,
      );
    }
    if (data.purpose !== "EVENT_COVER") {
      throw new HttpError(
        400,
        `Unknown upload purpose '${data.purpose as string}'`,
      );
    }

    // An existing event's cover goes in that event's folder; a new event's
    // (the wizard, before the event exists) in the tenant's cover folder,
    // its StoredFile tied to the event when the event is created.
    let tenantId: string;
    if (requestingRole === "SUPER_ADMIN") {
      // A Super Admin has no tenantId of their own (same situation as
      // event.service.ts's tier checks): an existing event's cover goes in
      // that event's tenant's folder. The only new event a super admin
      // makes is a template (POST /api/admin/event-templates, behind
      // customTiers), so a cover with no event is signed into the internal
      // e-velope organisation's cover folder, and accepted only there.
      if (data.eventId) {
        tenantId = (
          await eventService.getById(data.eventId, "SUPER_ADMIN", null)
        ).tenantId;
      } else {
        const internal = isFeatureEnabled("customTiers")
          ? await tenantRepository.findInternal()
          : null;
        if (!internal) {
          throw new HttpError(
            400,
            "eventId is required for a Super Admin upload, to determine which tenant owns the folder.",
          );
        }
        tenantId = internal.id;
      }
    } else {
      if (!requestingTenantId) {
        throw new HttpError(400, "User has no associated tenant");
      }
      tenantId = requestingTenantId;
      // Ownership sanity-check when editing an EXISTING event's cover —
      // 404s on a cross-tenant eventId rather than letting it pass
      // silently. Skipped when eventId is absent, since a brand-new
      // event being created in the wizard has no id yet.
      if (data.eventId) {
        await eventService.getById(
          data.eventId,
          requestingRole,
          requestingTenantId,
        );
      }
    }

    return storedFileService.signUpload({
      kind: "COVER",
      tenantId,
      eventId: data.eventId ?? null,
      uploadedBy: { userId },
    });
  },

  requestVendorMediaSignature: async (
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    data: RequestUploadSignatureDto,
    userId: string,
  ): Promise<UploadSignatureResponse> => {
    if (data.mediaType !== undefined && data.mediaType !== "IMAGE") {
      throw new HttpError(
        422,
        "Vendor media uploads support images only.",
        "VENDOR_MEDIA_INVALID_FORMAT",
      );
    }
    if (!data.vendorSpaceId)
      throw new HttpError(
        422,
        "vendorSpaceId is required for vendor media.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    if (data.purpose === "VENDOR_PRODUCT" && !data.vendorServiceId) {
      throw new HttpError(
        422,
        "vendorServiceId is required for this upload purpose.",
        "VENDOR_UPLOAD_PURPOSE_INVALID",
      );
    }

    const space = await prisma.vendorSpace.findFirst({
      where: { id: data.vendorSpaceId, isArchived: false },
      select: { id: true, tenantId: true },
    });
    if (!space || !space.tenantId)
      throw new HttpError(
        404,
        "Vendor space not found",
        "VENDOR_SPACE_NOT_FOUND",
      );

    if (requestingRole === "SUPER_ADMIN") {
      if (!data.tenantId || data.tenantId !== space.tenantId) {
        throw new HttpError(
          422,
          "tenantId must identify the vendor space tenant for support uploads.",
          "VENDOR_UPLOAD_PURPOSE_INVALID",
        );
      }
    } else {
      if (!requestingTenantId || requestingTenantId !== space.tenantId) {
        throw new HttpError(
          404,
          "Vendor space not found",
          "VENDOR_SPACE_NOT_FOUND",
        );
      }
      if (requestingRole === "EVENT_VENDOR") {
        const membership = await prisma.vendorSpaceUser.findUnique({
          where: { vendorSpaceId_userId: { vendorSpaceId: space.id, userId } },
          select: { id: true },
        });
        if (!membership)
          throw new HttpError(
            404,
            "Vendor space not found",
            "VENDOR_SPACE_NOT_FOUND",
          );
      } else if (
        requestingRole !== "TENANT_ADMIN" &&
        requestingRole !== "EVENT_ADMIN"
      ) {
        throw new HttpError(
          403,
          "You cannot upload vendor media.",
          "VENDOR_SPACE_MEMBER_REQUIRED",
        );
      }
    }

    if (
      data.purpose === "VENDOR_PRODUCT" ||
      (data.purpose === "VENDOR_SERVICE" && data.vendorServiceId)
    ) {
      const service = await prisma.vendorService.findFirst({
        where: {
          id: data.vendorServiceId!,
          vendorSpaceId: space.id,
          isArchived: false,
        },
        select: { id: true },
      });
      if (!service)
        throw new HttpError(
          404,
          "Vendor service not found",
          "VENDOR_SERVICE_NOT_FOUND",
        );
    }
    if (data.purpose === "VENDOR_SERVICE" && !data.vendorServiceId) {
      const vendorDraftId = randomUUID();
      const signature = await storedFileService.signUpload({
        kind: "VENDOR_SERVICE",
        tenantId: space.tenantId,
        eventId: null,
        vendorSpaceId: space.id,
        vendorServiceId: null,
        vendorDraftId,
        uploadedBy: { userId },
      });
      return { ...signature, vendorDraftId };
    }
    if (data.purpose === "VENDOR_PRODUCT" && !data.vendorProductId) {
      const vendorDraftId = randomUUID();
      const signature = await storedFileService.signUpload({
        kind: "VENDOR_PRODUCT",
        tenantId: space.tenantId,
        eventId: null,
        vendorSpaceId: space.id,
        vendorServiceId: data.vendorServiceId!,
        productId: null,
        vendorDraftId,
        uploadedBy: { userId },
      });
      return { ...signature, vendorDraftId };
    }
    if (data.purpose === "VENDOR_PRODUCT" && data.vendorProductId) {
      const product = await prisma.product.findFirst({
        where: {
          id: data.vendorProductId,
          vendorServiceId: data.vendorServiceId!,
          isArchived: false,
        },
        select: { id: true },
      });
      if (!product)
        throw new HttpError(
          404,
          "Vendor product not found",
          "VENDOR_PRODUCT_NOT_FOUND",
        );
    }

    return storedFileService.signUpload({
      kind: data.purpose as
        | "VENDOR_SPACE"
        | "VENDOR_SERVICE"
        | "VENDOR_PRODUCT",
      tenantId: space.tenantId,
      eventId: null,
      vendorSpaceId: space.id,
      vendorServiceId: data.vendorServiceId ?? null,
      productId: data.vendorProductId ?? null,
      uploadedBy: { userId },
    });
  },

  // ORGANISER path — authenticated (Firebase + session), EVENT_ADMIN+,
  // tenant-scoped via the normal eventService.getById gate. The GUEST
  // path lives in memory-hub.service.ts's requestGuestUploadSignature,
  // authenticated by invite token instead — see that file for why it
  // can't reuse this same entry point.
  requestOrganiserMemoryItemSignature: async (
    requestingRole: PlatformRole,
    requestingTenantId: string | null,
    data: RequestUploadSignatureDto,
    userId: string,
  ): Promise<UploadSignatureResponse> => {
    if (!data.eventId) {
      throw new HttpError(400, "eventId is required for a Memory Hub upload");
    }
    if (data.mediaType !== "IMAGE" && data.mediaType !== "VIDEO") {
      throw new HttpError(
        400,
        "mediaType ('IMAGE' or 'VIDEO') is required for a Memory Hub upload",
      );
    }

    let tenantId: string;
    let event;
    if (requestingRole === "SUPER_ADMIN") {
      event = await eventService.getById(data.eventId, "SUPER_ADMIN", null);
      tenantId = event.tenantId;
    } else {
      if (!requestingTenantId) {
        throw new HttpError(400, "User has no associated tenant");
      }
      // Captured (this previously discarded the fetched event) — needed
      // below to resolve entitlement (Event Pass batch), not just for
      // the 404s-cross-tenant ownership check it already provided.
      event = await eventService.getById(
        data.eventId,
        requestingRole,
        requestingTenantId,
      );
      tenantId = requestingTenantId;
    }

    // A switched-off feature is refused before any tier check (STEERING
    // "Feature flags"), after the event lookup so another tenant's event is
    // still the same 404.
    assertMemoryItemMediaTypeAvailable(data.mediaType);
    await assertMemoryHubAccessible(event);
    await assertMemoryHubQuotaAvailable(event);

    return signMemoryItemUpload(tenantId, data.eventId, data.mediaType, {
      userId,
    });
  },
};
