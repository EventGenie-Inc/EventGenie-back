import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { requireCalendarRole } from '../event-calendar/event-calendar-access.util.js';
import { activityService } from './activity.service.js';
import { type ActivityActor } from './activity.types.js';

// ─────────────────────────────────────────
//  /api/calendar?from&to          GET   every activity the caller sees
//  /api/activities                POST  a custom activity
//  /api/activities/create-options?q  GET  what the caller may choose
//  /api/activities/:id            GET, PUT, DELETE (soft)
//  /api/activities/:id/restore    POST
//  /api/activities/:id/status     PUT   { status }
//  /api/activities/:id/member-options          GET
//  /api/activities/:id/members                 POST { userId, roleNote? }
//  /api/activities/:id/members/:userId         PUT { roleNote }, DELETE
//  /api/activities/:id/money-access/:userId    PUT, DELETE
//  /api/activities/:id/todos, /api/todos: activity-todo.router.ts
//  /api/activities/:id/budget…, /api/money: activity-budget.router.ts
//
//  Behind the eventCalendar switch, for every role: what each may do is the
//  service's (activity.service.ts). A change answers with the activity as
//  it now is, or null once the caller no longer sees it.
// ─────────────────────────────────────────

export const activityGuards = [authenticate, requireFeature('eventCalendar'), requireCalendarRole];

export const actorOf = (req: Request): ActivityActor => {
  const { user } = req as AuthenticatedRequest;
  return { userId: user.id, role: user.role, tenantId: user.tenantId };
};

export const param = (req: Request, name: string): string => req.params[name] as string;

export const answer =
  (run: (req: Request, actor: ActivityActor) => Promise<unknown>, status = 200) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(status).json({ status: 'ok', data: await run(req, actorOf(req)) });
    } catch (err) { next(err); }
  };

export const calendarRouter = Router();
calendarRouter.use(...activityGuards);
calendarRouter.get('/', answer((req, actor) => activityService.getCalendar(actor, { from: req.query['from'], to: req.query['to'] })));

export const activityRouter = Router();
activityRouter.use(...activityGuards);
activityRouter.post('/', answer((req, actor) => activityService.create(actor, req.body), 201));
// Above /:id, which would take it for an activity's id.
activityRouter.get('/create-options', answer((req, actor) => activityService.getCreateOptions(actor, { q: req.query['q'] })));
activityRouter.get('/:id', answer((req, actor) => activityService.getDetail(param(req, 'id'), actor)));
activityRouter.put('/:id', answer((req, actor) => activityService.update(param(req, 'id'), actor, req.body)));
activityRouter.delete('/:id', answer((req, actor) => activityService.archive(param(req, 'id'), actor)));
activityRouter.post('/:id/restore', answer((req, actor) => activityService.restore(param(req, 'id'), actor)));
activityRouter.put('/:id/status', answer((req, actor) => activityService.setStatus(param(req, 'id'), actor, req.body)));
activityRouter.get('/:id/member-options', answer((req, actor) => activityService.getMemberOptions(param(req, 'id'), actor)));
activityRouter.post('/:id/members', answer((req, actor) => activityService.addMember(param(req, 'id'), actor, req.body), 201));
activityRouter.put('/:id/members/:userId', answer((req, actor) => activityService.updateMember(param(req, 'id'), param(req, 'userId'), actor, req.body)));
activityRouter.delete('/:id/members/:userId', answer((req, actor) => activityService.removeMember(param(req, 'id'), param(req, 'userId'), actor)));
activityRouter.put('/:id/money-access/:userId', answer((req, actor) => activityService.grantMoneyAccess(param(req, 'id'), param(req, 'userId'), actor)));
activityRouter.delete('/:id/money-access/:userId', answer((req, actor) => activityService.removeMoneyAccess(param(req, 'id'), param(req, 'userId'), actor)));
