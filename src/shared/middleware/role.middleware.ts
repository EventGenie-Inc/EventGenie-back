import { type Request, type Response, type NextFunction } from 'express';
import { PlatformRole } from '@prisma/client';
import prisma from '../prisma/prisma.client.js';
import { ROUTE_NOT_FOUND_BODY } from './feature.middleware.js';
import { vendorRepository } from '../../modules/vendor/vendor.repository.js';
import { EVENT_ACCESS_ROLES, canAccessEvents } from '../utils/event-access.util.js';

// ─────────────────────────────────────────
//  ROLE MIDDLEWARE
//
//  Layer 2 — applied to specific routes
//  AFTER the authenticate middleware.
//
//  Usage:
//  router.get(
//    '/admin/tenants',
//    authenticate,
//    requireRole(PlatformRole.SUPER_ADMIN),
//    controller
//  );
//
//  Multiple roles can be passed:
//  requireRole(PlatformRole.SUPER_ADMIN, PlatformRole.TENANT_ADMIN)
// ─────────────────────────────────────────
export const requireRole = (...allowedRoles: PlatformRole[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        status: 'error',
        message: 'Not authenticated',
      });
      return;
    }

    const userRole = req.user.role as PlatformRole;

    if (!allowedRoles.includes(userRole)) {
      res.status(403).json({
        status: 'error',
        message: 'You do not have permission to access this resource',
      });
      return;
    }

    next();
  };
};

// ─────────────────────────────────────────
//  CONVENIENCE GUARDS
//
//  Pre-composed role checks for the most
//  common access patterns across the platform.
//  Import and use directly on routes.
// ─────────────────────────────────────────

// Only the platform owner
export const requireSuperAdmin = requireRole(PlatformRole.SUPER_ADMIN);

// Only the platform owner, and hidden from everyone else: the global 404
// body rather than a 403, so the route's existence isn't confirmed (the
// way requireFeature hides a switched-off feature). For platform
// operations screens a tenant never has, like system health.
export const requireSuperAdminHidden = (req: Request, res: Response, next: NextFunction): void => {
  if (req.user?.role === PlatformRole.SUPER_ADMIN) {
    next();
    return;
  }
  res.status(404).json(ROUTE_NOT_FOUND_BODY);
};

// Platform owner or tenant admin
export const requireTenantAdmin = requireRole(
  PlatformRole.SUPER_ADMIN,
  PlatformRole.TENANT_ADMIN
);

// THE EVENT ROUTES' GUARD: whoever may reach an organisation's events
// (event-access.util.ts: super admins, tenant admins, event admins; never a
// vendor admin, Ticket 23). On every event route and sub-route. The
// standard 403.
export const requireEventAdmin = requireRole(...EVENT_ACCESS_ROLES);

// requireEventAdmin, hidden: any other role gets the global 404 body rather
// than a 403, like requireSuperAdminHidden. For a route whose very
// existence says something about guests' private files (a guest's
// document link), so no other caller can tell it from one that isn't there.
export const requireEventAdminHidden = (req: Request, res: Response, next: NextFunction): void => {
  if (canAccessEvents(req.user?.role)) {
    next();
    return;
  }
  res.status(404).json(ROUTE_NOT_FOUND_BODY);
};

// MANAGING VENDORS (Ticket 23; Levy, 24 Dec): everyone who may reach the
// vendor routes except an event admin, who only discovers vendors (browse,
// nearby, a discover profile, the categories). Applied once, in
// vendor.router.ts, to every route after discovery: the organisation's own
// vendor list, a space, its services, products, page and vendor admins,
// reads and writes alike; and to a vendor picture's upload signature
// (upload.router.ts). The standard 403. (It replaces requireVendor, which
// held the same three roles.)
export const requireVendorManagement = requireRole(
  PlatformRole.SUPER_ADMIN,
  PlatformRole.TENANT_ADMIN,
  PlatformRole.EVENT_VENDOR
);

// Event admins plus vendors: vendor discovery, an unsaved upload's release,
// and GET /api/events (where a vendor admin gets an empty list; they reach
// no event, event-access.util.ts).
export const requireEventAdminOrVendor = requireRole(
  PlatformRole.SUPER_ADMIN,
  PlatformRole.TENANT_ADMIN,
  PlatformRole.EVENT_ADMIN,
  PlatformRole.EVENT_VENDOR
);

