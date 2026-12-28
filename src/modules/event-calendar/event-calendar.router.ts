import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { eventCalendarService } from './event-calendar.service.js';
import { requireCalendarRole } from './event-calendar-access.util.js';

// GET /api/events/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
// Mounted before the event router (app.ts), so "calendar" is never read as
// an event id by GET /api/events/:id. Its roles, and what each sees:
// event-calendar-access.util.ts (vendor admins too since Ticket 23).
// Events only, as before EG-84: GET /api/calendar has every activity.
const router = Router();

router.get('/', authenticate, requireFeature('eventCalendar'), requireCalendarRole, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const events = await eventCalendarService.getRange(auth.user.role, auth.user.tenantId, auth.user.id, {
      from: req.query['from'],
      to: req.query['to'],
    });
    res.status(200).json({ status: 'ok', data: events });
  } catch (err) { next(err); }
});

export default router;
