import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import {
  ticketCheckoutEmailLimiter,
  ticketCheckoutIpLimiter,
  ticketOrderIpLimiter,
  ticketOrderTokenLimiter,
  ticketsPdfLimiter,
} from '../../shared/middleware/rate-limit.middleware.js';
import { ticketOrderService } from './ticket-order.service.js';

export const sendTicketsPdf = (res: Response, pdf: Buffer): void => {
  res.set('Cache-Control', 'no-store');
  res.attachment('tickets.pdf').type('application/pdf').send(pdf);
};

// /api/ticket-orders — public, no sign-in (ticket sales Round B). Behind
// `ticketing`. The order token always travels in the request body, never a
// path or query string; nothing here is cached.
const router = Router();
router.use(requireFeature('ticketing'));
router.use((_req: Request, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// POST /api/ticket-orders/checkout
router.post('/checkout', ticketCheckoutIpLimiter, ticketCheckoutEmailLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await ticketOrderService.checkout(req.body ?? {});
    res.status(result.reused ? 200 : 201).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

// POST /api/ticket-orders/quote { shareToken, items }: the cart's exact
// all-in total (Ticket 9, Round B). Nothing is held.
router.post('/quote', ticketCheckoutIpLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await ticketOrderService.quote(req.body ?? {}) });
  } catch (err) { next(err); }
});

// GET /api/ticket-orders/refund-policy?ref=RP-…: the policy an order was
// sold under (Ticket 9, Round B), for the link on each ticket. By the
// order's policy reference only: never a value that can admit someone.
router.get('/refund-policy', ticketOrderIpLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await ticketOrderService.refundPolicy(req.query['ref']) });
  } catch (err) { next(err); }
});

// POST /api/ticket-orders/status { token, refresh? }
router.post('/status', ticketOrderIpLimiter, ticketOrderTokenLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as { token?: unknown; refresh?: unknown };
    res.status(200).json({ status: 'ok', data: await ticketOrderService.status(body.token, body.refresh) });
  } catch (err) { next(err); }
});

// POST /api/ticket-orders/tickets-pdf { token } → application/pdf (EG-80).
// 409 TICKET_ORDER_PDF_PREPARING until the view's ticketsPdf is READY.
router.post('/tickets-pdf', ticketOrderIpLimiter, ticketsPdfLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendTicketsPdf(res, await ticketOrderService.ticketsPdf((req.body ?? {}).token));
  } catch (err) { next(err); }
});

// POST /api/ticket-orders/retry { token }
router.post('/retry', ticketOrderIpLimiter, ticketOrderTokenLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await ticketOrderService.retry((req.body ?? {}).token);
    res.status(result.reused ? 200 : 201).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

export default router;
