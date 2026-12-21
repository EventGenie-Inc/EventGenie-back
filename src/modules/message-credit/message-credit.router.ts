import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { messageCreditService } from './message-credit.service.js';
import { type CreditOverview } from './message-credit.types.js';

// GET /api/credits — the organisation's invitation credits (Ticket 14,
// Round 5): per channel (email, SMS) the plan's allowance for the period,
// used, remaining, bought, the unlimited flag, and the next refill date;
// SMS bundles still held by events with an active Event Pass; and how many
// registration emails skipped for want of credits are still owed (Round 5b:
// open ones only; see registration-email.router.ts). Round 6 adds
// `reminderRounds` and `announcements`, each in the same shape as a
// channel (allowance, used, remaining, bought, available, unlimited).
// Round 7c adds `canBuyCredits` (the caller's, by the purchase routes' own
// rule), `largestPendingGuests` and `largestEventGuests` (CreditOverview).
//
// Tenant admins and event admins (both send invitations) read their own
// organisation's. A super admin names one: ?tenantId=.
const router = Router();
router.use(authenticate, requireEventAdmin);

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    let tenantId = auth.user.tenantId;
    if (auth.user.role === 'SUPER_ADMIN') {
      const asked = req.query['tenantId'];
      if (typeof asked !== 'string' || !asked) throw new HttpError(422, 'tenantId is required.');
      tenantId = asked;
    }
    if (!tenantId) throw new HttpError(400, 'User has no associated tenant');
    const data: CreditOverview = await messageCreditService.getOverview(tenantId, auth.user);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
