import { type IssuedTicketStatus, type TicketOrderStatus } from '@prisma/client';

// ─────────────────────────────────────────
//  TICKET ORDERS (ticket sales Round B; STEERING "Ticket sales")
//
//  Every field from a public request is checked at runtime
//  (ticket-order.service.ts's parseCheckout) before it is trusted.
// ─────────────────────────────────────────

// POST /api/ticket-orders/checkout
export interface CheckoutInput {
  shareToken?: unknown;
  items?: unknown; // [{ ticketTypeId, quantity }]
  buyer?: unknown; // { name, email, phone?, phoneCountry? }
  termsAccepted?: unknown; // true
  idempotencyKey?: unknown; // the client's own, 16 to 100 characters
}

export const MAX_TICKETS_PER_ORDER = 20;
export const ORDER_HOLD_MINUTES = 30;

// Every refusal a buyer can meet, by code. The page lays out by these; the
// message is the buyer's own words (no plan, tier or organiser language).
export const TICKET_ORDER_CODES = {
  REQUEST_INVALID: 'TICKET_ORDER_REQUEST_INVALID',
  EVENT_NOT_FOUND: 'TICKET_ORDER_EVENT_NOT_FOUND',
  NOT_ON_SALE: 'TICKET_ORDER_NOT_ON_SALE',
  EVENT_CANCELLED: 'TICKET_ORDER_EVENT_CANCELLED',
  EVENT_ENDED: 'TICKET_ORDER_EVENT_ENDED',
  SALES_PAUSED: 'TICKET_ORDER_SALES_PAUSED',
  TYPE_UNAVAILABLE: 'TICKET_ORDER_TYPE_UNAVAILABLE',
  TYPE_NOT_YET_ON_SALE: 'TICKET_ORDER_TYPE_NOT_YET_ON_SALE',
  TYPE_SALES_ENDED: 'TICKET_ORDER_TYPE_SALES_ENDED',
  TOO_MANY_OF_TYPE: 'TICKET_ORDER_TOO_MANY_OF_TYPE',
  TOO_MANY_TICKETS: 'TICKET_ORDER_TOO_MANY_TICKETS',
  NOT_ENOUGH_LEFT: 'TICKET_ORDER_NOT_ENOUGH_LEFT',
  // A day the order's tickets admit has no room (its venue capacity):
  // details { eventDayId, dayLabel, remaining, days: [every short day] }.
  DAY_FULL: 'TICKET_ORDER_DAY_FULL',
  BUYER_NAME_REQUIRED: 'TICKET_ORDER_BUYER_NAME_REQUIRED',
  BUYER_EMAIL_INVALID: 'TICKET_ORDER_BUYER_EMAIL_INVALID',
  TERMS_REQUIRED: 'TICKET_ORDER_TERMS_REQUIRED',
  PAYMENTS_UNAVAILABLE: 'TICKET_ORDER_PAYMENTS_UNAVAILABLE',
  ORDER_NOT_FOUND: 'TICKET_ORDER_NOT_FOUND',
  RETRY_NOT_ALLOWED: 'TICKET_ORDER_RETRY_NOT_ALLOWED',
  IN_PROGRESS: 'TICKET_ORDER_IN_PROGRESS',
  // EG-80: the PDF isn't built yet (try again in a few seconds), or the
  // order has no valid ticket to put in one.
  PDF_PREPARING: 'TICKET_ORDER_PDF_PREPARING',
  NO_VALID_TICKETS: 'TICKET_ORDER_NO_VALID_TICKETS',
  // Ticket 9, Round B: the super admin paused the organisation's sales
  // (ticketing-control.service.ts). The buyer's words are the pause's.
  SALES_SUSPENDED: 'TICKET_ORDER_SALES_SUSPENDED',
  // The refund policy page: no ticket with that number.
  POLICY_NOT_FOUND: 'TICKET_ORDER_POLICY_NOT_FOUND',
} as const;

// POST /api/ticket-orders/quote: the exact all-in total of a cart.
export interface QuoteInput {
  shareToken?: unknown;
  items?: unknown; // [{ ticketTypeId, quantity }]
}

export interface QuoteView {
  items: { ticketTypeId: string; typeName: string; quantity: number; unitPriceCents: number; allInUnitPriceCents: number }[];
  // As on the order: with the organiser paying the fees (EG-63),
  // commissionBps and feesCents are 0.
  amounts: { subtotalCents: number; commissionBps: number; feesCents: number; totalCents: number; currency: string };
  seller: { name: string };
  refundPolicy: string | null;
  feesRefundable: false;
  // The notice above the Pay button, by who pays the fees, with the seller's
  // name and this cart's booking fee (ticketing-terms.config.ts). Its
  // "[View the refund policy]" is the page's link.
  checkoutNotice: string;
}

