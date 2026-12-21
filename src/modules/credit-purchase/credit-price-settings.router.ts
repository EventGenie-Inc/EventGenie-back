import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { creditPriceSettingsService } from './credit-price-settings.service.js';

// /api/admin/credit-prices (Ticket 14, Round 7; super admin only, anyone
// else the global 404): the prices and minimums of extra credits.
// GET -> the settings; PUT { any field } -> the settings after, audit-logged
// (CREDIT_PRICES_CHANGED). See credit-price-settings.service.ts.
const router = Router();
router.use(authenticate, requireSuperAdminHidden);

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await creditPriceSettingsService.get() });
  } catch (err) { next(err); }
});

router.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await creditPriceSettingsService.update(req.body, auth.user.id) });
  } catch (err) { next(err); }
});

export default router;
