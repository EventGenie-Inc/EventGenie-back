import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import {
  OLD_IMAGE_LISTS,
  OLD_PRODUCT_FIELDS,
  OLD_SERVICE_FIELDS,
  productImagesInclude,
  vendorMemberUserSelect,
  vendorSpaceStateWhere,
  type VendorSpaceState,
} from './vendor.repository.js';

// ─────────────────────────────────────────
//  THE SUPER ADMIN'S VENDOR READS (Ticket 16, Round 1). Prisma queries
//  only; the rules are vendor-admin.service.ts's. Every space, archived
//  ones included, every organisation's (and the platform-level ones, with
//  no organisation); services and products archived or not.
// ─────────────────────────────────────────

export interface AdminVendorFilters {
  state: VendorSpaceState;
  // Every word must match the space's name or email (any order, any case).
  terms: string[];
  tenantId: string | null;
}

const spacesWhere = (f: AdminVendorFilters): Prisma.VendorSpaceWhereInput => ({
  AND: [
    vendorSpaceStateWhere(f.state),
    ...(f.tenantId ? [{ tenantId: f.tenantId }] : []),
    ...f.terms.map((term) => ({ OR: [{ name: { contains: term, mode: 'insensitive' as const } }, { email: { contains: term, mode: 'insensitive' as const } }] })),
  ],
});

// What the list shows of a space: never its exact address or coordinates,
// its users or its public id (one click away, in the detail). Its image
// only as cardImageUrl (vendor-admin.service.ts).
const LIST_SELECT = {
  id: true,
  name: true,
  email: true,
  website: true,
  area: true,
  isActive: true,
  isArchived: true,
  isVerified: true,
  archivedAt: true,
  imageUrl: true,
  createdAt: true,
  updatedAt: true,
  tenant: { select: { id: true, name: true } },
  _count: { select: { vendorServices: { where: { isArchived: false } } } },
} as const satisfies Prisma.VendorSpaceSelect;

export type AdminVendorListRow = Prisma.VendorSpaceGetPayload<{ select: typeof LIST_SELECT }>;

const TENANT = {
  select: { id: true, name: true, subscriptionTier: true, customTier: { select: { id: true, name: true, maxVendorSpaces: true } } },
} as const;

export const vendorAdminRepository = {
  // A page, newest first (id breaking ties), and how many match in all.
  findSpaces: async (f: AdminVendorFilters, skip: number, take: number) => {
    const where = spacesWhere(f);
    const [rows, total] = await Promise.all([
      prisma.vendorSpace.findMany({ where, select: LIST_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take }),
      prisma.vendorSpace.count({ where }),
    ]);
    return { rows, total };
  },

  // How many spaces the list shows in a state (the dashboard's vendors
  // block, Ticket 16 Round 6): the list's own where, so they never disagree.
  countSpaces: (state: VendorSpaceState) => prisma.vendorSpace.count({ where: spacesWhere({ state, terms: [], tenantId: null }) }),

  // One space, archived or not, with its organisation, its vendor admins and
  // every service with every product.
  findSpace: (id: string) =>
    prisma.vendorSpace.findUnique({
      where: { id },
      omit: OLD_IMAGE_LISTS,
      include: {
        tenant: TENANT,
        vendorSpaceUsers: { include: { user: { select: vendorMemberUserSelect } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        vendorServices: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          omit: OLD_SERVICE_FIELDS,
          include: { products: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], omit: OLD_PRODUCT_FIELDS, include: productImagesInclude } },
        },
      },
    }),

  // A space's services, archived ones included, with their product counts.
  findServices: (vendorSpaceId: string) =>
    prisma.vendorService.findMany({
      where: { vendorSpaceId },
      omit: OLD_SERVICE_FIELDS,
      include: { _count: { select: { products: { where: { isArchived: false } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),

  // One service of this space (archived or not), else null.
  findServiceInSpace: (id: string, vendorSpaceId: string) =>
    prisma.vendorService.findFirst({ where: { id, vendorSpaceId }, select: { id: true } }),

  // A service's products, archived ones included, with their galleries.
  findProducts: (vendorServiceId: string) =>
    prisma.product.findMany({
      where: { vendorServiceId },
      omit: OLD_PRODUCT_FIELDS,
      include: productImagesInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
};
