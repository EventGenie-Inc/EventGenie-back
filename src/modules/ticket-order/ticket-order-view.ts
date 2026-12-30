import { buildPassPayload } from '../check-in-pass/check-in-pass-token.util.js';
import { type TicketFeePayer } from '@prisma/client';
import { formatGuestDate } from '../../shared/utils/guest-date.util.js';
import { isDuplicateRefundDue } from './duplicate-payment.util.js';
import { orderMoney } from './ticket-order-money.util.js';
import { type OrderRow } from './ticket-order.repository.js';
import { type OrderDayView, type OrderTicketView, type OrderView, type TicketsPdfState } from './ticket-order.types.js';
import { priceTicketOrder } from '../ticket-sales/ticket-fee-calculator.js';
import { getTicketFeeConfig } from '../../shared/payments/payments.config.js';
import { FEES_REFUNDABLE, checkoutNotice } from '../ticketing-terms/ticketing-terms.config.js';

// ─────────────────────────────────────────
//  WHAT A BUYER SEES OF THEIR ORDER (no sign-in: the order token)
//
//  An explicit allowlist (STEERING "Guest-facing responses"): never the
//  payout subaccount, the references, Paystack's fee, the idempotency key or
//  anyone else's details. Tickets only once the order is confirmed (PAID, or
//  a chargeback still open), each with its QR payload when it is VALID and
//  admits at least one venue day; an online day's link with it.
// ─────────────────────────────────────────

export interface EventForView {
  name: string;
  hostName: string | null;
  // The organisation's name now: the seller shown on an order from before
  // Round B, which has no copy of its own (TicketOrder.sellerName).
  sellerName?: string | null;
  // The link back to the event (publicShareTokenOf): null unless it opens.
  shareToken: string | null;
  eventDays: {
    id: string;
    label: string;
    date: Date;
    startTime: Date | null;
    endTime: Date | null;
    locationType: 'VENUE' | 'ONLINE' | null;
    location: string | null;
    address: string | null;
    onlineUrl: string | null;
  }[];
}

// The days a ticket admits: its type's at checkout (every live day, or the
// chosen ones still live), earliest first.
export const admittedDaysOf = <D extends { id: string; date: Date }>(
  item: { admitsAllDays: boolean; admittedDayIds: string[] },
  days: D[]
): D[] =>
  days
    .filter((d) => item.admitsAllDays || item.admittedDayIds.includes(d.id))
    .sort((a, b) => a.date.getTime() - b.date.getTime());

// A ticket's QR: only while it can admit someone at a door.
export const ticketPayloadOf = (
  ticket: { id: string; status: string },
  days: { locationType: 'VENUE' | 'ONLINE' | null }[]
): string | null =>
  ticket.status === 'VALID' && days.some((d) => d.locationType !== 'ONLINE') ? buildPassPayload({ id: ticket.id, kind: 'TICKET' }) : null;

export const ticketLabel = (index: number, count: number): string => `Ticket ${index} of ${count}`;

// Every ticket is named for its buyer (Ticket 9, Round A): "Lerato Mokoena ·
// Ticket 2 of 3", the same on the order page, the guest's page, the PDF, the
// door list and a scan. The position is indexInOrder, set once at
// confirmation, over the order's ticket count: a void never renumbers it.
export const namedTicket = (buyerName: string, index: number, count: number): string =>
  `${buyerName} · ${ticketLabel(index, count)}`;

// An order's tickets as the buyer sees them (the order page and the guest's
// page alike).
export const toTicketViews = (order: OrderRow, event: Pick<EventForView, 'eventDays'>): OrderTicketView[] =>
  order.tickets.map((t) => {
    const item = order.items.find((i) => i.id === t.orderItemId)!;
    const days = admittedDaysOf(item, event.eventDays);
    const valid = t.status === 'VALID';
    return {
      id: t.id,
      number: t.number,
      typeName: item.typeName,
      label: ticketLabel(t.indexInOrder, order.tickets.length),
      holderName: order.buyerName,
      name: namedTicket(order.buyerName, t.indexInOrder, order.tickets.length),
      status: t.status,
      days: days.map((d) => dayView(d, valid)),
      payload: ticketPayloadOf(t, days),
    };
  });

// The event's share token, only while its public link opens: public and not
// archived, the same rule as GET /api/public-events/:shareToken
// (eventRepository.findByShareToken, event-public.service.ts's findPublicEvent).
export const publicShareTokenOf = (event: { shareToken: string | null; visibility: string; isArchived: boolean }): string | null =>
  event.visibility === 'PUBLIC' && !event.isArchived ? event.shareToken : null;

// Confirmed: the tickets are the buyer's (a chargeback open keeps them
// valid; a mismatch held for review has none).
export const orderHasTickets = (order: { status: string; reviewReason: string | null }): boolean =>
  order.status === 'PAID' ||
  order.status === 'REFUNDED' ||
  order.status === 'REVERSED' ||
  (order.status === 'UNDER_REVIEW' && order.reviewReason === 'DISPUTE');

// Paid after its tickets had sold out, and not refunded yet (EG-80).
export const isRefundDue = (order: { status: string; reviewReason: string | null }): boolean =>
  order.status === 'UNDER_REVIEW' && order.reviewReason === 'SOLD_OUT';

