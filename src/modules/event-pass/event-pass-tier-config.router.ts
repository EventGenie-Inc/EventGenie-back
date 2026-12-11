import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { eventPassTierConfigService } from './event-pass-tier-config.service.js';

// /api/admin/event-pass-tiers (super admin only; anyone else gets the global
// 404): the Event Pass tiers' own settings (event-pass-tier-config.service.ts).
const router = Router();
router.use(authenticate, requireSuperAdminHidden);

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await eventPassTierConfigService.list() });
  } catch (err) { next(err); }
});

router.put('/:passTier', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await eventPassTierConfigService.update(req.params['passTier'] as string, req.body, auth.user.id) });
  } catch (err) { next(err); }
});

export default router;
