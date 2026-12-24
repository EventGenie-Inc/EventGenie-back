import { randomUUID } from 'crypto';
import { createActor, createTenant, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';

// ─────────────────────────────────────────
//  Vendor fix round fixtures: an organisation with a tenant admin, its
//  vendor spaces (written straight to the table), vendors who are members
//  of them, and a cleanup for everything a vendor test can create.
// ─────────────────────────────────────────

export interface VendorOrg {
  tenantId: string;
  admin: Actor;
}

export const createVendorOrg = async (tenantIds: string[]): Promise<VendorOrg> => {
  const tenant = await createTenant(); // ELEVATE
  tenantIds.push(tenant.id);
  return { tenantId: tenant.id, admin: await createActor('TENANT_ADMIN', tenant.id) };
};

export const createSpace = (
  tenantId: string | null,
  userId: string,
  opts: {
    isArchived?: boolean;
    archivedAt?: Date | null;
    imageUrl?: string | null;
    imagePublicId?: string | null;
    // The old lists (unused since Ticket 16, Round 4), to prove nothing reads them.
    oldImageLists?: { imageUrls: string[]; imagePublicIds: string[] };
    name?: string;
    isActive?: boolean;
    latitude?: number;
    longitude?: number;
  } = {}
) =>
  prisma.vendorSpace.create({
    data: {
      tenantId,
      name: opts.name ?? `Vendor ${randomUUID().slice(0, 8)}`,
      email: `vendor-${randomUUID()}@test.invalid`,
      latitude: opts.latitude ?? -33.9,
      longitude: opts.longitude ?? 18.4,
      createdBy: userId,
      updatedBy: userId,
      isActive: opts.isActive ?? true,
      isArchived: opts.isArchived ?? false,
      archivedAt: opts.archivedAt ?? (opts.isArchived ? new Date() : null),
      imageUrl: opts.imageUrl ?? null,
      imagePublicId: opts.imagePublicId ?? null,
      ...(opts.oldImageLists ?? {}),
    },
  });

export const createService = (vendorSpaceId: string, userId: string) =>
  prisma.vendorService.create({
    data: { vendorSpaceId, name: `Service ${randomUUID().slice(0, 8)}`, category: 'CATERING', createdBy: userId, updatedBy: userId },
  });

// A vendor of this organisation, a member of these spaces.
export const createVendor = async (tenantId: string, spaceIds: string[], createdBy: string): Promise<Actor> => {
  const vendor = await createActor('EVENT_VENDOR', tenantId);
  for (const vendorSpaceId of spaceIds) {
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId, userId: vendor.id, createdBy } });
  }
  return vendor;
};

// Children first; the organisations' StoredFiles go with them (cascade).
export const deleteVendorOrgs = async (tenantIds: string[], extraUserIds: string[] = []) => {
  const spaces = await prisma.vendorSpace.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true } });
  const spaceIds = spaces.map((s) => s.id);
  await prisma.vendorRestoreRequest.deleteMany({ where: { OR: [{ vendorSpaceId: { in: spaceIds } }, { tenantId: { in: tenantIds } }] } });
  await prisma.adminAuditEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: { in: spaceIds } } });
  // Ticket 21: a page's earlier names.
  await prisma.vendorPageSlugHistory.deleteMany({ where: { vendorSpaceId: { in: spaceIds } } });
  await prisma.storedFile.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.product.deleteMany({ where: { vendorService: { vendorSpaceId: { in: spaceIds } } } });
  await prisma.vendorService.deleteMany({ where: { vendorSpaceId: { in: spaceIds } } });
  await prisma.vendorSpace.deleteMany({ where: { id: { in: spaceIds } } });
  await deleteTenantsDeep(tenantIds);
  if (extraUserIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: extraUserIds } } });
};

// No vendor refusal names a plan to buy: only the organisation's own plan
// ("The Elevate plan …"), never "Upgrade to <plan>" (Levy, 2026-12-13).
export const OTHER_PLAN_NAMES = /\b(FREE|SPARK|CELEBRATE|ELEVATE|Free|Spark|Celebrate)\b|Upgrade to\b/;
