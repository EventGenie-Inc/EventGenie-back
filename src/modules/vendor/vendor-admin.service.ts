import { type PlatformRole } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { one, parseId, parsePaging, parseSearch } from '../admin-console/admin-console.service.js';
import { type Page } from '../admin-console/admin-console.types.js';
import { vendorAdminRepository } from './vendor-admin.repository.js';
import { vendorCardImageUrl, vendorRepository, vendorSpaceStateOf, withProductImages, VENDOR_SPACE_STATES, type VendorSpaceState } from './vendor.repository.js';
import { assertVendorSpaceRestorable, vendorSpaceRestoreCheck } from './vendor-tier-enforcement.util.js';
import { VENDOR_ERROR_CODES as CODES } from './vendor.types.js';

// ─────────────────────────────────────────
//  VENDOR SPACES, THE SUPER ADMIN'S SIDE (Ticket 16, Round 1; Levy, 22 Dec)
//
//  Like events in the console: every space, archived ones included,
//  filterable by state, each with its services and each service's products
//  one click away; and Restore on an archived one.
//
//  Archiving stays the organisation's (DELETE /api/vendors/:id). There is no
//  restore request: an organisation that wants a space back contacts
//  support, and a super admin restores it here. Nothing is emailed, and
//  there is no notification count (there is no notification service).
//
//  Restoring is held to the organisation's plan exactly as creating a space
//  is (the vendorMarketplace gate and maxVendorSpaces, 403 worded for the
//  organisation), under the same vendor-space lock, so a create and a
//  restore at once can't both pass a limit only one fits. isActive is left
//  as it was. One audit entry, VENDOR_SPACE_RESTORED.
// ─────────────────────────────────────────

export interface RestoreActor {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

type Query = Record<string, unknown>;

const notFound = (): HttpError => new HttpError(404, 'Vendor space not found');

const plainCoords = <T extends { latitude: unknown; longitude: unknown }>(space: T) => ({
  ...space,
  latitude: Number(space.latitude),
  longitude: Number(space.longitude),
});

const plainPrice = <T extends { price: unknown }>(product: T) => ({
  ...product,
  price: product.price === null ? null : Number(product.price),
});

const itemState = (row: { isArchived: boolean }): 'ACTIVE' | 'ARCHIVED' => (row.isArchived ? 'ARCHIVED' : 'ACTIVE');

// ?state=ACTIVE|LISTED|HIDDEN|ARCHIVED|ALL; every space when left out, as the
// console's event list shows every event.
const parseState = (query: Query): VendorSpaceState => {
  const raw = one(query, 'state')?.trim().toUpperCase();
  if (!raw) return 'ALL';
  if (!(VENDOR_SPACE_STATES as readonly string[]).includes(raw)) {
    throw new HttpError(400, `state must be one of ${VENDOR_SPACE_STATES.join(', ')}.`);
  }
  return raw as VendorSpaceState;
};

export const vendorAdminService = {
  // GET /api/admin/vendors?state&search&tenantId&page&pageSize: every space,
  // newest first; search matches the name or email.
  list: async (query: Query) => {
    const { page, pageSize, skip } = parsePaging(query);
    const filters = { state: parseState(query), terms: parseSearch(query), tenantId: parseId(query, 'tenantId') };
    const { rows, total } = await vendorAdminRepository.findSpaces(filters, skip, pageSize);
    const items = rows.map(({ _count, imageUrl, ...row }) => ({
      ...row,
      state: vendorSpaceStateOf(row),
      cardImageUrl: vendorCardImageUrl({ imageUrl }),
      serviceCount: _count.vendorServices,
    }));
    return { items, page, pageSize, total } satisfies Page<(typeof items)[number]>;
  },

  // GET /api/admin/vendors/:id: one space, archived or not, with its
  // organisation's active count and limit, whether restoring it would fit
  // now (canRestore, and the refusal's words when not), its vendor admins
  // and every service with every product (archived ones included, each with
  // its state).
  get: async (id: string) => {
    const space = await vendorAdminRepository.findSpace(id);
    if (!space) throw notFound();
    const check = space.tenantId ? await vendorSpaceRestoreCheck(space.tenantId) : null;
    const canRestore = space.isArchived && (check?.canRestore ?? true);
    return {
      ...plainCoords(space),
      state: vendorSpaceStateOf(space),
      cardImageUrl: vendorCardImageUrl(space),
      vendorServices: space.vendorServices.map((service) => ({
        ...service,
        state: itemState(service),
        products: service.products.map((product) => ({ ...withProductImages(plainPrice(product)), state: itemState(product) })),
      })),
      activeVendorSpaces: check?.activeVendorSpaces ?? null,
      maximumVendorSpaces: check?.maximumVendorSpaces ?? null,
      canRestore,
      restoreRefusal: space.isArchived && !canRestore ? check?.message ?? null : null,
    };
  },

  // GET /api/admin/vendors/:id/services: the space's services, archived ones
  // included, each with its state and how many active products it has.
  services: async (id: string) => {
    if (!(await vendorRepository.findSpaceRow(id))) throw notFound();
    const services = await vendorAdminRepository.findServices(id);
    return services.map(({ _count, ...service }) => ({ ...service, state: itemState(service), productCount: _count.products }));
  },

  // GET /api/admin/vendors/:id/services/:serviceId/products: the service's
  // products, archived ones included, each with its gallery (images,
  // coverImageUrl; Ticket 16, Round 11). A service of another space is the
  // same 404 as one that doesn't exist.
  products: async (id: string, serviceId: string) => {
    if (!(await vendorRepository.findSpaceRow(id))) throw notFound();
    if (!(await vendorAdminRepository.findServiceInSpace(serviceId, id))) throw new HttpError(404, 'Vendor service not found');
    const products = await vendorAdminRepository.findProducts(serviceId);
    return products.map((product) => ({ ...withProductImages(plainPrice(product)), state: itemState(product) }));
  },

  // POST /api/admin/vendors/:id/reactivate: restores an archived space, held
  // to the plan (403, worded for the organisation; 409 when it isn't
  // archived). One audit entry, VENDOR_SPACE_RESTORED. A platform-level
  // space (no organisation) has no plan to check. Nothing is emailed.
  restore: async (id: string, actor: RestoreActor) => {
    const space = await vendorRepository.findSpaceRow(id);
    if (!space) throw notFound();
    if (!space.isArchived) throw new HttpError(409, 'This vendor space is already active.', CODES.SPACE_NOT_ARCHIVED);

    await vendorRepository.withTransaction(async (tx) => {
      let activeCountBefore: number | null = null;
      if (space.tenantId) {
        await vendorRepository.lockVendorSpaces(tx, space.tenantId);
        activeCountBefore = await vendorRepository.countActiveSpacesForTenant(space.tenantId, tx);
        await assertVendorSpaceRestorable(space.tenantId, tx);
      }
      if (!(await vendorRepository.restoreSpace(tx, id, actor.id))) {
        throw new HttpError(409, 'This vendor space is already active.', CODES.SPACE_NOT_ARCHIVED);
      }
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: space.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_RESTORED,
          details: { vendorSpaceId: id, vendorSpaceName: space.name, activeCountBefore },
        },
        tx
      );
    });
    return vendorAdminService.get(id);
  },
};
