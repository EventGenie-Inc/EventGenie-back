import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin } from '../../shared/middleware/role.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { ticketSalesService } from './ticket-sales.service.js';
import { ticketStatementService } from './ticket-statement.service.js';
import { ticketSalesOrdersService } from './ticket-sales-orders.service.js';
import { sendAsWritten } from '../../shared/utils/send-as-written.util.js';

// /api/events/:eventId/ticket-sales — the paid switch (ticket-sales.service.ts).
const router = Router({ mergeParams: true });
router.use(authenticate, requireFeature('ticketing'), requireEventAdmin);

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await ticketSalesService.get(req.params['eventId'] as string, auth.user.role, auth.user.tenantId) });
  } catch (err) { next(err); }
});

router.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketSalesService.update(req.params['eventId'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// Ticket 9, Round B: this event's hosting confirmation { confirmed, version }
// and its refund and cancellation policy { text }.
router.post('/hosting-confirmation', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketSalesService.confirmHosting(req.params['eventId'] as string, auth.user, req.body, req.ip ?? null);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

router.put('/refund-policy', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await ticketSalesService.setRefundPolicy(req.params['eventId'] as string, auth.user, req.body) });
  } catch (err) { next(err); }
});

// EG-63: who pays the fees { feePayer: GUESTS | ORGANISER }, and what a
// price means for the guest and the organiser under each (?priceCents=).
router.put('/fee-payer', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await ticketSalesService.setFeePayer(req.params['eventId'] as string, auth.user, req.body) });
  } catch (err) { next(err); }
});

router.get('/price-preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketSalesService.pricePreview(req.params['eventId'] as string, auth.user.role, auth.user.tenantId, req.query['priceCents']);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// EG-63: the payout statement, per paid order (sales, fees deducted and who
// paid them, net), and the same as a CSV.
router.get('/statement', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.set('Cache-Control', 'no-store');
    const data = await ticketStatementService.statement(req.params['eventId'] as string, auth.user.role, auth.user.tenantId, req.query as Record<string, unknown>);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

router.get('/statement/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const { write, filename } = await ticketStatementService.exportCsv(req.params['eventId'] as string, auth.user.role, auth.user.tenantId);
    res.set('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await sendAsWritten(res, write);
  } catch (err) { next(err); }
});

// Refunds the organiser recorded (cancel with reasonCode REFUNDED): the list,
// and the same as a spreadsheet.
router.get('/refunds', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok', data: await ticketSalesOrdersService.refunds(req.params['eventId'] as string, auth.user.role, auth.user.tenantId) });
  } catch (err) { next(err); }
});

router.get('/refunds/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const { buffer, filename } = await ticketSalesOrdersService.exportRefunds(req.params['eventId'] as string, auth.user.role, auth.user.tenantId);
    res.set('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(buffer);
  } catch (err) { next(err); }
});

// The sales view (ticket sales Round B): totals per type, and the orders
// with their buyers (the event's admins only).
router.get('/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await ticketSalesOrdersService.summary(req.params['eventId'] as string, auth.user.role, auth.user.tenantId) });
  } catch (err) { next(err); }
});

router.get('/orders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.set('Cache-Control', 'no-store');
    const data = await ticketSalesOrdersService.orders(req.params['eventId'] as string, auth.user.role, auth.user.tenantId, req.query as Record<string, unknown>);
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// Cancel tickets: { reason, ticketIds? }. No money moves.
router.post('/orders/:orderId/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketSalesOrdersService.cancel(
      req.params['eventId'] as string, req.params['orderId'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body
    );
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// EG-80: "I've refunded the buyer", for a payment that came after its tickets
// had sold out (refundDue), or that paid for the order a second time
// (duplicatePayments): { refundedOn, note, paymentId? }. No money moves.
router.post('/orders/:orderId/refunded', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const data = await ticketSalesOrdersService.markRefunded(
      req.params['eventId'] as string, req.params['orderId'] as string, auth.user.id, auth.user.role, auth.user.tenantId, req.body
    );
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
