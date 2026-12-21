import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { vendorRestoreService } from './vendor-restore.service.js';

// ─────────────────────────────────────────
//  VENDOR SPACES, THE SUPER ADMIN'S SIDE (vendor-restore.service.ts)
//  Base: /api/admin. Hidden from everyone else (the global 404).
//
//  GET  /vendor-restore-requests/pending-count   { count }
//  GET  /vendor-restore-requests                 ?status=PENDING|APPROVED|REJECTED|CANCELLED|ALL&cursor=&limit=
//  GET  /vendor-restore-requests/:requestId      one request, with eligibility and its decisions' audit
//  POST /vendor-restore-requests/:requestId/approve   { note? }
//  POST /vendor-restore-requests/:requestId/reject    { reason }
//  GET  /vendors/:id                              one space, archived or not
//  POST /vendors/:id/reactivate                   restore it directly
// ─────────────────────────────────────────

const router = Router();
// Behind the vendors flag like every vendor route (a super admin passes it).
const guard = [authenticate, requireFeature('vendors'), requireSuperAdminHidden];

// Above /vendor-restore-requests/:requestId, which would match it.
router.get('/vendor-restore-requests/pending-count', ...guard, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: { count: await vendorRestoreService.pendingCount() } });
  } catch (err) { next(err); }
});

router.get('/vendor-restore-requests', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.list(req.query) });
  } catch (err) { next(err); }
});

router.get('/vendor-restore-requests/:requestId', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.get(req.params['requestId'] as string) });
  } catch (err) { next(err); }
});

router.post('/vendor-restore-requests/:requestId/approve', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.approve(req.params['requestId'] as string, auth.user, req.body) });
  } catch (err) { next(err); }
});

router.post('/vendor-restore-requests/:requestId/reject', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.reject(req.params['requestId'] as string, auth.user, req.body) });
  } catch (err) { next(err); }
});

router.get('/vendors/:id', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.adminVendor(req.params['id'] as string) });
  } catch (err) { next(err); }
});

router.post('/vendors/:id/reactivate', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await vendorRestoreService.reactivateByAdmin(req.params['id'] as string, auth.user) });
  } catch (err) { next(err); }
});

export default router;
