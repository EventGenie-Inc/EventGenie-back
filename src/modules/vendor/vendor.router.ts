import { Router, type Request, type Response, type NextFunction } from 'express';
import { vendorService, type VendorRouteScope } from './vendor.service.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  requireEventAdminOrVendor,
  requireTenantAdmin,
  requireVendorSpaceAccess,
  requireVendorSpaceOwner,
} from '../../shared/middleware/role.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { VENDOR_SPACE_STATES, type VendorSpaceState } from './vendor.repository.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { HttpError } from '../../shared/errors/http-error.js';

const router = Router();

// The list's state (Ticket 16, Round 1: the filter pill, ACTIVE by default;
// vendor.repository.ts's vendorSpaceStateWhere). The older
// includeArchived=true still means ALL when no state is sent.
const parseSpaceState = (query: Request['query']): VendorSpaceState => {
  const raw = query['state'];
  if (raw === undefined) return query['includeArchived'] === 'true' ? 'ALL' : 'ACTIVE';
  const state = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!(VENDOR_SPACE_STATES as readonly string[]).includes(state)) {
    throw new HttpError(400, `state must be one of ${VENDOR_SPACE_STATES.join(', ')}.`);
  }
  return state as VendorSpaceState;
};

// The URL's space (and service) a service or product must belong to.
const spaceScope = (req: Request): VendorRouteScope => ({ vendorSpaceId: req.params['vendorSpaceId'] as string });
const serviceScope = (req: Request): VendorRouteScope => ({
  vendorSpaceId: req.params['vendorSpaceId'] as string,
  vendorServiceId: req.params['serviceId'] as string,
});

// Every vendor route is authenticated; the guard needs req.user to let a
// SUPER_ADMIN through while the feature is off.
router.use(authenticate, requireFeature('vendors'));

// THE VENDOR ADMIN RULE on every /:vendorSpaceId route (services, products,
// vendor admins): an EVENT_VENDOR goes on only for a space they are linked
// to in their own organisation (404 otherwise); other roles are scoped by
// the service. Services and products are then held to the URL's space and
// service (VendorRouteScope), so a link to one space reaches no other.
router.param('vendorSpaceId', requireVendorSpaceAccess);

// ─────────────────────────────────────────
//  VENDOR SPACE
//  Base: /api/vendors
// ─────────────────────────────────────────

// GET /api/vendors?state=ACTIVE|LISTED|HIDDEN|ARCHIVED|ALL
// SUPER_ADMIN sees all, others see their own tenant's vendors (a vendor
// admin, the spaces they are linked to). Each space carries its state
// (LISTED, HIDDEN or ARCHIVED) and cardImageUrl (its first image, else
// null: the default card). An archived space is shown, never restored
// here: the organisation asks support (Ticket 16).
router.get('/', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const spaces = await vendorService.getAllSpaces(auth.user.role, auth.user.tenantId, parseSpaceState(req.query), auth.user.id);
    res.status(200).json({ status: 'ok', data: spaces });
  } catch (err) { next(err); }
});

// GET /api/vendors/nearby?latitude=xx&longitude=xx&radius=xx
// GET /api/vendors/nearby?eventId=xx&radius=xx
//
// DISCOVERY — deliberately cross-tenant (see vendor.service.ts). Two
// ways to search: raw coordinates, or an eventId (resolved through the
// normal tenant-scoped event lookup, then searched cross-tenant from
// its coordinates — see getNearbyVendorsForEvent's own comment).
router.get('/nearby', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const eventId = req.query['eventId'] as string | undefined;
    const radius = req.query['radius'] ? parseFloat(req.query['radius'] as string) : undefined;

    if (eventId) {
      const vendors = await vendorService.getNearbyVendorsForEvent(eventId, auth.user.role, auth.user.tenantId, radius);
      res.status(200).json({ status: 'ok', data: vendors });
      return;
    }

    const latitude = parseFloat(req.query['latitude'] as string);
    const longitude = parseFloat(req.query['longitude'] as string);

    if (isNaN(latitude) || isNaN(longitude)) {
      res.status(400).json({ status: 'error', message: 'Provide either eventId, or both latitude and longitude, as query params' });
      return;
    }

    const vendors = await vendorService.findNearbyVendors(latitude, longitude, auth.user.tenantId, radius);
    res.status(200).json({ status: 'ok', data: vendors });
  } catch (err) { next(err); }
});

// GET /api/vendors/browse
//
// General browse — the third discovery surface, alongside /nearby and
// the event-scoped variant. Cross-tenant, no location filter. Must be
// registered before /:id or Express would match "browse" as an :id
// value (same reason /nearby and /mine are registered up here too).
router.get('/browse', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const vendors = await vendorService.getBrowseVendors(auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: vendors });
  } catch (err) { next(err); }
});

