import { Router, type Request, type Response, type NextFunction } from 'express';
import { tenantService } from './tenant.service.js';
import { authenticate, authenticateAllowingPendingTerms } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdmin } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { moneyService } from '../activity/money.service.js';
import { ticketingControlsFor } from '../ticketing-control/ticketing-control.service.js';

const router = Router();

// Self-service lookup of the caller's own tenant — must be registered before
// the blanket SUPER_ADMIN guard below, since any authenticated user needs it.
// Reachable before the current Terms are accepted (auth.middleware.ts): the
// app reads it straight after sign-in, before it can show the Terms.
router.get('/me', authenticateAllowingPendingTerms, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    if (!auth.user.tenantId) {
      res.status(400).json({ status: 'error', message: 'User has no associated tenant' });
      return;
    }
    // getDetail, not getById — a tenant's own read of itself needs
    // vendorSpaceLimit (see tenant.service.ts's own comment on why this
    // is a separate method from the bare getById internal callers use).
    const tenant = await tenantService.getDetail(auth.user.tenantId);
    // The caller's own, not the organisation's: read afresh every time.
    const money = await moneyService.getFlags({ ...auth.user, tenantId: auth.user.tenantId }, tenant.planSettings.eventCalendarEnabled === true);
    res.status(200).json({ status: 'ok', data: { ...tenant, money } });
  } catch (err) { next(err); }
});

// All other tenant routes are SUPER_ADMIN only
router.use(authenticate, requireSuperAdmin);

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tenants = await tenantService.getAll();
    res.status(200).json({ status: 'ok', data: tenants });
  } catch (err) { next(err); }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tenant = await tenantService.getById(req.params['id'] as string);
    // The super admin's ticketing controls on it (Ticket 9, Round B:
    // ticketing-control.service.ts), for the admin console's tenant view.
    // Ticket 14, Round 1: the account's creator (Tenant.creatorUserId), read
    // only; null where none could be identified and the super admin has yet
    // to set one.
    res.status(200).json({
      status: 'ok',
      data: {
        ...tenant,
        creatorUserId: await tenantService.getCreatorUserId(tenant.id),
        ticketingControls: await ticketingControlsFor(tenant.id),
      },
    });
  } catch (err) { next(err); }
});

router.get('/:id/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const users = await tenantService.getUsers(req.params['id'] as string);
    res.status(200).json({ status: 'ok', data: users });
  } catch (err) { next(err); }
});

router.get('/:id/events', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const events = await tenantService.getEvents(req.params['id'] as string);
    res.status(200).json({ status: 'ok', data: events });
  } catch (err) { next(err); }
});

router.post('/:id/suspend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const tenant = await tenantService.suspend(req.params['id'] as string, auth.user.id);
    res.status(200).json({ status: 'ok', data: tenant });
  } catch (err) { next(err); }
});

router.post('/:id/reactivate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const tenant = await tenantService.reactivate(req.params['id'] as string, auth.user.id);
    res.status(200).json({ status: 'ok', data: tenant });
  } catch (err) { next(err); }
});

export default router;
