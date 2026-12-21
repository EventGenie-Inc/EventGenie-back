import { type Prisma, type VendorRestoreRequestStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';

// Prisma queries only; the rules are vendor-restore.service.ts's.

type Db = Prisma.TransactionClient | typeof prisma;
type Tx = Prisma.TransactionClient;

const PERSON = { select: { id: true, username: true, email: true } } as const;
const TENANT = {
  select: { id: true, name: true, subscriptionTier: true, customTier: { select: { id: true, name: true, maxVendorSpaces: true } } },
} as const;

// What the emails need about a request.
const FOR_EMAIL = {
  vendorSpace: { select: { id: true, name: true } },
  tenant: { select: { id: true, name: true } },
  requestedBy: PERSON,
} as const;

export interface RequestPageCursor {
  date: Date;
  id: string;
}

export const vendorRestoreRepository = {
  withTransaction: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => prisma.$transaction(fn, { maxWait: 10_000, timeout: 30_000 }),

  findPending: (vendorSpaceId: string, db: Db = prisma) =>
    db.vendorRestoreRequest.findFirst({ where: { vendorSpaceId, status: 'PENDING' } }),

  create: (tx: Tx, data: { vendorSpaceId: string; tenantId: string; requestedById: string; requestMessage: string | null }) =>
    tx.vendorRestoreRequest.create({ data, include: FOR_EMAIL }),

  findById: (id: string, db: Db = prisma) =>
    db.vendorRestoreRequest.findUnique({ where: { id }, include: FOR_EMAIL }),

  // Moves a PENDING request to its decision; false when it was decided or
  // cancelled meanwhile.
  resolve: async (
    tx: Tx,
    id: string,
    data: { status: Exclude<VendorRestoreRequestStatus, 'PENDING'>; resolvedById: string; resolvedAt: Date; resolutionNote?: string | null; rejectionReason?: string | null }
  ): Promise<boolean> =>
    (await tx.vendorRestoreRequest.updateMany({ where: { id, status: 'PENDING' }, data })).count === 1,

  pendingCount: () => prisma.vendorRestoreRequest.count({ where: { status: 'PENDING' } }),

  // A page, newest first by the status's own date (createdAt while pending
  // or for every status; resolvedAt once decided), id breaking ties.
  findPage: (status: VendorRestoreRequestStatus | 'ALL', cursor: RequestPageCursor | null, take: number) => {
    const dateField = status === 'APPROVED' || status === 'REJECTED' || status === 'CANCELLED' ? ('resolvedAt' as const) : ('createdAt' as const);
    return prisma.vendorRestoreRequest
      .findMany({
        where: {
          ...(status === 'ALL' ? {} : { status }),
          ...(cursor ? { OR: [{ [dateField]: { lt: cursor.date } }, { [dateField]: cursor.date, id: { lt: cursor.id } }] } : {}),
        },
        include: {
          vendorSpace: {
            select: { id: true, name: true, description: true, email: true, phoneNumber: true, isArchived: true, isActive: true, tenantId: true, imageUrls: true, imagePublicIds: true },
          },
          tenant: TENANT,
          requestedBy: PERSON,
        },
        orderBy: [{ [dateField]: 'desc' }, { id: 'desc' }],
        take,
      })
      .then((rows) => ({ rows, dateField }));
  },

  findDetail: (id: string) =>
    prisma.vendorRestoreRequest.findUnique({
      where: { id },
      include: {
        vendorSpace: {
          include: {
            vendorSpaceUsers: { where: { user: { isArchived: false } }, include: { user: { select: { id: true, username: true, email: true, role: true } } } },
            vendorServices: { where: { isArchived: false }, include: { products: { where: { isArchived: false } } } },
          },
        },
        tenant: TENANT,
        requestedBy: PERSON,
        resolvedBy: PERSON,
      },
    }),

  // The super admin's decisions on this request, oldest first.
  findDecisionAudit: (requestId: string) =>
    prisma.adminAuditEntry.findMany({
      where: {
        action: { in: [ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_APPROVED, ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_REJECTED] },
        details: { path: ['requestId'], equals: requestId },
      },
      select: { id: true, actorUserId: true, actorEmail: true, action: true, details: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),

  // The super admin's view of one space, archived or not.
  findSpaceForAdmin: (id: string) =>
    prisma.vendorSpace.findUnique({
      where: { id },
      include: {
        tenant: TENANT,
        vendorSpaceUsers: { include: { user: { select: { id: true, username: true, email: true, role: true } } } },
        vendorServices: { include: { products: true } },
        restoreRequests: { where: { status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 1, include: { requestedBy: PERSON } },
      },
    }),
};