// GET /api/vendors/discover/:id
//
// One vendor's public profile, opened by direct link: the same listing,
// the same roles and the same plan gate as /browse and /nearby (see
// vendor.service.ts's getPublicVendor). Archived or inactive: 404.
router.get('/discover/:id', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const vendor = await vendorService.getPublicVendor(req.params['id'] as string, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: vendor });
  } catch (err) { next(err); }
});

// GET /api/vendors/mine
//
// Self-service: a vendor user may now belong to several spaces
// (Vendor Space Follow-up, Task 1) — this is how the frontend gets the
// list to show a chooser. Any authenticated user may call it; a
// non-vendor role simply gets an empty list (they hold no memberships).
router.get('/mine', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const spaces = await vendorService.getMySpaces(auth.user.id, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: spaces });
  } catch (err) { next(err); }
});

// GET /api/vendors/:id
// getSpaceForViewer, not getSpaceById directly — an EVENT_VENDOR reads
// their own space via VendorSpaceUser membership here, not tenantId
// (see vendor.service.ts's own comment); every other role is unchanged.
router.get('/:id', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const space = await vendorService.getSpaceForViewer(req.params['id'] as string, auth.user.role, auth.user.tenantId, auth.user.id);
    res.status(200).json({ status: 'ok', data: space });
  } catch (err) { next(err); }
});

// POST /api/vendors
// Vendors don't self-onboard a new space — they're assigned to an existing
// one via POST /:vendorSpaceId/assign-user below.
router.post('/', requireTenantAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const space = await vendorService.createSpace(auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(201).json({ status: 'ok', data: space });
  } catch (err) { next(err); }
});

// PUT /api/vendors/:id
router.put('/:id', requireVendorSpaceOwner('id'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const space = await vendorService.updateSpace(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data: space });
  } catch (err) { next(err); }
});

// DELETE /api/vendors/:id
router.delete('/:id', requireVendorSpaceOwner('id'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await vendorService.archiveSpace(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', message: 'Vendor space archived' });
  } catch (err) { next(err); }
});

// RESTORING AN ARCHIVED SPACE: there is no request any more (Ticket 16,
// Round 1; Levy, 22 Dec). The organisation contacts support, and a super
// admin restores it (POST /api/admin/vendors/:id/reactivate). The old
// /:id/restore-eligibility, /:id/restore-request and
// /:id/cancel-restore-request routes are gone (the global 404).

// ─────────────────────────────────────────
//  VENDOR ADMINS OF A SPACE (vendor admins, 2026-12-14)
//
//  A vendor admin is a User with role EVENT_VENDOR, linked to the spaces
//  they manage through VendorSpaceUser. They join by a team invitation
//  naming their spaces (POST /api/users/invites, role EVENT_VENDOR,
//  vendorSpaceIds), or are linked here once they have an account. A link
//  is never a seat: the person is one, once (seat-tier-enforcement.util.ts).
//
//  GET    /:vendorSpaceId/users           { members, invitations }
//  POST   /:vendorSpaceId/users           { userId } link an existing vendor admin
//  DELETE /:vendorSpaceId/users/:userId   unlink (the account and its seat stay)
// ─────────────────────────────────────────
router.get('/:vendorSpaceId/users', requireTenantAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await vendorService.listVendorAdmins(req.params['vendorSpaceId'] as string, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

// POST /api/vendors/:vendorSpaceId/users
// Links an existing platform User (role EVENT_VENDOR) to this vendor
// space — many-to-many now (Vendor Space Follow-up, Task 1): a user may
// already manage other spaces, and a space may already have other
// users. Replaces the old single POST /:vendorSpaceId/assign-user
// (there was no real consumer yet, so no back-compat route is kept).
router.post('/:vendorSpaceId/users', requireTenantAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    if (!req.body.userId) throw new HttpError(400, 'userId is required');
    const membership = await vendorService.assignVendorUser(
      req.params['vendorSpaceId'] as string,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId,
      req.body.userId
    );
    res.status(201).json({ status: 'ok', data: membership });
  } catch (err) { next(err); }
});

// DELETE /api/vendors/:vendorSpaceId/users/:userId
// Removes a user's membership on this vendor space. Hard-deletes the
// join row (see schema comment on VendorSpaceUser) — this is a
// membership fact, not a soft-deletable business entity. The account and
// its seat stay until the person is suspended; removing their last space
// is allowed (they then see no spaces).
router.delete('/:vendorSpaceId/users/:userId', requireTenantAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await vendorService.unassignVendorUser(
      req.params['vendorSpaceId'] as string,
      auth.user.role,
      auth.user.tenantId,
      req.params['userId'] as string
    );
    res.status(200).json({ status: 'ok', message: 'User unassigned from vendor space' });
  } catch (err) { next(err); }
});

