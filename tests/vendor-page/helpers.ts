import { randomUUID } from 'crypto';
import { createActor, createTenant, prisma, type Actor } from '../helpers/team.js';

// ─────────────────────────────────────────
//  Ticket 21's fixtures: an organisation on a tier with its tenant admin, a
//  vendor space with a service (with hours) and a product (with a gallery),
//  and a page switched on straight in the database.
//
//  The tier rows each file writes (writeTierConfig, saved first):
//    ELEVATE    the marketplace and vendorPublicPage
//    CELEBRATE  the marketplace, no vendorPublicPage
//    FREE       neither
// ─────────────────────────────────────────

export const PAGE_TIERS = {
  ELEVATE: { vendorMarketplace: true, vendorPublicPage: true, publicVendorListing: true },
  CELEBRATE: { vendorMarketplace: true, vendorPublicPage: false, publicVendorListing: false },
  FREE: { vendorMarketplace: false, vendorPublicPage: false, publicVendorListing: false },
} as const;

export const pageOrganisation = async (tenantIds: string[], tier: 'FREE' | 'CELEBRATE' | 'ELEVATE' = 'ELEVATE') => {
  const tenant = await createTenant(`Vendor page ${randomUUID().slice(0, 6)}`);
  tenantIds.push(tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: tier } });
  return { tenantId: tenant.id, admin: await createActor('TENANT_ADMIN', tenant.id) };
};

export const SCHEDULE = [
  { day: 'MONDAY', open: '08:00', close: '17:00' },
  { day: 'SATURDAY', open: '09:00', close: '13:00' },
];

export const pageSpace = async (
  tenantId: string | null,
  userId: string,
  o: { name?: string; description?: string | null; imageUrl?: string | null; imagePublicId?: string | null; pageSlug?: string | null; publicPageEnabled?: boolean } = {}
) => {
  const space = await prisma.vendorSpace.create({
    data: {
      tenantId,
      name: o.name ?? `Platinum Visuals ${randomUUID().slice(0, 6)}`,
      description: o.description === undefined ? 'Photo and video for weddings and year-end functions.' : o.description,
      email: `page-${randomUUID()}@test.invalid`,
      phoneNumber: '+27825550123',
      website: 'https://platinum.example.co.za',
      showEmail: true,
      showPhone: false,
      showWebsite: true,
      address: '12 Secret Street, Claremont, Cape Town',
      area: 'Claremont, Cape Town',
      latitude: -33.9812345,
      longitude: 18.4654321,
      imageUrl: o.imageUrl ?? null,
      imagePublicId: o.imagePublicId ?? null,
      pageSlug: o.pageSlug ?? null,
      publicPageEnabled: o.publicPageEnabled ?? false,
      createdBy: userId,
      updatedBy: userId,
    },
  });
  const service = await prisma.vendorService.create({
    data: { vendorSpaceId: space.id, name: 'Wedding photography', category: 'PHOTOGRAPHY', operatingSchedule: SCHEDULE, createdBy: userId, updatedBy: userId },
  });
  const product = await prisma.product.create({
    data: { vendorServiceId: service.id, name: 'Full day', price: 15000, createdBy: userId, updatedBy: userId },
  });
  await prisma.productImage.createMany({
    data: [
      { productId: product.id, url: 'https://res.cloudinary.com/demo/image/upload/p2.jpg', position: 1 },
      { productId: product.id, url: 'https://res.cloudinary.com/demo/image/upload/p1.jpg', position: 0 },
    ],
  });
  return space;
};

// A unique, valid slug for this run.
let counter = 0;
export const freshSlug = (prefix = 'pg'): string => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const actorIds = (actors: Actor[]) => actors.map((a) => a.id);
