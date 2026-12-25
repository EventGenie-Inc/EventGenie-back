import { Router, type Request, type Response, type NextFunction } from 'express';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireSuperAdminHidden, requireTenantAdmin } from '../../shared/middleware/role.middleware.js';
import { paymentVerifyLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { customPlanQuotePaymentService } from '../custom-plan-quote/custom-plan-quote-payment.service.js';
import { customPlanBillingSettingsService } from './custom-plan-billing-settings.service.js';
import { customPlanInvoiceService, invoiceRepository, type InvoiceActor } from './custom-plan-invoice.service.js';
import { CUSTOM_PLAN_INVOICE_CODES as CODES } from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN INVOICES (Ticket 22, Round 3; every route behind customTiers)
//
//  The pay link (no sign-in; the invoice's secret; behind payments for the
//  two that touch Paystack):
//   GET  /api/custom-plan-invoices/pay/:token             what is being paid
//   POST /api/custom-plan-invoices/pay/:token             -> { authorizationUrl, paymentId, reused, amountCents, invoiceNumber }
//   POST /api/custom-plan-invoices/pay/:token/reconcile   -> { invoiceStatus, paymentStatus, customTierEndsAt }
//
//  The customer (tenant admins; event and vendor admins the standard 403,
//  another organisation's invoice a 404):
//   GET  /api/custom-plan-invoices                        the organisation's invoices
//   GET  /api/custom-plan-invoices/:id
//   GET  /api/custom-plan-invoices/:id/pdf | /:id/html    the document
//   POST /api/custom-plan-invoices/:id/pay                (also behind payments)
//   POST /api/custom-plan-invoices/:id/reconcile          (also behind payments)
//
//  The super admin (anyone else gets the global 404):
//   GET|PUT /api/admin/custom-plan-billing-settings
//   GET  /api/admin/tenants/:tenantId/custom-plan-invoices/next   Send invoice's prefill
//   POST /api/admin/tenants/:tenantId/custom-plan-invoices        { amountCents?, adjustmentReason?, description? }
//   GET  /api/admin/custom-plan-invoices[?tenantId=&status=]
//   GET  /api/admin/custom-plan-invoices/:id                      with its payments
//   GET  /api/admin/custom-plan-invoices/:id/pdf | /:id/html
//   POST /api/admin/custom-plan-invoices/:id/void                 { reason }
// ─────────────────────────────────────────

const actorOf = (req: Request): InvoiceActor => {
  const { user } = req as AuthenticatedRequest;
  return { id: user.id, role: user.role, tenantId: user.tenantId };
};

const sendDocument = (res: Response, doc: { filename: string; contentType: string; body: Buffer | string }, inline: boolean): void => {
  res.set('Content-Type', doc.contentType);
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${doc.filename}"`);
  res.set('Cache-Control', 'private, no-store');
  res.status(200).send(doc.body);
};

// The invoice's latest payment, settled with Paystack if still open, and
// what the callback page shows.
const reconcileInvoice = async (invoiceId: string) => {
  const latest = await prisma.customPlanQuotePayment.findFirst({ where: { invoiceId }, orderBy: { purchasedAt: 'desc' } });
  if (latest) await customPlanQuotePaymentService.settleWithPaystack(latest);
  const invoice = (await invoiceRepository.find(invoiceId))!;
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: invoice.tenantId }, select: { customTierEndsAt: true } });
  const payment = latest ? await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: latest.id } }) : null;
  return {
    invoiceId,
    invoiceStatus: invoice.status,
    paymentStatus: payment?.status ?? null,
    // When the plan runs to, once this invoice is paid.
    customTierEndsAt: invoice.status === 'PAID' ? tenant.customTierEndsAt : null,
  };
};

export const customPlanInvoiceRouter = Router();
customPlanInvoiceRouter.use(requireFeature('customTiers'));

// ── The pay link (before authenticate) ──

customPlanInvoiceRouter.get('/pay/:token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.publicView(req.params['token'] as string) });
  } catch (err) { next(err); }
});