// ─────────────────────────────────────────
//  Ownership-aware guard for vendor self-service.
//
//  A security audit found the previous version of this function
//  ineffective: it passed EVERY TENANT_ADMIN through unconditionally,
//  without checking that the vendor space in the route param actually
//  belongs to that admin's tenant — a Tenant B admin could pass this
//  guard on Tenant A's vendor space. Fixed here by actually looking the
//  space up and comparing tenantId, same as every other module's
//  tenant-scoping (event.service.ts's getById, etc.) — this is the one
//  role-middleware in the codebase that needs to be DB-aware to do that,
//  same as authenticate() in this same directory already is.
//
//  SUPER_ADMIN always passes (that's the role's purpose — no tenant of
//  its own to check against).
//  TENANT_ADMIN passes only if the space belongs to their own tenant.
//  EVENT_VENDOR passes only if they are a MEMBER of the space in the
//  route param — checked through the VendorSpaceUser join table
//  (Vendor Space Follow-up batch: a vendor user can now belong to
//  several spaces, so this can no longer be a single-FK comparison) —
//  AND the space is in their own organisation (the vendor admin rule,
//  vendor.repository.ts, since 2026-12-14) AND that space isn't archived (an archived space's own EVENT_VENDOR
//  member shouldn't be able to act on it — restoring it is a
//  tenant-admin-level action, see vendor.router.ts's reactivate routes).
//
//  A mismatch on either branch returns 404, not 403 — per STEERING's
//  cross-tenant rule, confirming a vendor space exists in another
//  tenant (or isn't yours) is itself a leak.
//
//  Usage:
//  router.put('/:id', authenticate, requireVendorSpaceOwner('id'), controller)
// ─────────────────────────────────────────
export const requireVendorSpaceOwner = (paramName: string) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({
        status: 'error',
        message: 'Not authenticated',
      });
      return;
    }

    const userRole = req.user.role as PlatformRole;

    if (userRole === PlatformRole.SUPER_ADMIN) {
      next();
      return;
    }

    const vendorSpaceId = req.params[paramName] as string | undefined;
    if (!vendorSpaceId) {
      res.status(400).json({
        status: 'error',
        message: `Missing route parameter '${paramName}'`,
      });
      return;
    }

    if (userRole === PlatformRole.EVENT_VENDOR) {
      // The vendor admin rule (vendor.repository.ts): linked to this active
      // space, in their own organisation. Read per request, not from
      // req.user (see auth.middleware.ts's comment on why).
      const space = await vendorRepository.findSpaceForVendorAdmin(vendorSpaceId, { id: req.user.id, tenantId: req.user.tenantId });
      if (space) {
        next();
        return;
      }
      res.status(404).json({ status: 'error', message: 'Vendor space not found' });
      return;
    }

    if (userRole === PlatformRole.TENANT_ADMIN) {
      const space = await prisma.vendorSpace.findFirst({
        where: { id: vendorSpaceId, isArchived: false, tenantId: req.user.tenantId },
        select: { id: true },
      });
      if (space) {
        next();
        return;
      }
      res.status(404).json({ status: 'error', message: 'Vendor space not found' });
      return;
    }

    res.status(403).json({
      status: 'error',
      message: 'You do not have permission to access this resource',
    });
  };
};

// ─────────────────────────────────────────
//  Vendor admins' reads (vendor admins, 2026-12-14).
//
//  For every route under /api/vendors/:vendorSpaceId (router.param in
//  vendor.router.ts): an EVENT_VENDOR goes on only when the vendor admin
//  rule lets them reach that space (linked to it, in their own
//  organisation, not archived); 404 otherwise, as requireVendorSpaceOwner.
//  Every other role passes here: the service scopes them to their
//  organisation (getSpaceById).
// ─────────────────────────────────────────
export const requireVendorSpaceAccess = async (req: Request, res: Response, next: NextFunction, vendorSpaceId: string): Promise<void> => {
  try {
    if (req.user?.role !== PlatformRole.EVENT_VENDOR) {
      next();
      return;
    }
    const space = await vendorRepository.findSpaceForVendorAdmin(vendorSpaceId, { id: req.user.id, tenantId: req.user.tenantId });
    if (space) {
      next();
      return;
    }
    res.status(404).json({ status: 'error', message: 'Vendor space not found' });
  } catch (err) {
    next(err);
  }
};