export interface OrderDayView {
  id: string;
  label: string;
  date: Date;
  startTime: Date | null;
  endTime: Date | null;
  locationType: 'VENUE' | 'ONLINE';
  location: string | null;
  address: string | null;
  // An online day's meeting link: the buyer is a confirmed guest. Only on a
  // PAID order's view.
  onlineUrl: string | null;
}

export interface OrderTicketView {
  id: string;
  number: string;
  typeName: string;
  // "Ticket 2 of 3"
  label: string;
  // The buyer's name, printed on every ticket of the order (Ticket 9,
  // Round A): "Lerato Mokoena".
  holderName: string;
  // "Lerato Mokoena · Ticket 2 of 3": the holder and the ticket's position,
  // fixed at confirmation, never renumbered after a void.
  name: string;
  status: IssuedTicketStatus;
  days: OrderDayView[];
  // The QR's content (EVT1.…), only for a VALID ticket that admits at least
  // one venue day; null otherwise (an online-only ticket has no QR).
  payload: string | null;
}

// POST /api/ticket-orders/status, the checkout's answer and the retry's.
export interface OrderView {
  orderId: string;
  status: TicketOrderStatus;
  // shareToken (fix/payments-go-live): the event's public share token, the
  // one its public page and checkout take (GET /api/public-events/:shareToken),
  // for a link back to the event; null once the event is private or archived
  // (its link no longer opens anything), or has no token.
  event: { name: string; hostName: string | null; shareToken: string | null };
  buyer: { name: string; email: string; phone: string | null };
  // allInUnitPriceCents: one ticket of the type alone, fees included (the
  // public page's allInPriceCents). The order's own total is amounts.totalCents.
  items: { ticketTypeId: string; typeName: string; quantity: number; unitPriceCents: number; allInUnitPriceCents: number }[];
  // Ticket 9, Round B: the seller of record (the organisation; null only on
  // an order from before with no organisation found), the refund and
  // cancellation policy as it stood at checkout (null on older orders), and
  // that e-velope's fees are not refundable.
  seller: { name: string | null };
  refundPolicy: string | null;
  feesRefundable: false;
  // As on the quote, by the order's own choice of who pays the fees; null
  // only when no seller's name is found.
  checkoutNotice: string | null;
  // The fees are the buyer's: all 0 when the organiser pays them (EG-63),
  // and totalCents is then subtotalCents.
  amounts: {
    subtotalCents: number;
    // The commission rate the order was priced at (basis points, 200 = 2%).
    commissionBps: number;
    commissionCents: number;
    platformFixedFeeCents: number;
    processingFeeCents: number;
    feesCents: number;
    totalCents: number;
    currency: string;
  };
  // While PENDING and the hold lasts: where to pay. Otherwise null.
  authorizationUrl: string | null;
  holdExpiresAt: Date | null;
  // PAID (and a chargeback still open): the tickets. Otherwise [].
  tickets: OrderTicketView[];
  // EG-80. PREPARING ("Preparing your tickets…"): ask again in a few
  // seconds. READY: POST /tickets-pdf downloads them. Null: no valid ticket.
  ticketsPdf: TicketsPdfState;
  // EG-80. Paid after its hold had run out, its tickets sold out meanwhile:
  // no tickets, a refund due from the organiser.
  refundDue: boolean;
  // Round 2c. Once the organiser has recorded that refund (status REFUNDED,
  // refundDue false): its amount, day (YYYY-MM-DD) and the words to show.
  organiserRefund: { amountCents: number; refundedOn: string; message: string } | null;
  // Round 3. Further payments for this order after it was paid (usually []):
  // they bought nothing, and the organiser refunds them. The order's own
  // status, tickets and refundDue say nothing of these. message: the words
  // to show, whether it is still due or has been refunded.
  duplicatePayments: { paymentId: string; amountCents: number; paidAt: Date; refundDue: boolean; refundedOn: string | null; message: string }[];
}

export type TicketsPdfState = 'PREPARING' | 'READY' | null;

export interface CheckoutResult extends OrderView {
  // Keep it: it opens this order (POST /status), in the body or a fragment,
  // never a path. Null when the checkout was matched by the same buyer and
  // items (not the client's own key): the tickets will be emailed.
  orderToken: string | null;
  reused: boolean;
}

// The retired invitation purchase path (ticket sales Round B).
export const TICKET_PURCHASE_RETIRED = 'TICKET_PURCHASE_RETIRED';
