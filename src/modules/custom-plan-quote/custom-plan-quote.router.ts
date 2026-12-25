import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireSuperAdminHidden, requireTenantAdmin } from '../../shared/middleware/role.middleware.js';
import { paymentVerifyLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { customPlanPriceService } from './custom-plan-price.service.js';
import { customPlanQuoteService, type QuoteActor } from './custom-plan-quote.service.js';
import { customPlanQuotePaymentService } from './custom-plan-quote-payment.service.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN QUOTES (Ticket 22, Round 1; every route behind customTiers)
//
//  The customer (tenant admins; event and vendor admins get the standard
//  403, another organisation's quote a 404):
//   GET  /api/custom-plan-quotes                        the organisation's quotes
//   GET  /api/custom-plan-quotes/:id
//   POST /api/custom-plan-quotes/:id/accept              -> { authorizationUrl, paymentId, reused, amountCents, quote }  (also behind payments)
//   POST /api/custom-plan-quotes/:id/decline { reason? }
//   POST /api/custom-plan-quotes/payments/:paymentId/reconcile -> { status, quoteStatus }  (also behind payments)
//
//  The super admin (anyone else gets the global 404):
//   GET  /api/admin/custom-plan-prices                  the price list
//   PUT  /api/admin/custom-plan-prices { prices: [{ key, unitCents, unitSize? }] }
//   POST /api/admin/custom-plan-quotes/calculate        { requestId | tenantId, features?, limits?, finalCents?, adjustmentReason? }
//   POST /api/admin/custom-plan-quotes                  the same + validUntil?: send it
//   GET  /api/admin/custom-plan-quotes[?status=&tenantId=&requestId=]
//   GET  /api/admin/custom-plan-quotes/:id              with its history and payments
//   POST /api/admin/custom-plan-quotes/:id/withdraw     { reason? }
// ─────────────────────────────────────────

const actorOf = (req: Request): QuoteActor => {
  const { user } = req as AuthenticatedRequest;
  return { id: user.id, role: user.role, tenantId: user.tenantId };
};

export const customPlanQuoteRouter = Router();
customPlanQuoteRouter.use(authenticate, requireFeature('customTiers'), requireTenantAdmin);

customPlanQuoteRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.listForTenant(actorOf(req)) });
  } catch (err) { next(err); }
});

customPlanQuoteRouter.post('/payments/:paymentId/reconcile', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuotePaymentService.reconcile(actorOf(req), req.params['paymentId'] as string) });
  } catch (err) { next(err); }
});

customPlanQuoteRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.getForTenant(actorOf(req), req.params['id'] as string) });
  } catch (err) { next(err); }
});

customPlanQuoteRouter.post('/:id/accept', requireFeature('payments'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await customPlanQuotePaymentService.accept(actorOf(req), req.params['id'] as string, frontendUrl('/billing/custom-plan/callback'));
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

customPlanQuoteRouter.post('/:id/decline', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.decline(actorOf(req), req.params['id'] as string, req.body) });
  } catch (err) { next(err); }
});

// ── The super admin ──

export const adminCustomPlanPriceRouter = Router();
adminCustomPlanPriceRouter.use(authenticate, requireFeature('customTiers'), requireSuperAdminHidden);

adminCustomPlanPriceRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanPriceService.list() });
  } catch (err) { next(err); }
});

adminCustomPlanPriceRouter.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanPriceService.update(req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});

export const adminCustomPlanQuoteRouter = Router();
adminCustomPlanQuoteRouter.use(authenticate, requireFeature('customTiers'), requireSuperAdminHidden);

adminCustomPlanQuoteRouter.post('/calculate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.calculate(req.body) });
  } catch (err) { next(err); }
});

adminCustomPlanQuoteRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(201).json({ status: 'ok', data: await customPlanQuoteService.send(req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});

adminCustomPlanQuoteRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.list(req.query as Record<string, unknown>) });
  } catch (err) { next(err); }
});

adminCustomPlanQuoteRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.getForAdmin(req.params['id'] as string) });
  } catch (err) { next(err); }
});

adminCustomPlanQuoteRouter.post('/:id/withdraw', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanQuoteService.withdraw(req.params['id'] as string, req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});
