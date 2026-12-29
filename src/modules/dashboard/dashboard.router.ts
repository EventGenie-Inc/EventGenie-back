import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { dashboardService } from './dashboard.service.js';

// GET /api/dashboard/summary (EG-87): the organisation dashboard's numbers,
// only the sections the caller may see (dashboard.service.ts). Every role of
// an organisation; a super admin has a dashboard of their own. Never kept by
// a browser or a proxy: it can hold money.
const router = Router();
router.use(authenticate, requireRole('TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'));

router.get('/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { user } = req as AuthenticatedRequest;
    const data = await dashboardService.getSummary({ userId: user.id, role: user.role, tenantId: user.tenantId });
    res.status(200).set('Cache-Control', 'no-store').json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
