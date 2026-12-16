import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { registrationEmailService } from './registration-email.service.js';

// /api/events/:eventId/registration-emails: registration emails skipped
// for want of email credits (Ticket 14, Round 5b; registration-email.service.ts).
// The same access as the event's guest management.
const router = Router({ mergeParams: true });
router.use(authenticate, requireEventAdmin);

// GET /skipped -> { eventId, open, guests: SkippedRegistrationGuest[] }
router.get('/skipped', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await registrationEmailService.listSkipped(req.params['eventId'] as string, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// POST /send-skipped/quote, body { guestIds?: string[] } -> SkippedEmailQuote
router.post('/send-skipped/quote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await registrationEmailService.quoteSkipped(req.params['eventId'] as string, req.body, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// POST /send-skipped, body { guestIds?: string[] } (absent: every one owed)
// -> { eventId, sent, failed: guestId[], notSendable: [{ guestId, reason }] }
router.post('/send-skipped', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await registrationEmailService.sendSkipped(
      req.params['eventId'] as string,
      req.body,
      auth.user.id,
      auth.user.role,
      auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
