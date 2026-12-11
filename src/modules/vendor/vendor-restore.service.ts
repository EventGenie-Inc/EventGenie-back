import {
  sendEmail,
  eventSenderAddress,
} from "../../shared/messaging/email.engine.js";
import { renderEmail } from "../../shared/messaging/email-layout.js";
import {
  type PlatformRole,
  type VendorRestoreRequestStatus,
} from "@prisma/client";
import type { Prisma } from "@prisma/client";
import prisma from "../../shared/prisma/prisma.client.js";
import { HttpError } from "../../shared/errors/http-error.js";
import { adminAuditService } from "../admin-audit/admin-audit.service.js";
import { ADMIN_AUDIT_ACTIONS } from "../admin-audit/admin-audit.types.js";
import {
  resolveTenantPlan,
  type TenantPlanState,
} from "../subscription-tier-config/effective-plan.util.js";

const REQUEST_TEXT_MAX = 500;
const PAGE_DEFAULT = 20;
const PAGE_MAX = 100;

interface RestoreActor {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

interface Eligibility {
  canRestore: boolean;
  activeVendorSpaces: number;
  maximumVendorSpaces: number | null;
  resultingActiveVendorSpaces: number;
  message: string | null;
}

const text = (
  value: unknown,
  field: string,
  required = false,
): string | null => {
  if (value === undefined || value === null) {
    if (required)
      throw new HttpError(
        422,
        `${field} is required`,
        "VENDOR_RESTORE_REQUEST_INVALID",
      );
    return null;
  }
  if (typeof value !== "string")
    throw new HttpError(
      422,
      `${field} must be plain text`,
      "VENDOR_RESTORE_REQUEST_INVALID",
    );
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  if (required && !cleaned)
    throw new HttpError(
      422,
      `${field} is required`,
      "VENDOR_RESTORE_REQUEST_INVALID",
    );
  if (cleaned.length > REQUEST_TEXT_MAX)
    throw new HttpError(
      422,
      `${field} must be ${REQUEST_TEXT_MAX} characters or fewer`,
      "VENDOR_RESTORE_REQUEST_INVALID",
    );
  return cleaned || null;
};

const tenantPlanState = async (
  tenantId: string,
  db: Prisma.TransactionClient | typeof prisma,
): Promise<TenantPlanState> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw new HttpError(404, "Tenant not found");
  return tenant;
};

const eligibilityFor = async (
  tenantId: string,
  activeCount: number,
  db: Prisma.TransactionClient | typeof prisma,
  now = new Date(),
): Promise<Eligibility> => {
  const plan = await resolveTenantPlan(
    await tenantPlanState(tenantId, db),
    now,
  );
  const limit = plan.values.maxVendorSpaces;
  const resulting = activeCount + 1;
  const allowed = limit === null || resulting <= limit;
  return {
    canRestore: allowed,
    activeVendorSpaces: activeCount,
    maximumVendorSpaces: limit,
    resultingActiveVendorSpaces: resulting,
    message: allowed
      ? null
      : `Restoring this space would give you ${resulting} active vendor spaces, but your tier allows ${limit}.`,
  };
};

const assertTenantActor = (actor: RestoreActor): void => {
  if (!["TENANT_ADMIN", "EVENT_ADMIN", "EVENT_VENDOR"].includes(actor.role)) {
    throw new HttpError(
      403,
      "This route is available to tenant vendor-space users only.",
      "VENDOR_RESTORE_REQUEST_ACCESS_DENIED",
    );
  }
};

