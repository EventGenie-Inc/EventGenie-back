import { Router, type Request, type Response, type NextFunction } from 'express';
import { vendorService, type VendorRouteScope } from './vendor.service.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import {
  requireEventAdminOrVendor,
  requireTenantAdmin,
  requireVendorManagement,
  requireVendorSpaceAccess,
  requireVendorSpaceOwner,
} from '../../shared/middleware/role.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { VENDOR_SPACE_STATES, type VendorSpaceState } from './vendor.repository.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { canAccessEvents } from '../../shared/utils/event-access.util.js';
import { parseCoordinates, parseDiscoveryQuery } from './vendor-discovery-query.util.js';
import { vendorCategoryList } from './vendor-categories.js';
import { DEFAULT_PAGE_SIZE } from './vendor-discovery.js';
import { recordAction, recordAppearances } from '../analytics/analytics-recorder.js';
import { vendorPageService, type VendorPageActor } from '../vendor-page/vendor-page.service.js';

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
//  DISCOVERY (Ticket 16, Round 6): Browse, Nearby and one profile, all
//  through the one engine (vendor-discovery.ts), deliberately cross-tenant
//  (see vendor.service.ts). The query parameters are
//  vendor-discovery-query.util.ts's: q, category, latitude and longitude,
//  region, radius, page and pageSize. Each search answers
//  { status, data: [listings], page: { page, pageSize, total } }; pageSize
//  is null when no paging was asked for (every result). Registered before
//  /:id, or Express would match "browse" as an :id. Each vendor
//  shown is counted as an appearance (countShown), a profile as a view
//  (source APP_DISCOVERY; Ticket 18, Round 5).
// ─────────────────────────────────────────

// The app shows DEFAULT_PAGE_SIZE vendors at a time (the frontend's
// VENDOR_SEARCH_PAGE_SIZE), so an answer counts no more than its first that
// many, however many were sent: a search without paging sends every one
// (Levy, 26 Dec).
const countShown = (req: Request, items: { id: string }[]): void =>
  recordAppearances(req, 'VENDOR', items.slice(0, DEFAULT_PAGE_SIZE), 'APP_DISCOVERY');

const searcherOf = (req: Request) => {
  const { user } = req as AuthenticatedRequest;
  return { role: user.role, tenantId: user.tenantId };
};

// GET /api/vendors/categories: the service categories and their labels, for
// the category filter (and the service form).
router.get('/categories', requireEventAdminOrVendor, (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', data: vendorCategoryList() });
});

// GET /api/vendors/nearby?latitude&longitude[&radius][&q&category&page&pageSize]
// GET /api/vendors/nearby?eventId[&radius][&q&category&page&pageSize]
//
// Nearest first. By coordinates, or by an eventId (resolved through the
// normal tenant-scoped event lookup and held to the EVENT's plan, the Event
// Pass exception, then searched cross-tenant from its first day's venue; see
// getNearbyVendorsForEvent). No radius: every ring, nothing left out; a
// radius is a hard cap.
router.get('/nearby', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const eventId = typeof req.query['eventId'] === 'string' && req.query['eventId'] ? req.query['eventId'] : undefined;

    if (eventId) {
      // By an event: only for someone who may reach the organisation's
      // events, never a vendor admin (event-access.util.ts, Ticket 23). The
      // standard 403, before the event is looked up.
      if (!canAccessEvents(auth.user.role)) throw new HttpError(403, 'You do not have permission to access this resource');
      const query = parseDiscoveryQuery(req.query, { eventLocated: true });
      const result = await vendorService.getNearbyVendorsForEvent(eventId, auth.user.role, auth.user.tenantId, query);
      countShown(req, result.items);
      res.status(200).json({ status: 'ok', data: result.items, page: result.page });
      return;
    }

    const query = parseDiscoveryQuery(req.query);
    if (!query.location || !('latitude' in query.location)) {
      res.status(400).json({ status: 'error', message: 'Provide either eventId, or both latitude and longitude, as query params' });
      return;
    }
    const result = await vendorService.searchVendors(query, searcherOf(req));
    countShown(req, result.items);
    res.status(200).json({ status: 'ok', data: result.items, page: result.page });
  } catch (err) { next(err); }
});

