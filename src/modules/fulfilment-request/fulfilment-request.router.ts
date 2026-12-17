import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { fulfilmentRequestService } from './fulfilment-request.service.js';

// ─────────────────────────────────────────
//  SMS FULFILMENT REQUESTS, SUPER ADMIN ONLY (Ticket 14, Round 7b; anyone
//  else gets the global 404). See fulfilment-request.service.ts.
//
//  Mounted at /api/admin:
//  GET  /fulfilment-requests/processing                 { count, items }:
//       every organisation's PROCESSING requests, newest first
//  POST /fulfilment-requests/:id/mark-replenished       { note? } ->
//       { request, alreadyFulfilled }
//  GET  /tenants/:tenantId/fulfilment-requests[?status] one organisation's,
//       newest first
//
//  Guards on each route, not router.use, so another /api/admin router's
//  path passes straight through.
// ─────────────────────────────────────────

const router = Router();
const guard = [authenticate, requireSuperAdminHidden];

router.get('/fulfilment-requests/processing', ...guard, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await fulfilmentRequestService.listProcessing() });
  } catch (err) { next(err); }
});

router.post('/fulfilment-requests/:id/mark-replenished', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { user } = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await fulfilmentRequestService.markReplenished(req.params['id'] as string, user.id, req.body) });
  } catch (err) { next(err); }
});

router.get('/tenants/:tenantId/fulfilment-requests', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await fulfilmentRequestService.listForTenant(req.params['tenantId'] as string, req.query) });
  } catch (err) { next(err); }
});

export default router;
