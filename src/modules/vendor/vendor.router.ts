import {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { vendorService } from "./vendor.service.js";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import {
  requireEventAdminOrVendor,
  requireTenantAdmin,
  requireSuperAdmin,
  requireVendorSpaceOwner,
} from "../../shared/middleware/role.middleware.js";
import { requireFeature } from "../../shared/middleware/feature.middleware.js";
import { type AuthenticatedRequest } from "../../shared/types/common.types.js";
import { HttpError } from "../../shared/errors/http-error.js";
import { PlatformRole } from "@prisma/client";
import { requireRole } from "../../shared/middleware/role.middleware.js";
import { vendorRestoreService } from "./vendor-restore.service.js";

const router = Router();

// Every vendor route is authenticated; the guard needs req.user to let a
// SUPER_ADMIN through while the feature is off.
router.use(authenticate, requireFeature("vendors"));

const requireTenantVendorRole = requireRole(
  PlatformRole.TENANT_ADMIN,
  PlatformRole.EVENT_ADMIN,
  PlatformRole.EVENT_VENDOR,
);

// ─────────────────────────────────────────
//  VENDOR SPACE
//  Base: /api/vendors
// ─────────────────────────────────────────

// GET /api/vendors?includeArchived=true
// SUPER_ADMIN sees all, others see their own tenant's vendors —
// includeArchived lets a tenant admin see (and then restore) their own
// archived spaces, same pattern as guest-event.router.ts's list route.
router.get(
  "/",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const includeArchived = req.query["includeArchived"] === "true";
      const spaces = await vendorService.getAllSpaces(
        auth.user.role,
        auth.user.tenantId,
        includeArchived,
      );
      res.status(200).json({ status: "ok", data: spaces });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/vendors/nearby?latitude=xx&longitude=xx&radius=xx
// GET /api/vendors/nearby?eventId=xx&radius=xx
//
// DISCOVERY — deliberately cross-tenant (see vendor.service.ts). Two
// ways to search: raw coordinates, or an eventId (resolved through the
// normal tenant-scoped event lookup, then searched cross-tenant from
// its coordinates — see getNearbyVendorsForEvent's own comment).
router.get(
  "/nearby",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const eventId = req.query["eventId"] as string | undefined;
      const radius = req.query["radius"]
        ? parseFloat(req.query["radius"] as string)
        : undefined;

      if (eventId) {
        const vendors = await vendorService.getNearbyVendorsForEvent(
          eventId,
          auth.user.role,
          auth.user.tenantId,
          radius,
        );
        res.status(200).json({ status: "ok", data: vendors });
        return;
      }

      const latitude = parseFloat(req.query["latitude"] as string);
      const longitude = parseFloat(req.query["longitude"] as string);

      if (isNaN(latitude) || isNaN(longitude)) {
        res.status(400).json({
          status: "error",
          message:
            "Provide either eventId, or both latitude and longitude, as query params",
        });
        return;
      }

      const vendors = await vendorService.findNearbyVendors(
        latitude,
        longitude,
        auth.user.tenantId,
        radius,
      );
      res.status(200).json({ status: "ok", data: vendors });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/vendors/browse
//
// General browse — the third discovery surface, alongside /nearby and
// the event-scoped variant. Cross-tenant, no location filter. Must be
// registered before /:id or Express would match "browse" as an :id
// value (same reason /nearby and /mine are registered up here too).
router.get(
  "/browse",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const vendors = await vendorService.getBrowseVendors(auth.user.tenantId);
      res.status(200).json({ status: "ok", data: vendors });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/vendors/mine
//
// Self-service: a vendor user may now belong to several spaces
// (Vendor Space Follow-up, Task 1) — this is how the frontend gets the
// list to show a chooser. Any authenticated user may call it; a
// non-vendor role simply gets an empty list (they hold no memberships).
router.get("/mine", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const spaces = await vendorService.getMySpaces(auth.user.id);
    res.status(200).json({ status: "ok", data: spaces });
  } catch (err) {
    next(err);
  }
});

// GET /api/vendors/:id
// getSpaceForViewer, not getSpaceById directly — an EVENT_VENDOR reads
// their own space via VendorSpaceUser membership here, not tenantId
// (see vendor.service.ts's own comment); every other role is unchanged.
router.get(
  "/:id",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const space = await vendorService.getSpaceForViewer(
        req.params["id"] as string,
        auth.user.role,
        auth.user.tenantId,
        auth.user.id,
      );
      res.status(200).json({ status: "ok", data: space });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors
// Vendors don't self-onboard a new space — they're assigned to an existing
// one via POST /:vendorSpaceId/assign-user below.
router.post(
  "/",
  requireTenantAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const space = await vendorService.createSpace(
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(201).json({ status: "ok", data: space });
    } catch (err) {
      next(err);
    }
  },
);

// PUT /api/vendors/:id
router.put(
  "/:id",
  requireVendorSpaceOwner("id"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const space = await vendorService.updateSpace(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(200).json({ status: "ok", data: space });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/vendors/:id
router.delete(
  "/:id",
  requireVendorSpaceOwner("id"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      await vendorService.archiveSpace(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", message: "Vendor space archived" });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:id/reactivate
//
// Direct reactivation is a Super Admin support fallback. Tenant users
// must use the persisted restore-request workflow below.
router.post(
  "/:id/reactivate",
  requireSuperAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const space = await vendorRestoreService.reactivateByAdmin(
        req.params["id"] as string,
        auth.user,
      );
      res.status(200).json({ status: "ok", data: space });
    } catch (err) {
      next(err);
    }
  },
);

// Tenant-side restore workflow. EVENT_VENDOR access is membership-checked
// in the service, including for archived spaces.
router.get(
  "/:id/restore-eligibility",
  requireTenantVendorRole,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      res.status(200).json({
        status: "ok",
        data: await vendorRestoreService.eligibility(
          req.params["id"] as string,
          auth.user,
        ),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/:id/restore-request",
  requireTenantVendorRole,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const result = await vendorRestoreService.request(
        req.params["id"] as string,
        auth.user,
        req.body,
      );
      res
        .status(result.created ? 201 : 200)
        .json({ status: "ok", data: result.request });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/:id/cancel-restore-request",
  requireTenantVendorRole,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      await vendorRestoreService.cancel(req.params["id"] as string, auth.user);
      res.status(200).json({ status: "ok", data: null });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:vendorSpaceId/users
// Links an existing platform User (role EVENT_VENDOR) to this vendor
// space — many-to-many now (Vendor Space Follow-up, Task 1): a user may
// already manage other spaces, and a space may already have other
// users. Replaces the old single POST /:vendorSpaceId/assign-user
// (there was no real consumer yet, so no back-compat route is kept).
router.post(
  "/:vendorSpaceId/users",
  requireTenantAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      if (!req.body.userId) throw new HttpError(400, "userId is required");
      const membership = await vendorService.assignVendorUser(
        req.params["vendorSpaceId"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body.userId,
      );
      res.status(201).json({ status: "ok", data: membership });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/vendors/:vendorSpaceId/users/:userId
// Removes a user's membership on this vendor space. Hard-deletes the
// join row (see schema comment on VendorSpaceUser) — this is a
// membership fact, not a soft-deletable business entity.
router.delete(
  "/:vendorSpaceId/users/:userId",
  requireTenantAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      await vendorService.unassignVendorUser(
        req.params["vendorSpaceId"] as string,
        auth.user.role,
        auth.user.tenantId,
        req.params["userId"] as string,
      );
      res
        .status(200)
        .json({ status: "ok", message: "User unassigned from vendor space" });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────
//  VENDOR SERVICES
//  Base: /api/vendors/:vendorSpaceId/services
// ─────────────────────────────────────────

// GET /api/vendors/:vendorSpaceId/services?includeArchived=true
router.get(
  "/:vendorSpaceId/services",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const includeArchived = req.query["includeArchived"] === "true";
      const services = await vendorService.getAllServices(
        req.params["vendorSpaceId"] as string,
        auth.user.role,
        auth.user.tenantId,
        includeArchived,
      );
      res.status(200).json({ status: "ok", data: services });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/vendors/:vendorSpaceId/services/:id
router.get(
  "/:vendorSpaceId/services/:id",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const service = await vendorService.getServiceById(
        req.params["id"] as string,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", data: service });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:vendorSpaceId/services
router.post(
  "/:vendorSpaceId/services",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const service = await vendorService.createService(
        req.params["vendorSpaceId"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(201).json({ status: "ok", data: service });
    } catch (err) {
      next(err);
    }
  },
);

// PUT /api/vendors/:vendorSpaceId/services/:id
router.put(
  "/:vendorSpaceId/services/:id",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const service = await vendorService.updateService(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(200).json({ status: "ok", data: service });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/vendors/:vendorSpaceId/services/:id
router.delete(
  "/:vendorSpaceId/services/:id",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      await vendorService.archiveService(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
      );
      res
        .status(200)
        .json({ status: "ok", message: "Vendor service archived" });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:vendorSpaceId/services/:id/reactivate
//
// Gated by requireVendorSpaceOwner (not requireTenantAdmin): the PARENT
// space must be active for a child service restore to succeed (see
// vendor.service.ts's getServiceById), and that's exactly what this
// middleware already checks — it looks at the SPACE's archived state,
// not the service's, so an archived service under an active space
// still passes it correctly.
router.post(
  "/:vendorSpaceId/services/:id/reactivate",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const service = await vendorService.reactivateService(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", data: service });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────
//  PRODUCTS
//  Base: /api/vendors/:vendorSpaceId/services/:serviceId/products
// ─────────────────────────────────────────

// GET /api/vendors/:vendorSpaceId/services/:serviceId/products?includeArchived=true
router.get(
  "/:vendorSpaceId/services/:serviceId/products",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const includeArchived = req.query["includeArchived"] === "true";
      const products = await vendorService.getAllProducts(
        req.params["serviceId"] as string,
        auth.user.role,
        auth.user.tenantId,
        includeArchived,
      );
      res.status(200).json({ status: "ok", data: products });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.get(
  "/:vendorSpaceId/services/:serviceId/products/:id",
  requireEventAdminOrVendor,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const product = await vendorService.getProductById(
        req.params["id"] as string,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", data: product });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:vendorSpaceId/services/:serviceId/products
router.post(
  "/:vendorSpaceId/services/:serviceId/products",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const product = await vendorService.createProduct(
        req.params["serviceId"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(201).json({ status: "ok", data: product });
    } catch (err) {
      next(err);
    }
  },
);

// PUT /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.put(
  "/:vendorSpaceId/services/:serviceId/products/:id",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const product = await vendorService.updateProduct(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
        req.body,
      );
      res.status(200).json({ status: "ok", data: product });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/vendors/:vendorSpaceId/services/:serviceId/products/:id
router.delete(
  "/:vendorSpaceId/services/:serviceId/products/:id",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      await vendorService.archiveProduct(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", message: "Product archived" });
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/vendors/:vendorSpaceId/services/:serviceId/products/:id/reactivate
router.post(
  "/:vendorSpaceId/services/:serviceId/products/:id/reactivate",
  requireVendorSpaceOwner("vendorSpaceId"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req as AuthenticatedRequest;
      const product = await vendorService.reactivateProduct(
        req.params["id"] as string,
        auth.user.id,
        auth.user.role,
        auth.user.tenantId,
      );
      res.status(200).json({ status: "ok", data: product });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
