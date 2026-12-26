import { Router, type NextFunction, type Request, type Response } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireEventAdmin, requireSuperAdminHidden, requireVendorManagement } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { analyticsReadService, type AnalyticsReader } from './analytics-read.service.js';

// ─────────────────────────────────────────
//  THE NUMBERS, signed in (Ticket 18, Round 5; publicWebsite)
//
//  GET /api/analytics/summary       the caller's organisation, as far as
//                                   their role sees it
//  GET /api/analytics/events/:id    one event (never a vendor admin: 403)
//  GET /api/analytics/vendors/:id   one vendor (never an event admin: 403)
//  GET /api/admin/analytics         every organisation (super admin only;
//                                   anyone else gets the global 404)
//
//  All take from and to (YYYY-MM-DD, South African days, both included; the
//  last 30 days by default, 366 at most). Who sees what is
//  analytics-read.service.ts's.
// ─────────────────────────────────────────

const readerOf = (req: Request): AnalyticsReader => {
  const { user } = req as AuthenticatedRequest;
  return { id: user.id, role: user.role, tenantId: user.tenantId };
};

const answer = (read: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    res.status(200).json({ status: 'ok', data: await read(req) });
  } catch (err) { next(err); }
};

export const analyticsRouter = Router();
analyticsRouter.use(authenticate, requireFeature('publicWebsite'));
analyticsRouter.get('/summary', answer((req) => analyticsReadService.getSummary(readerOf(req), req.query)));
analyticsRouter.get('/events/:id', requireEventAdmin, answer((req) => analyticsReadService.getEvent(req.params['id'] as string, readerOf(req), req.query)));
analyticsRouter.get('/vendors/:id', requireVendorManagement, answer((req) => analyticsReadService.getVendor(req.params['id'] as string, readerOf(req), req.query)));

export const analyticsAdminRouter = Router();
analyticsAdminRouter.get('/', authenticate, requireSuperAdminHidden, answer((req) => analyticsReadService.getAdmin(req.query)));
