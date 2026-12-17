import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { paymentVerifyLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { creditPurchaseService } from './credit-purchase.service.js';

// /api/credits/purchase (Ticket 14, Round 7): buying extra credits, the
// organisation's own. Tenant admins and the organisation's creator only
// (creditPurchaseService.assertBuyer: 403 CREDITS_PURCHASE_FORBIDDEN for
// anyone else, 400 for a super admin, who has no organisation). The
// checkout and the reconcile start or confirm payments, so they are behind
// `payments` like every other purchase; the quote is not (it charges
// nothing).
//
// POST /quote                body: { sms?, email?, reminderRounds?: {
//                            quantity, guests }, announcementPacks?: {
//                            quantity, guests } } -> the priced order and
//                            `after` per type
// POST /                     the same body -> { authorizationUrl,
//                            purchaseId, reused, amountCents }
// POST /:purchaseId/reconcile -> { status }
const router = Router();
router.use(authenticate);

const userOf = (req: Request) => {
  const { user } = req as AuthenticatedRequest;
  return { id: user.id, role: user.role, tenantId: user.tenantId };
};

router.post('/quote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await creditPurchaseService.quote(userOf(req), req.body) });
  } catch (err) { next(err); }
});

router.post('/', requireFeature('payments'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await creditPurchaseService.purchase(userOf(req), req.body, frontendUrl('/billing/credits/callback'));
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.post('/:purchaseId/reconcile', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await creditPurchaseService.reconcile(userOf(req), req.params['purchaseId'] as string) });
  } catch (err) { next(err); }
});

export default router;
