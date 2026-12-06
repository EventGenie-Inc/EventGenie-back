import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { ticketingTermsService } from './ticketing-terms.service.js';

// /api/ticketing-terms — the organisation's Ticketing Terms
// (ticketing-terms.service.ts). Behind `ticketing`.
const router = Router();
router.use(authenticate, requireFeature('ticketing'));

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await ticketingTermsService.get((req as AuthenticatedRequest).user) });
  } catch (err) { next(err); }
});

router.post('/accept', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await ticketingTermsService.accept((req as AuthenticatedRequest).user, req.body, req.ip ?? null);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
