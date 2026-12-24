import { Router, type Request, type Response, type NextFunction } from 'express';
import { eventService } from './event.service.js';
import { announcementService } from '../announcement/announcement.service.js';
import { eventDuplicateService } from '../event-duplicate/event-duplicate.service.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin, requireEventAdminOrVendor, requireSuperAdmin } from '../../shared/middleware/role.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { parseEventListState } from './event-list-state.util.js';
import { eventSwitchesService } from './event-switches.service.js';

const router = Router();

// GET /api/events?state=ACTIVE|DRAFT|PUBLISHED|COMPLETED|CANCELLED|ARCHIVED|ALL
// (Ticket 16, Round 1: the filter pill, ACTIVE by default;
// event-list-state.util.ts). The older ?archived=true is ARCHIVED: read-only,
// for the organiser's Archived list and its countdown to the Memory Hub
// purge (archivedAt, mediaPurgeAt). Each event carries cardImageUrl and
// cardImageSource (event-card-image.util.ts). A vendor admin is let in and
// gets an empty list: they reach no event (event-access.util.ts, Ticket 23;
// resolveEventScope gives them none).
router.get('/', authenticate, requireEventAdminOrVendor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const events = await eventService.getAll(auth.user.role, auth.user.tenantId, { state: parseEventListState(req.query) });
    res.status(200).json({ status: 'ok', data: events });
  } catch (err) { next(err); }
});

// An archived event opens too (read-only: every write still 404s), so its
// organisers can see when its Memory Hub media will be deleted. Not for a
// vendor admin (the standard 403; event-access.util.ts, Ticket 23).
router.get('/:id', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventService.getDetail(req.params['id'] as string, auth.user.role, auth.user.tenantId, { includeArchived: true });
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

router.get('/:id/share-link', authenticate, requireFeature('publicEvents'), requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await eventService.getShareLink(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.post('/:id/share-link/regenerate', authenticate, requireFeature('publicEvents'), requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await eventService.regenerateShareLink(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

router.post('/', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const tenantId = auth.user.tenantId;
    if (!tenantId) {
      res.status(400).json({ status: 'error', message: 'User has no associated tenant' });
      return;
    }
    const event = await eventService.create(tenantId, auth.user.id, req.body);
    res.status(201).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

// Duplicate: a new unpublished draft with this event's setup (STEERING
// "Duplicating an event"). Body { name, firstDate, copyGuests? }. Live,
// finished, cancelled and archived events can all be duplicated.
router.post('/:id/duplicate', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventDuplicateService.duplicate(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(201).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventService.update(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

// Ticket 18, the control centre's switches (event-switches.service.ts).
// Public or private in place: an event edit with only the visibility, so
// Edit event's rules exactly; the same answer as PUT /:id.
router.put('/:id/visibility', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventSwitchesService.setVisibility(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

// "Show on e-velope's website" { showOnWebsite }: public events only, on the
// organisation's plan (publicEventsOnWebsite). Behind publicWebsite.
router.put('/:id/website', authenticate, requireFeature('publicWebsite'), requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventSwitchesService.setShowOnWebsite(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

router.delete('/:id', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    await eventService.archive(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', message: 'Event archived' });
  } catch (err) { next(err); }
});

router.post('/:id/publish', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventService.publish(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

router.post('/:id/cancel', authenticate, requireEventAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    // Cancels, then emails the guests (announcement.service.ts).
    const event = await announcementService.cancelEvent(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

// Support action — restoring an archived event is a Super Admin action,
// not something a Tenant Admin does for themselves. Mirrors
// /api/users/:id/reactivate and /api/tenants/:id/reactivate.
router.post('/:id/reactivate', authenticate, requireSuperAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const event = await eventService.reactivate(req.params['id'] as string, auth.user.id, auth.user.role, auth.user.tenantId);
    res.status(200).json({ status: 'ok', data: event });
  } catch (err) { next(err); }
});

export default router;