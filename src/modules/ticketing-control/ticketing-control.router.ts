import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { ticketingControlService } from './ticketing-control.service.js';

// /api/admin/tenants/:tenantId/ticketing-controls (super admin only; anyone
// else gets the global 404): pause sales, block paid events, restrict
// (ticketing-control.service.ts). Not behind `ticketing`: the super admin
// can always act on an organisation.
const router = Router({ mergeParams: true });
router.use(authenticate, requireSuperAdminHidden);

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await ticketingControlService.get(req.params['tenantId'] as string) });
  } catch (err) { next(err); }
});

router.put('/:control', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketingControlService.set(req.params['tenantId'] as string, req.params['control'] as string, req.body, auth.user.id);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