// The PDF is built by the queue, just after the payment (EG-80). Orders
// from before it had theirs built with their email.
export const ticketsPdfStateOf = (order: {
  status: string;
  reviewReason: string | null;
  ticketsPdfReadyAt: Date | null;
  confirmationEmailSentAt: Date | null;
  tickets: { status: string }[];
}): TicketsPdfState => {
  if (!orderHasTickets(order) || !order.tickets.some((t) => t.status === 'VALID')) return null;
  return order.ticketsPdfReadyAt || order.confirmationEmailSentAt ? 'READY' : 'PREPARING';
};

const dayView = (d: EventForView['eventDays'][number], withLink: boolean): OrderDayView => ({
  id: d.id,
  label: d.label,
  date: d.date,
  startTime: d.startTime,
  endTime: d.endTime,
  locationType: d.locationType === 'ONLINE' ? 'ONLINE' : 'VENUE',
  location: d.locationType === 'ONLINE' ? 'Online' : d.location,
  address: d.locationType === 'ONLINE' ? null : d.address,
  onlineUrl: withLink && d.locationType === 'ONLINE' ? d.onlineUrl : null,
});

// What one ticket at this price costs alone, fees included: exactly what an
// order of that one ticket is charged (the one calculator, the same rate).
export const allInPriceOf = (unitPriceCents: number, commissionBps: number, feePayer: TicketFeePayer): number =>
  priceTicketOrder({ unitPriceCents, quantity: 1, feePayer }, getTicketFeeConfig(commissionBps)).totalCents;

const duplicatePaymentsOf = (order: OrderRow, sellerName: string | null): OrderView['duplicatePayments'] => {
  const amount = `R${(order.totalCents / 100).toFixed(2)}`;
  const seller = sellerName ?? 'The organiser';
  return order.payments.flatMap((p) =>
    p.duplicatePaidAt === null
      ? []
      : [
          {
            paymentId: p.id,
            amountCents: order.totalCents,
            paidAt: p.duplicatePaidAt,
            refundDue: isDuplicateRefundDue(p),
            refundedOn: p.organiserRefundedOn ? p.organiserRefundedOn.toISOString().slice(0, 10) : null,
            message: p.takenBackAs
              ? `Your second payment of ${amount} for this order was returned to you.`
              : p.organiserRefundedOn
                ? `${seller} has recorded your refund of ${amount} on ${formatGuestDate(p.organiserRefundedOn)}, for the second time you paid for this order.`
                : `You paid twice for this order. ${seller} will refund your second payment of ${amount}.`,
          },
        ]
  );
};

export const toOrderView = (order: OrderRow, event: EventForView, now: Date = new Date()): OrderView => {
  const confirmed = orderHasTickets(order);
  const latest = order.payments[order.payments.length - 1] ?? null;
  const holding = order.status === 'PENDING' && order.holdReleasedAt === null && order.holdExpiresAt > now;
  const guestsPay = order.feePayer === 'GUESTS';
  const sellerName = order.sellerName ?? event.sellerName ?? null;
  const bookingFeeCents = orderMoney(order).bookingFeeCents;
  const tickets: OrderTicketView[] = confirmed ? toTicketViews(order, event) : [];
  return {
    orderId: order.id,
    status: order.status,
    event: { name: event.name, hostName: event.hostName, shareToken: event.shareToken },
    buyer: { name: order.buyerName, email: order.buyerEmail, phone: order.buyerPhone },
    items: order.items.map((i) => ({
      ticketTypeId: i.ticketTypeId,
      typeName: i.typeName,
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      // One ticket of this type alone, all in, at the order's own rate: the
      // public page's allInPriceCents (Ticket 9, Round B).
      allInUnitPriceCents: allInPriceOf(i.unitPriceCents, order.commissionBps, order.feePayer),
    })),
    // Ticket 9, Round B: the seller of record and the policy, as the buyer
    // was shown them at checkout; e-velope's fees are never refunded.
    seller: { name: sellerName },
    refundPolicy: order.refundPolicyText,
    feesRefundable: FEES_REFUNDABLE,
    checkoutNotice: sellerName ? checkoutNotice(sellerName, order.feePayer, bookingFeeCents) : null,
    amounts: {
      subtotalCents: order.subtotalCents,
      // The fees as the buyer paid them. With the organiser paying (EG-63)
      // there are none: every one is 0 and the total is the tickets' price.
      commissionBps: guestsPay ? order.commissionBps : 0,
      commissionCents: guestsPay ? order.commissionCents : 0,
      platformFixedFeeCents: guestsPay ? order.platformFixedFeeCents : 0,
      processingFeeCents: guestsPay ? order.processingFeeCents : 0,
      feesCents: bookingFeeCents,
      totalCents: order.totalCents,
      currency: order.currency,
    },
    authorizationUrl: holding ? (latest?.authorizationUrl ?? null) : null,
    holdExpiresAt: holding ? order.holdExpiresAt : null,
    tickets,
    ticketsPdf: ticketsPdfStateOf(order),
    refundDue: isRefundDue(order),
    organiserRefund: order.organiserRefundedOn
      ? {
          amountCents: order.totalCents,
          refundedOn: order.organiserRefundedOn.toISOString().slice(0, 10),
          message: `${sellerName ?? 'The organiser'} has recorded your refund of R${(order.totalCents / 100).toFixed(2)} on ${formatGuestDate(order.organiserRefundedOn)}.`,
        }
      : null,
    duplicatePayments: duplicatePaymentsOf(order, sellerName),
  };
};