// GET /api/vendors/browse[?q&category&latitude&longitude|region&radius&page&pageSize]
//
// The whole marketplace, by name; with coordinates, nearest first exactly as
// /nearby (the same engine and gate: the same inputs give the same results).
router.get('/browse', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await vendorService.searchVendors(parseDiscoveryQuery(req.query), searcherOf(req));
    countShown(req, result.items);
    res.status(200).json({ status: 'ok', data: result.items, page: result.page });
  } catch (err) { next(err); }
});

// GET /api/vendors/discover/:id[?latitude&longitude]
//
// One vendor's public profile, opened by direct link: the same engine,
// listing, roles and plan gate as /browse and /nearby (with distanceKm and
// ringKm when a location is sent). Not findable: 404.
router.get('/discover/:id', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const vendor = await vendorService.getPublicVendor(req.params['id'] as string, searcherOf(req), parseCoordinates(req.query));
    recordAction(req, { subjectType: 'VENDOR', subjectId: vendor.id }, 'VIEW', 'APP_DISCOVERY');
    res.status(200).json({ status: 'ok', data: vendor });
  } catch (err) { next(err); }
});

// ─────────────────────────────────────────
//  EVERYTHING BELOW IS MANAGEMENT (Ticket 23; Levy, 24 Dec): an event
//  admin only discovers vendors, the four routes above. Every route from
//  here on, read or write, and any added later, refuses them with the
//  standard 403 (requireVendorManagement), before a space is looked up, so
//  the answer says nothing about which spaces exist. Tenant admins, vendor
//  admins and super admins go on to each route's own guard, as before.
//  Add a discovery route ABOVE this line, never below it.
// ─────────────────────────────────────────
router.use(requireVendorManagement);

// ─────────────────────────────────────────
//  VENDOR SPACE
//  Base: /api/vendors
// ─────────────────────────────────────────

// GET /api/vendors?state=ACTIVE|LISTED|HIDDEN|ARCHIVED|ALL
// SUPER_ADMIN sees all, others see their own tenant's vendors (a vendor
// admin, the spaces they are linked to). Each space carries its state
// (LISTED, HIDDEN or ARCHIVED) and cardImageUrl (its image, else
// null: the default card). An archived space is shown, never restored
// here: the organisation asks support (Ticket 16). Registered after
// discovery since Ticket 23: an event admin doesn't list the
// organisation's own vendors.
router.get('/', requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const spaces = await vendorService.getAllSpaces(auth.user.role, auth.user.tenantId, parseSpaceState(req.query), auth.user.id);
    res.status(200).json({ status: 'ok', data: spaces });
  } catch (err) { next(err); }
});

// GET /api/vendors/mine
//
// Self-service: a vendor user may now belong to several spaces
// (Vendor Space Follow-up, Task 1) — this is how the frontend gets the
// list to show a chooser. A super admin or tenant admin may call it too
// and simply gets an empty list (they hold no memberships); an event admin
// is refused like every management route (Ticket 23).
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
//  THE SPACE'S PUBLIC PAGE (Ticket 21; vendor-page.service.ts)
//
//  GET /:vendorSpaceId/page                 { enabled, slug, suggestedSlug, shareUrl, planAllows, live }
//  PUT /:vendorSpaceId/page                 { enabled?, slug? } → the same
//  GET /:vendorSpaceId/page/slug-check?slug { slug, available, reason, message }
//
//  A tenant admin of the space's organisation, one of the space's own
//  vendor admins, or a super admin (requireVendorSpaceOwner); behind
//  publicWebsite, since the page is read through the public API. Changes
//  are recorded in the audit log (VENDOR_PAGE_UPDATED).
// ─────────────────────────────────────────
const pageActor = (req: Request): VendorPageActor => {
  const { user } = req as AuthenticatedRequest;
  return { userId: user.id, role: user.role, tenantId: user.tenantId };
};

router.get('/:vendorSpaceId/page/slug-check', requireFeature('publicWebsite'), requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await vendorPageService.checkSlug(req.params['vendorSpaceId'] as string, pageActor(req), req.query['slug']);
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.get('/:vendorSpaceId/page', requireFeature('publicWebsite'), requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const view = await vendorPageService.getSettings(req.params['vendorSpaceId'] as string, pageActor(req));
    res.status(200).json({ status: 'ok', data: view });
  } catch (err) { next(err); }
});

router.put('/:vendorSpaceId/page', requireFeature('publicWebsite'), requireVendorSpaceOwner('vendorSpaceId'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const view = await vendorPageService.updateSettings(req.params['vendorSpaceId'] as string, pageActor(req), req.body);
    res.status(200).json({ status: 'ok', data: view });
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
