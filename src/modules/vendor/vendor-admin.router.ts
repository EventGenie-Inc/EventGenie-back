import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { vendorAdminService } from './vendor-admin.service.js';

// ─────────────────────────────────────────
//  VENDOR SPACES, THE SUPER ADMIN'S SIDE (vendor-admin.service.ts)
//  Base: /api/admin. Hidden from everyone else (the global 404).
//
//  GET  /vendors                                     ?state=ACTIVE|LISTED|HIDDEN|ARCHIVED|ALL&search=&tenantId=&page=&pageSize=
//  GET  /vendors/:id                                 one space, archived or not, every service and product
//  GET  /vendors/:id/services                        its services, archived ones included
//  GET  /vendors/:id/services/:serviceId/products    that service's products, archived ones included
//  POST /vendors/:id/reactivate                      restore it (audited; no email)
//
//  There is no restore request any more (Ticket 16, Round 1): the
//  organisation asks support, and a super admin restores the space here.
// ─────────────────────────────────────────

const router = Router();
// Behind the vendors flag like every vendor route (a super admin passes it).
const guard = [authenticate, requireFeature('vendors'), requireSuperAdminHidden];

router.get('/vendors', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorAdminService.list(req.query) });
  } catch (err) { next(err); }
});

router.get('/vendors/:id', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorAdminService.get(req.params['id'] as string) });
  } catch (err) { next(err); }
});

router.get('/vendors/:id/services', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorAdminService.services(req.params['id'] as string) });
  } catch (err) { next(err); }
});

router.get('/vendors/:id/services/:serviceId/products', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorAdminService.products(req.params['id'] as string, req.params['serviceId'] as string) });
  } catch (err) { next(err); }
});

router.post('/vendors/:id/reactivate', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await vendorAdminService.restore(req.params['id'] as string, auth.user) });
  } catch (err) { next(err); }
});

export default router;
