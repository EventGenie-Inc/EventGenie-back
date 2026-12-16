import { Router, type Request, type Response, type NextFunction } from 'express';
import { inviteService } from './invite.service.js';
import { inviteDispatchService } from './invite-dispatch.service.js';
import { emailSendService } from '../email-send/email-send.service.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';

const router = Router({ mergeParams: true });
router.use(authenticate, requireEventAdmin);

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const invites = await inviteService.getAll(req.params['eventId'] as string, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: invites });
  } catch (err) { next(err); }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const invite = await inviteService.getById(req.params['eventId'] as string, req.params['id'] as string, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: invite });
  } catch (err) { next(err); }
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const invite = await inviteService.create(
      req.params['eventId'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body
    );
    res.status(201).json({ status: 'ok', data: invite });
  } catch (err) { next(err); }
});

router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const invite = await inviteService.update(
      req.params['eventId'] as string, req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body
    );
    res.status(200).json({ status: 'ok', data: invite });
  } catch (err) { next(err); }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await inviteService.archive(req.params['eventId'] as string, req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', message: 'Invite archived' });
  } catch (err) { next(err); }
});

router.post('/:id/reactivate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const invite = await inviteService.reactivate(req.params['eventId'] as string, req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: invite });
  } catch (err) { next(err); }
});

// GET /api/events/:eventId/invites/sends/:sendId
// A queued send's progress (invitations or reminders; see
// email-send.service.ts): queued, sent, failed and skipped counts, and who
// didn't get theirs and why. The organiser's screen polls it after Send
// or Remind until `done`.
router.get('/sends/:sendId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await emailSendService.getProgress(
      req.params['eventId'] as string, req.params['sendId'] as string, auth.user.role, auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

// Invitations: emails are queued and the answer comes at once, with the
// send's id to follow (sendId); SMS go in the request.
router.post('/send', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const { guestIds } = req.body as { guestIds: string[] };
    const result = await inviteDispatchService.sendBulk(
      req.params['eventId'] as string, guestIds, auth.user.id, auth.user.role, auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

// Ticket 14, Round 5: what a send would need in invitation credits, per
// channel, against what the organisation has. Body: { action: 'SEND',
// guestIds } (the send's own selection) or { action: 'RESEND', inviteId }.
// Round 6: { action: 'REMIND', guestIds? } for a reminder (its round and
// texts). Nothing is sent or written.
router.post('/credit-quote', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await inviteDispatchService.quoteCredits(
      req.params['eventId'] as string, (req.body ?? {}) as Record<string, unknown>, auth.user.role, auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

// Manual reminder to guests who were sent an invitation and haven't
// responded. Body: { guestIds?: string[] } — omit guestIds to remind
// everyone still waiting; give it to remind only those guests.
router.post('/remind', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const { guestIds } = (req.body ?? {}) as { guestIds?: string[] };
    const result = await inviteDispatchService.remindBulk(
      req.params['eventId'] as string, guestIds, auth.user.id, auth.user.role, auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.post('/:id/resend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await inviteDispatchService.resend(
      req.params['eventId'] as string, req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

export default router;