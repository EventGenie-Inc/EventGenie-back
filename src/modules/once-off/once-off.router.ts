import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin } from '../../shared/middleware/role.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { paymentVerifyLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { onceOffService } from './once-off.service.js';

// /api/once-offs (Ticket 14, Round 8): once-off plans, the organisation's
// own (once-off.service.ts). Reading is open to tenant and event admins
// (`canBuy` says whether the caller may buy); buying, quoting and the
// reconcile are for tenant admins and the creator (403
// ONCE_OFF_PURCHASE_FORBIDDEN, 400 for a super admin). The checkout and the
// reconcile are behind `payments`; the read and the quote are not.
//
// GET  /                              -> { days, canBuy, current, options, purchases }
// POST /quote          { tier }       -> { tier, amountCents, currency, days,
//                                          outcome, startsAt, endsAt, replaces, notice }
// POST /purchase       { tier }       -> { authorizationUrl, purchaseId, reused,
//                                          amountCents, quote }
// POST /purchases/:purchaseId/reconcile -> { status }
const router = Router();
router.use(authenticate);

const userOf = (req: Request) => {
  const { user } = req as AuthenticatedRequest;
  return { id: user.id, role: user.role, tenantId: user.tenantId };
};

router.get('/', requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await onceOffService.getOverview(userOf(req)) });
  } catch (err) { next(err); }
});

router.post('/quote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await onceOffService.quote(userOf(req), req.body) });
  } catch (err) { next(err); }
});

router.post('/purchase', requireFeature('payments'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await onceOffService.purchase(userOf(req), req.body, frontendUrl('/billing/once-off/callback'));
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.post('/purchases/:purchaseId/reconcile', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await onceOffService.reconcile(userOf(req), req.params['purchaseId'] as string) });
  } catch (err) { next(err); }
});

export default router;