// After Paystack (the pay link's callback page, /pay/invoice/callback?reference=…):
// settles the payment by its Paystack reference and says only whether the
// invoice is paid. Before '/pay/:token'.
customPlanInvoiceRouter.post('/pay/reconcile', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reference = (req.body as { reference?: unknown } | undefined)?.reference;
    const payment =
      typeof reference === 'string' && /^cpq_[0-9a-f]{32}$/.test(reference)
        ? await prisma.customPlanQuotePayment.findUnique({ where: { paymentRef: reference } })
        : null;
    if (!payment?.invoiceId) throw new HttpError(404, 'Payment not found', CODES.NOT_FOUND);
    await customPlanQuotePaymentService.settleWithPaystack(payment);
    const invoice = (await invoiceRepository.find(payment.invoiceId))!;
    const settled = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true } });
    res.status(200).json({ status: 'ok', data: { number: invoice.number, invoiceStatus: invoice.status, paymentStatus: settled.status } });
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.post('/pay/:token', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.payByToken(req.params['token'] as string) });
  } catch (err) { next(err); }
});


// ── The customer ──

customPlanInvoiceRouter.use(authenticate, requireTenantAdmin);

customPlanInvoiceRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.listForTenant(actorOf(req)) });
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.getForTenant(actorOf(req), req.params['id'] as string) });
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.get('/:id/pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendDocument(res, await customPlanInvoiceService.document(actorOf(req), req.params['id'] as string, 'pdf'), false);
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.get('/:id/html', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendDocument(res, await customPlanInvoiceService.document(actorOf(req), req.params['id'] as string, 'html'), true);
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.post('/:id/pay', requireFeature('payments'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.pay(actorOf(req), req.params['id'] as string) });
  } catch (err) { next(err); }
});

customPlanInvoiceRouter.post('/:id/reconcile', requireFeature('payments'), paymentVerifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await customPlanInvoiceService.getForTenant(actorOf(req), req.params['id'] as string);
    res.status(200).json({ status: 'ok', data: await reconcileInvoice(req.params['id'] as string) });
  } catch (err) { next(err); }
});

// ── The super admin ──

export const adminCustomPlanBillingSettingsRouter = Router();
adminCustomPlanBillingSettingsRouter.use(authenticate, requireFeature('customTiers'), requireSuperAdminHidden);

adminCustomPlanBillingSettingsRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanBillingSettingsService.get() });
  } catch (err) { next(err); }
});

adminCustomPlanBillingSettingsRouter.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanBillingSettingsService.update(req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});

export const adminTenantCustomPlanInvoiceRouter = Router({ mergeParams: true });
adminTenantCustomPlanInvoiceRouter.use(authenticate, requireFeature('customTiers'), requireSuperAdminHidden);

adminTenantCustomPlanInvoiceRouter.get('/next', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.preview(req.params['tenantId'] as string) });
  } catch (err) { next(err); }
});

adminTenantCustomPlanInvoiceRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(201).json({ status: 'ok', data: await customPlanInvoiceService.send(req.params['tenantId'] as string, req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});

export const adminCustomPlanInvoiceRouter = Router();
adminCustomPlanInvoiceRouter.use(authenticate, requireFeature('customTiers'), requireSuperAdminHidden);

adminCustomPlanInvoiceRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.listForAdmin(req.query as Record<string, unknown>) });
  } catch (err) { next(err); }
});

adminCustomPlanInvoiceRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.getForAdmin(req.params['id'] as string) });
  } catch (err) { next(err); }
});

adminCustomPlanInvoiceRouter.get('/:id/:format', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const format = req.params['format'];
    if (format !== 'pdf' && format !== 'html') throw new HttpError(404, 'Invoice not found', CODES.NOT_FOUND);
    sendDocument(res, await customPlanInvoiceService.document(null, req.params['id'] as string, format), format === 'html');
  } catch (err) { next(err); }
});

adminCustomPlanInvoiceRouter.post('/:id/void', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await customPlanInvoiceService.void(req.params['id'] as string, req.body, actorOf(req).id) });
  } catch (err) { next(err); }
});