const getTenantSpace = async (
  id: string,
  actor: RestoreActor,
  includeArchived = true,
) => {
  const space = await prisma.vendorSpace.findFirst({
    where: { id, ...(includeArchived ? {} : { isArchived: false }) },
    select: { id: true, tenantId: true, isArchived: true, isActive: true },
  });
  if (
    !space ||
    !space.tenantId ||
    !actor.tenantId ||
    space.tenantId !== actor.tenantId
  ) {
    throw new HttpError(
      404,
      "Vendor space not found",
      "VENDOR_SPACE_NOT_FOUND",
    );
  }
  if (actor.role === "EVENT_VENDOR") {
    const membership = await prisma.vendorSpaceUser.findUnique({
      where: { vendorSpaceId_userId: { vendorSpaceId: id, userId: actor.id } },
      select: { id: true },
    });
    if (!membership)
      throw new HttpError(
        404,
        "Vendor space not found",
        "VENDOR_SPACE_NOT_FOUND",
      );
  }
  return space;
};

const lockTenant = async (
  db: Prisma.TransactionClient,
  tenantId: string,
): Promise<void> => {
  await db.$queryRaw<
    Array<{ id: string }>
  >`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
};

const assertCapacity = (eligibility: Eligibility): void => {
  if (!eligibility.canRestore) {
    throw new HttpError(
      409,
      eligibility.message ?? "The vendor-space limit has been reached.",
      "VENDOR_SPACE_LIMIT_REACHED",
      {
        activeVendorSpaces: eligibility.activeVendorSpaces,
        maximumVendorSpaces: eligibility.maximumVendorSpaces,
        resultingActiveVendorSpaces: eligibility.resultingActiveVendorSpaces,
      },
    );
  }
};

const auditLimitRefusal = async <T>(
  operation: Promise<T>,
  actor: RestoreActor,
  scope: { tenantId: string | null; vendorSpaceId: string; requestId?: string },
): Promise<T> => {
  try {
    return await operation;
  } catch (error) {
    if (
      error instanceof HttpError &&
      error.code === "VENDOR_SPACE_LIMIT_REACHED"
    ) {
      const request =
        scope.tenantId || !scope.requestId
          ? null
          : await prisma.vendorRestoreRequest.findUnique({
              where: { id: scope.requestId },
              select: { tenantId: true },
            });
      const space =
        scope.tenantId || request?.tenantId
          ? null
          : await prisma.vendorSpace.findUnique({
              where: { id: scope.vendorSpaceId },
              select: { tenantId: true },
            });
      const tenantId =
        scope.tenantId ?? request?.tenantId ?? space?.tenantId ?? null;
      if (tenantId) {
        const activeVendorSpaces = await prisma.vendorSpace.count({
          where: { tenantId, isArchived: false },
        });
        const eligibility = await eligibilityFor(
          tenantId,
          activeVendorSpaces,
          prisma,
        );
        await adminAuditService.record({
          actorUserId: actor.id,
          tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_LIMIT_REFUSED,
          details: {
            vendorSpaceId: scope.vendorSpaceId,
            ...(scope.requestId ? { requestId: scope.requestId } : {}),
            actorRole: actor.role,
            ...eligibility,
          },
        });
      }
    }
    throw error;
  }
};

const parseStatus = (value: unknown): VendorRestoreRequestStatus | "ALL" => {
  if (value === undefined) return "PENDING";
  if (
    value === "ALL" ||
    value === "PENDING" ||
    value === "APPROVED" ||
    value === "REJECTED" ||
    value === "CANCELLED"
  )
    return value;
  throw new HttpError(
    400,
    "status must be PENDING, APPROVED, REJECTED, CANCELLED, or ALL",
  );
};

const parseLimit = (value: unknown): number => {
  if (value === undefined) return PAGE_DEFAULT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1)
    throw new HttpError(400, "limit must be a whole number between 1 and 100");
  return Math.min(n, PAGE_MAX);
};

interface PageCursor {
  date: string;
  id: string;
}
const decodeCursor = (value: unknown): PageCursor | null => {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > 500)
    throw new HttpError(400, "cursor is invalid");
  try {
    const decoded = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as PageCursor;
    if (
      typeof decoded.date !== "string" ||
      Number.isNaN(new Date(decoded.date).getTime()) ||
      typeof decoded.id !== "string"
    )
      throw new Error("invalid cursor");
    return decoded;
  } catch {
    throw new HttpError(400, "cursor is invalid");
  }
};
const encodeCursor = (date: Date, id: string): string =>
  Buffer.from(JSON.stringify({ date: date.toISOString(), id })).toString(
    "base64url",
  );

export const vendorRestoreService = {
  eligibility: async (
    id: string,
    actor: RestoreActor,
  ): Promise<Eligibility> => {
    assertTenantActor(actor);
    const space = await getTenantSpace(id, actor);
    const activeCount = await prisma.vendorSpace.count({
      where: { tenantId: space.tenantId!, isArchived: false },
    });
    if (!space.isArchived) {
      const plan = await resolveTenantPlan(
        await tenantPlanState(space.tenantId!, prisma),
      );
      return {
        canRestore: false,
        activeVendorSpaces: activeCount,
        maximumVendorSpaces: plan.values.maxVendorSpaces,
        resultingActiveVendorSpaces: activeCount,
        message: "This vendor space is already active.",
      };
    }
    return eligibilityFor(space.tenantId!, activeCount, prisma);
  },

  reactivateTenantSpace: async (id: string, actor: RestoreActor) => {
    assertTenantActor(actor);
    const scope = await getTenantSpace(id, actor);
    return auditLimitRefusal(
      prisma.$transaction(async (tx) => {
        await lockTenant(tx, scope.tenantId!);
        const space = await tx.vendorSpace.findFirst({
          where: { id, tenantId: scope.tenantId! },
        });
        if (!space)
          throw new HttpError(
            404,
            "Vendor space not found",
            "VENDOR_SPACE_NOT_FOUND",
          );
        if (!space.isArchived)
          throw new HttpError(
            409,
            "This vendor space is already active.",
            "VENDOR_SPACE_NOT_ARCHIVED",
          );
        if (
          actor.role === "EVENT_VENDOR" &&
          !(await tx.vendorSpaceUser.findUnique({
            where: {
              vendorSpaceId_userId: { vendorSpaceId: id, userId: actor.id },
            },
          }))
        ) {
          throw new HttpError(
            404,
            "Vendor space not found",
            "VENDOR_SPACE_NOT_FOUND",
          );
        }
        const activeCount = await tx.vendorSpace.count({
          where: { tenantId: scope.tenantId!, isArchived: false },
        });
        const eligibility = await eligibilityFor(
          scope.tenantId!,
          activeCount,
          tx,
        );
        assertCapacity(eligibility);
        const restored = await tx.vendorSpace.update({
          where: { id },
          data: { isArchived: false, isActive: true, updatedBy: actor.id },
        });
        await adminAuditService.record(
          {
            actorUserId: actor.id,
            tenantId: scope.tenantId,
            action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_REACTIVATED,
            details: {
              vendorSpaceId: id,
              actorRole: actor.role,
              activeCountBefore: activeCount,
              activeCountAfter: activeCount + 1,
              maximumVendorSpaces: eligibility.maximumVendorSpaces,
            },
          },
          tx,
        );
        return restored;
      }),
      actor,
      { tenantId: scope.tenantId, vendorSpaceId: id },
    );
  },

  request: async (id: string, actor: RestoreActor, body: unknown) => {
    assertTenantActor(actor);
    const initial = await getTenantSpace(id, actor);
    if (!initial.isArchived)
      throw new HttpError(
        409,
        "This vendor space is already active.",
        "VENDOR_SPACE_NOT_ARCHIVED",
      );
    const input = (body && typeof body === "object" ? body : {}) as {
      message?: unknown;
    };
    const requestMessage = text(input.message, "message");

    const result = await auditLimitRefusal(
      prisma.$transaction(
        async (tx) => {
          await lockTenant(tx, initial.tenantId!);
          const space = await tx.vendorSpace.findFirst({
            where: { id, tenantId: initial.tenantId! },
          });
          if (!space)
            throw new HttpError(
              404,
              "Vendor space not found",
              "VENDOR_SPACE_NOT_FOUND",
            );
          if (!space.isArchived)
            throw new HttpError(
              409,
              "This vendor space is already active.",
              "VENDOR_SPACE_NOT_ARCHIVED",
            );
          if (
            actor.role === "EVENT_VENDOR" &&
            !(await tx.vendorSpaceUser.findUnique({
              where: {
                vendorSpaceId_userId: { vendorSpaceId: id, userId: actor.id },
              },
            }))
          ) {
            throw new HttpError(
              404,
              "Vendor space not found",
              "VENDOR_SPACE_NOT_FOUND",
            );
          }
          const existing = await tx.vendorRestoreRequest.findFirst({
            where: { vendorSpaceId: id, status: "PENDING" },
          });
          if (existing) return { request: existing, created: false };

          const activeCount = await tx.vendorSpace.count({
            where: { tenantId: initial.tenantId!, isArchived: false },
          });
          const eligibility = await eligibilityFor(
            initial.tenantId!,
            activeCount,
            tx,
          );
          assertCapacity(eligibility);

          const request = await tx.vendorRestoreRequest.create({
            data: {
              vendorSpaceId: id,
              tenantId: initial.tenantId!,
              requestedById: actor.id,
              requestMessage,
            },
          });
          await adminAuditService.record(
            {
              actorUserId: actor.id,
              tenantId: initial.tenantId,
              action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_CREATED,
              details: {
                requestId: request.id,
                vendorSpaceId: id,
                actorRole: actor.role,
                previousState: "ARCHIVED",
                newState: "PENDING",
              },
            },
            tx,
          );
          return { request, created: true };
        },
        { isolationLevel: "ReadCommitted" },
      ),
      actor,
      { tenantId: initial.tenantId, vendorSpaceId: id },
    );
    if (result.created) {
      try {
        const subject = "Vendor restoration request";
        const { html, text } = renderEmail({
          subject,
          preheader: "A vendor restoration request is pending.",
          blocks: [
            { kind: "title", text: subject },
            {
              kind: "paragraph",
              text: `Vendor ${id} has requested restoration. Review request ${result.request.id} in the admin console.`,
            },
          ],
          reason:
            "You received this because a vendor restoration request was submitted.",
        });
        const sent = await sendEmail({
          to: "admin@e-velope.co.za",
          from: eventSenderAddress(),
          subject,
          html,
          text,
        });
        if (!sent.ok)
          console.error(
            `[vendor restore] email failed for request ${result.request.id}`,
          );
      } catch {
        console.error(
          `[vendor restore] email failed for request ${result.request.id}`,
        );
      }
    }
    return result;
  },

  cancel: async (id: string, actor: RestoreActor) => {
    assertTenantActor(actor);
    const space = await getTenantSpace(id, actor);
    return prisma.$transaction(async (tx) => {
      await lockTenant(tx, space.tenantId!);
      const request = await tx.vendorRestoreRequest.findFirst({
        where: {
          vendorSpaceId: id,
          tenantId: space.tenantId!,
          status: "PENDING",
          ...(actor.role === "EVENT_VENDOR" ? { requestedById: actor.id } : {}),
        },
      });
      if (!request)
        throw new HttpError(
          404,
          "Pending restore request not found",
          "VENDOR_RESTORE_REQUEST_NOT_FOUND",
        );
      const updated = await tx.vendorRestoreRequest.update({
        where: { id: request.id },
        data: {
          status: "CANCELLED",
          resolvedById: actor.id,
          resolvedAt: new Date(),
        },
      });
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: space.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_CANCELLED,
          details: {
            requestId: request.id,
            vendorSpaceId: id,
            actorRole: actor.role,
            previousState: "PENDING",
            newState: "CANCELLED",
          },
        },
        tx,
      );
      return updated;
    });
  },

  pendingCount: () =>
    prisma.vendorRestoreRequest.count({ where: { status: "PENDING" } }),

  list: async (query: {
    status?: unknown;
    cursor?: unknown;
    limit?: unknown;
  }) => {
    const status = parseStatus(query.status);
    const limit = parseLimit(query.limit);
    const cursor = decodeCursor(query.cursor);
    const dateField =
      status === "APPROVED" || status === "REJECTED" || status === "CANCELLED"
        ? ("resolvedAt" as const)
        : ("createdAt" as const);
    const rows = await prisma.vendorRestoreRequest.findMany({
      where: {
        ...(status === "ALL" ? {} : { status }),
        ...(cursor
          ? {
              OR: [
                { [dateField]: { lt: new Date(cursor.date) } },
                { [dateField]: new Date(cursor.date), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      include: {
        vendorSpace: {
          select: {
            id: true,
            name: true,
            description: true,
            email: true,
            phoneNumber: true,
            isArchived: true,
            isActive: true,
            tenantId: true,
            imageUrls: true,
            imagePublicIds: true,
          },
        },
        tenant: {
          select: {
            id: true,
            name: true,
            subscriptionTier: true,
            customTier: { select: { name: true, maxVendorSpaces: true } },
          },
        },
        requestedBy: { select: { id: true, username: true, email: true } },
      },
      orderBy: [{ [dateField]: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = await Promise.all(
      page.map(async (row) => {
        const count = await prisma.vendorSpace.count({
          where: { tenantId: row.tenantId, isArchived: false },
        });
        return {
          ...row,
          eligibility: await eligibilityFor(row.tenantId, count, prisma),
        };
      }),
    );
    const last = page.at(-1);
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeCursor(last[dateField] ?? last.createdAt, last.id)
          : null,
    };
  },

  get: async (requestId: string) => {
    const request = await prisma.vendorRestoreRequest.findUnique({
      where: { id: requestId },
      include: {
        vendorSpace: {
          include: {
            vendorSpaceUsers: {
              where: { user: { isArchived: false } },
              include: {
                user: {
                  select: { id: true, username: true, email: true, role: true },
                },
              },
            },
            vendorServices: {
              where: { isArchived: false },
              include: { products: { where: { isArchived: false } } },
            },
          },
        },
        tenant: {
          select: {
            id: true,
            name: true,
            subscriptionTier: true,
            customTier: {
              select: { id: true, name: true, maxVendorSpaces: true },
            },
          },
        },
        requestedBy: { select: { id: true, username: true, email: true } },
        resolvedBy: { select: { id: true, username: true, email: true } },
      },
    });
    if (!request)
      throw new HttpError(
        404,
        "Vendor restore request not found",
        "VENDOR_RESTORE_REQUEST_NOT_FOUND",
      );
    const activeCount = await prisma.vendorSpace.count({
      where: { tenantId: request.tenantId, isArchived: false },
    });
    const auditLog = await prisma.adminAuditEntry.findMany({
      where: {
        action: {
          in: [
            ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_CREATED,
            ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_CANCELLED,
            ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_APPROVED,
            ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_REJECTED,
            ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_LIMIT_REFUSED,
          ],
        },
        details: { path: ["requestId"], equals: requestId },
      },
      select: {
        id: true,
        actorUserId: true,
        actorEmail: true,
        action: true,
        details: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
    return {
      ...request,
      eligibility: await eligibilityFor(request.tenantId, activeCount, prisma),
      auditLog,
    };
  },

  approve: async (requestId: string, actor: RestoreActor, body: unknown) => {
    const payload = (body && typeof body === "object" ? body : {}) as {
      note?: unknown;
    };
    const note = text(payload.note, "note");
    return auditLimitRefusal(
      prisma.$transaction(
        async (tx) => {
          const request = await tx.vendorRestoreRequest.findUnique({
            where: { id: requestId },
          });
          if (!request)
            throw new HttpError(
              404,
              "Vendor restore request not found",
              "VENDOR_RESTORE_REQUEST_NOT_FOUND",
            );
          if (request.status !== "PENDING")
            throw new HttpError(
              409,
              "This restore request has already been resolved.",
              "VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED",
            );
          await lockTenant(tx, request.tenantId);
          const lockedRequest = await tx.vendorRestoreRequest.findUnique({
            where: { id: requestId },
          });
          if (!lockedRequest || lockedRequest.status !== "PENDING")
            throw new HttpError(
              409,
              "This restore request has already been resolved.",
              "VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED",
            );
          const space = await tx.vendorSpace.findUnique({
            where: { id: request.vendorSpaceId },
          });
          if (!space || space.tenantId !== request.tenantId)
            throw new HttpError(
              404,
              "Vendor space not found",
              "VENDOR_SPACE_NOT_FOUND",
            );
          if (!space.isArchived)
            throw new HttpError(
              409,
              "This vendor space is already active.",
              "VENDOR_SPACE_NOT_ARCHIVED",
            );
          const activeCount = await tx.vendorSpace.count({
            where: { tenantId: request.tenantId, isArchived: false },
          });
          const eligibility = await eligibilityFor(
            request.tenantId,
            activeCount,
            tx,
          );
          assertCapacity(eligibility);
          await tx.vendorSpace.update({
            where: { id: space.id },
            data: { isArchived: false, isActive: true, updatedBy: actor.id },
          });
          const updated = await tx.vendorRestoreRequest.update({
            where: { id: lockedRequest.id },
            data: {
              status: "APPROVED",
              resolvedById: actor.id,
              resolvedAt: new Date(),
              resolutionNote: note,
            },
          });
          await adminAuditService.record(
            {
              actorUserId: actor.id,
              tenantId: request.tenantId,
              action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_APPROVED,
              details: {
                requestId: request.id,
                vendorSpaceId: space.id,
                actorRole: actor.role,
                previousState: "PENDING/ARCHIVED",
                newState: "APPROVED/ACTIVE",
                activeCountBefore: activeCount,
                activeCountAfter: activeCount + 1,
                maximumVendorSpaces: eligibility.maximumVendorSpaces,
                note,
              },
            },
            tx,
          );
          await adminAuditService.record(
            {
              actorUserId: actor.id,
              tenantId: request.tenantId,
              action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_REACTIVATED,
              details: {
                requestId: request.id,
                vendorSpaceId: space.id,
                actorRole: actor.role,
                activeCountBefore: activeCount,
                activeCountAfter: activeCount + 1,
                maximumVendorSpaces: eligibility.maximumVendorSpaces,
              },
            },
            tx,
          );
          return {
            requestId: updated.id,
            status: updated.status,
            vendorSpace: { id: space.id, isArchived: false, isActive: true },
          };
        },
        { isolationLevel: "ReadCommitted" },
      ),
      actor,
      { tenantId: null, vendorSpaceId: "", requestId },
    );
  },

  reject: async (requestId: string, actor: RestoreActor, body: unknown) => {
    const payload = (body && typeof body === "object" ? body : {}) as {
      reason?: unknown;
    };
    const reason = text(payload.reason, "reason", true)!;
    return prisma.$transaction(async (tx) => {
      const request = await tx.vendorRestoreRequest.findUnique({
        where: { id: requestId },
      });
      if (!request)
        throw new HttpError(
          404,
          "Vendor restore request not found",
          "VENDOR_RESTORE_REQUEST_NOT_FOUND",
        );
      if (request.status !== "PENDING")
        throw new HttpError(
          409,
          "This restore request has already been resolved.",
          "VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED",
        );
      await lockTenant(tx, request.tenantId);
      const lockedRequest = await tx.vendorRestoreRequest.findUnique({
        where: { id: requestId },
      });
      if (!lockedRequest || lockedRequest.status !== "PENDING")
        throw new HttpError(
          409,
          "This restore request has already been resolved.",
          "VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED",
        );
      const { count } = await tx.vendorRestoreRequest.updateMany({
        where: { id: lockedRequest.id, status: "PENDING" },
        data: {
          status: "REJECTED",
          rejectionReason: reason,
          resolvedById: actor.id,
          resolvedAt: new Date(),
        },
      });
      if (count !== 1)
        throw new HttpError(
          409,
          "This restore request has already been resolved.",
          "VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED",
        );
      const updated = await tx.vendorRestoreRequest.findUniqueOrThrow({
        where: { id: lockedRequest.id },
      });
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: request.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_REJECTED,
          details: {
            requestId: request.id,
            vendorSpaceId: request.vendorSpaceId,
            actorRole: actor.role,
            previousState: "PENDING",
            newState: "REJECTED",
            reason,
          },
        },
        tx,
      );
      return {
        requestId: updated.id,
        status: updated.status,
        rejectionReason: updated.rejectionReason,
      };
    });
  },

  reactivateByAdmin: async (id: string, actor: RestoreActor) =>
    auditLimitRefusal(
      prisma.$transaction(async (tx) => {
        const space = await tx.vendorSpace.findUnique({ where: { id } });
        if (!space)
          throw new HttpError(
            404,
            "Vendor space not found",
            "VENDOR_SPACE_NOT_FOUND",
          );
        if (!space.isArchived)
          throw new HttpError(
            409,
            "This vendor space is already active.",
            "VENDOR_SPACE_NOT_ARCHIVED",
          );
        if (space.tenantId) {
          await lockTenant(tx, space.tenantId);
          const count = await tx.vendorSpace.count({
            where: { tenantId: space.tenantId, isArchived: false },
          });
          const eligibility = await eligibilityFor(space.tenantId, count, tx);
          assertCapacity(eligibility);
          await tx.vendorSpace.update({
            where: { id },
            data: { isArchived: false, isActive: true, updatedBy: actor.id },
          });
          await adminAuditService.record(
            {
              actorUserId: actor.id,
              tenantId: space.tenantId,
              action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_REACTIVATED,
              details: {
                vendorSpaceId: id,
                actorRole: actor.role,
                activeCountBefore: count,
                activeCountAfter: count + 1,
                maximumVendorSpaces: eligibility.maximumVendorSpaces,
              },
            },
            tx,
          );
        } else {
          await tx.vendorSpace.update({
            where: { id },
            data: { isArchived: false, isActive: true, updatedBy: actor.id },
          });
          await adminAuditService.record(
            {
              actorUserId: actor.id,
              tenantId: null,
              action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_REACTIVATED,
              details: {
                vendorSpaceId: id,
                actorRole: actor.role,
                platformManaged: true,
              },
            },
            tx,
          );
        }
        return tx.vendorSpace.findUnique({ where: { id } });
      }),
      actor,
      { tenantId: null, vendorSpaceId: id },
    ),

  adminVendor: async (id: string) => {
    const space = await prisma.vendorSpace.findUnique({
      where: { id },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            subscriptionTier: true,
            customTier: {
              select: { id: true, name: true, maxVendorSpaces: true },
            },
          },
        },
        vendorSpaceUsers: {
          include: {
            user: {
              select: { id: true, username: true, email: true, role: true },
            },
          },
        },
        vendorServices: { include: { products: true } },
        restoreRequests: {
          where: { status: "PENDING" },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    });
    if (!space)
      throw new HttpError(
        404,
        "Vendor space not found",
        "VENDOR_SPACE_NOT_FOUND",
      );
    const activeCount = space.tenantId
      ? await prisma.vendorSpace.count({
          where: { tenantId: space.tenantId, isArchived: false },
        })
      : null;
    const eligibility =
      space.tenantId && activeCount !== null
        ? await eligibilityFor(
            space.tenantId,
            activeCount - (space.isArchived ? 0 : 1),
            prisma,
          )
        : {
            canRestore: true,
            activeVendorSpaces: 0,
            maximumVendorSpaces: null,
            resultingActiveVendorSpaces: 1,
            message: null,
          };
    return {
      ...space,
      activeVendorSpaces: activeCount,
      maximumVendorSpaces: eligibility.maximumVendorSpaces,
      pendingRestoreRequest: space.restoreRequests[0] ?? null,
    };
  },
};