// ─────────────────────────────────────────
//  VENDOR SERVICES
//  Base: /api/vendors/:vendorSpaceId/services
// ─────────────────────────────────────────

// GET /api/vendors/:vendorSpaceId/services?includeArchived=true
router.get('/:vendorSpaceId/services', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const includeArchived = req.query['includeArchived'] === 'true';
    const services = await vendorService.getAllServices(req.params['vendorSpaceId'] as string, auth.user.role, auth.user.tenantId, includeArchived);
    res.status(200).json({ status: 'ok', data: services });
  } catch (err) { next(err); }
});

// GET /api/vendors/:vendorSpaceId/services/:id
router.get('/:vendorSpaceId/services/:id', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const service = await vendorService.getServiceById(req.params['id'] as string, auth.user.role, auth.user.tenantId, false, spaceScope(req));
    res.status(200).json({ status: 'ok', data: service });
  } catch (err) { next(err); }
});

// POST /api/vendors/:vendorSpaceId/services
router.post('/:vendorSpaceId/services', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const service = await vendorService.createService(
      req.params['vendorSpaceId'] as string,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId,
      req.body
    );
    res.status(201).json({ status: 'ok', data: service });
  } catch (err) { next(err); }
});

// PUT /api/vendors/:vendorSpaceId/services/:id
router.put('/:vendorSpaceId/services/:id', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const service = await vendorService.updateService(
      req.params['id'] as string,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId,
      req.body,
      spaceScope(req)
    );
    res.status(200).json({ status: 'ok', data: service });
  } catch (err) { next(err); }
});

// DELETE /api/vendors/:vendorSpaceId/services/:id
router.delete('/:vendorSpaceId/services/:id', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await vendorService.archiveService(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, spaceScope(req));
    res.status(200).json({ status: 'ok', message: 'Vendor service archived' });
  } catch (err) { next(err); }
});

// POST /api/vendors/:vendorSpaceId/services/:id/reactivate
//
// Gated by requireVendorSpaceOwner (not requireTenantAdmin): the PARENT
// space must be active for a child service restore to succeed (see
// vendor.service.ts's getServiceById), and that's exactly what this
// middleware already checks — it looks at the SPACE's archived state,
// not the service's, so an archived service under an active space
// still passes it correctly.
router.post('/:vendorSpaceId/services/:id/reactivate', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const service = await vendorService.reactivateService(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, spaceScope(req));
    res.status(200).json({ status: 'ok', data: service });
  } catch (err) { next(err); }
});

// ─────────────────────────────────────────
//  PRODUCTS
//  Base: /api/vendors/:vendorSpaceId/services/:serviceId/products
// ─────────────────────────────────────────

// GET /api/vendors/:vendorSpaceId/services/:serviceId/products?includeArchived=true
router.get('/:vendorSpaceId/services/:serviceId/products', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const includeArchived = req.query['includeArchived'] === 'true';
    const products = await vendorService.getAllProducts(req.params['serviceId'] as string, auth.user.role, auth.user.tenantId, includeArchived, spaceScope(req));
    res.status(200).json({ status: 'ok', data: products });
  } catch (err) { next(err); }
});

// GET /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.get('/:vendorSpaceId/services/:serviceId/products/:id', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const product = await vendorService.getProductById(req.params['id'] as string, auth.user.role, auth.user.tenantId, false, serviceScope(req));
    res.status(200).json({ status: 'ok', data: product });
  } catch (err) { next(err); }
});

// POST /api/vendors/:vendorSpaceId/services/:serviceId/products
router.post('/:vendorSpaceId/services/:serviceId/products', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const product = await vendorService.createProduct(
      req.params['serviceId'] as string,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId,
      req.body,
      spaceScope(req)
    );
    res.status(201).json({ status: 'ok', data: product });
  } catch (err) { next(err); }
});

// PUT /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.put('/:vendorSpaceId/services/:serviceId/products/:id', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const product = await vendorService.updateProduct(
      req.params['id'] as string,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId,
      req.body,
      serviceScope(req)
    );
    res.status(200).json({ status: 'ok', data: product });
  } catch (err) { next(err); }
});

// DELETE /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.delete('/:vendorSpaceId/services/:serviceId/products/:id', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await vendorService.archiveProduct(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, serviceScope(req));
    res.status(200).json({ status: 'ok', message: 'Product archived' });
  } catch (err) { next(err); }
});

// POST /api/vendors/:vendorSpaceId/services/:serviceId/products/:id/reactivate
router.post('/:vendorSpaceId/services/:serviceId/products/:id/reactivate', requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const product = await vendorService.reactivateProduct(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, serviceScope(req));
    res.status(200).json({ status: 'ok', data: product });
  } catch (err) { next(err); }
});

export default router;
