import { type TicketFeePayer } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { ticketSalesCounts } from '../ticket/ticket-sales-count.util.js';
import { effectiveRemaining, placesLeftByDay } from '../ticket/ticket-day-capacity.util.js';
import { lastDayEndsAt } from '../ticket/ticket-validation.util.js';
import { formatSaLocal } from '../reminder-schedule/reminder-schedule-time.util.js';
import { priceTicketOrder, type TicketPrice } from './ticket-fee-calculator.js';
import { getTicketFeeConfig } from '../../shared/payments/payments.config.js';
import { type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import { resolveEventTicketCommissionBps } from './ticket-commission-rate.util.js';
import { ticketingControlsFor } from '../ticketing-control/ticketing-control.service.js';
import { FEES_REFUNDABLE } from '../ticketing-terms/ticketing-terms.config.js';

// ─────────────────────────────────────────
//  TICKET TYPES ON THE PUBLIC EVENT PAGE (ticket sales Round A)
//
//  GET /api/public-events/:shareToken's `ticketSales`, for an event selling
//  tickets (event-public.service.ts). An explicit allowlist, per visible
//  type: never a hidden or deleted type, never the payout account, never
//  how many are sold or how many there are. "Only N left" (`remaining`)
//  only when 10 or fewer are left (ONLY_N_LEFT_THRESHOLD).
//
//  Prices: the ticket's own (`priceCents`), the all-in price of one ticket
//  (`allInPriceCents`, what one ticket alone costs the guest), and the
//  fees for one ticket, split (commission, e-velope's fixed fee, processing).
//  When the organiser pays the fees (EG-63), allInPriceCents is priceCents
//  and every fee is 0.
//  Both are returned. The checkout's notice needs the cart's booking fee, so
//  it is on the quote and the order (checkoutNotice), not here. All from
//  the one fee calculator, at the event's plan's commission now (Round A2;
//  checkout stores the rate it used). A bigger order costs a little less than n × the
//  all-in price (Paystack's flat fee is charged once per payment); Round B's
//  checkout prices the order itself.
//
//  Availability (Round B's counts decide sold out):
//   SALES_ENDED      its sales window closed, or the event's last day ended;
//   NOT_YET_ON_SALE  its sales window hasn't opened;
//   SOLD_OUT         none left (sold, or held by checkouts in progress);
//   ON_SALE          otherwise.
//  "Left" is the type's EFFECTIVE remaining: the lowest of its own
//  remaining and the places left (counting holds) on each day it admits
//  that has a venue capacity (ticket-day-capacity.util.ts). SOLD_OUT and
//  "only N left" both use it. A day's capacity is never shown, only the
//  type's availability.
//  Pausing sales doesn't change a type's availability: `paused` says so
//  (the organiser's pause, or the super admin's on the organisation).
//
//  Ticket 9, Round B (what the buyer must see before paying): `sellerName`
//  (the organisation, the seller of record), the event's refund and
//  cancellation policy, and `feesRefundable` false. allInPriceCents is
//  exactly what an order of that one ticket is charged; POST
//  /api/ticket-orders/quote gives a cart's exact total.
// ─────────────────────────────────────────

export const ONLY_N_LEFT_THRESHOLD = 10;

export type PublicTicketAvailability = 'ON_SALE' | 'NOT_YET_ON_SALE' | 'SALES_ENDED' | 'SOLD_OUT';

export interface PublicTicketType {
  id: string;
  name: string;
  description: string | null;
  // The days it admits (every live day of the event, unless chosen ones).
  days: { id: string; label: string; date: Date }[];
  priceCents: number;
  allInPriceCents: number;
  fees: {
    commissionCents: number;
    platformFixedFeeCents: number;
    processingFeeCents: number;
    totalCents: number;
  };
  availability: PublicTicketAvailability;
  // The instants, and the same in South African time ("2027-03-02T18:00"),
  // as the organiser entered them.
  salesStart: Date | null;
  salesEnd: Date | null;
  salesStartLocal: string | null;
  salesEndLocal: string | null;
  // Only when 1 to 10 are left (and on sale); otherwise null.
  remaining: number | null;
  maxPerOrder: number;
}

export interface PublicTicketSales {
  // Sales paused (by the organiser, or e-velope): nothing can be bought for now.
  paused: boolean;
  // The seller of record: the organisation's name.
  sellerName: string;
  refundPolicy: string | null;
  feesRefundable: false;
  ticketTypes: PublicTicketType[];
}

// The fees as the guest pays them. With the organiser paying (EG-63), none:
// what comes out of the organiser's share is never shown to a guest.
const guestFeesOf = (fees: TicketPrice): PublicTicketType['fees'] => {
  const guestsPay = fees.feePayer === 'GUESTS';
  return {
    commissionCents: guestsPay ? fees.commissionCents : 0,
    platformFixedFeeCents: guestsPay ? fees.platformFixedFeeCents : 0,
    processingFeeCents: guestsPay ? fees.processingFeeCents : 0,
    totalCents: fees.bookingFeeCents,
  };
};

export const buildPublicTicketSales = async (
  event: Omit<EntitlementDerivableEvent, 'eventDays'> & {
    id: string;
    salesPaused: boolean;
    ticketRefundPolicy: string | null;
    ticketFeePayer: TicketFeePayer;
    eventDays: { id: string; label: string; date: Date; endTime: Date | null }[];
  },
  now: Date = new Date()
): Promise<PublicTicketSales> => {
  // A type with no quantity isn't sold (checkout refuses it; Ticket 9 Round
  // A, D7), so the public page doesn't offer it.
  const rows = await prisma.ticket.findMany({
    where: { eventId: event.id, isArchived: false, status: 'ACTIVE', totalQuantity: { not: null } },
    include: { admittedDays: { select: { eventDayId: true } } },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  const counts = await ticketSalesCounts(rows.map((r) => r.id));
  const liveDayIds = event.eventDays.map((d) => d.id);
  const placesLeft = await placesLeftByDay(liveDayIds, prisma, now);
  const eventEnds = lastDayEndsAt(event.eventDays);
  const feeConfig = getTicketFeeConfig(await resolveEventTicketCommissionBps(event, now));

  const ticketTypes = rows.map((row): PublicTicketType => {
    const fees = priceTicketOrder({ unitPriceCents: row.priceCents, quantity: 1, feePayer: event.ticketFeePayer }, feeConfig);
    const count = counts.get(row.id) ?? { sold: 0, held: 0 };
    const own = row.totalQuantity === null ? null : Math.max(0, row.totalQuantity - count.sold - count.held);
    const left = effectiveRemaining(own, { admitsAllDays: row.admitsAllDays, admittedDayIds: row.admittedDays.map((d) => d.eventDayId) }, liveDayIds, placesLeft);
    const availability: PublicTicketAvailability =
      (row.salesEnd && row.salesEnd <= now) || (eventEnds && eventEnds <= now)
        ? 'SALES_ENDED'
        : row.salesStart && row.salesStart > now
          ? 'NOT_YET_ON_SALE'
          : left === 0
            ? 'SOLD_OUT'
            : 'ON_SALE';
    const chosen = new Set(row.admittedDays.map((d) => d.eventDayId));
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      days: event.eventDays
        .filter((d) => row.admitsAllDays || chosen.has(d.id))
        .map((d) => ({ id: d.id, label: d.label, date: d.date })),
      priceCents: row.priceCents,
      allInPriceCents: fees.totalCents,
      fees: guestFeesOf(fees),
      availability,
      salesStart: row.salesStart,
      salesEnd: row.salesEnd,
      salesStartLocal: row.salesStart ? formatSaLocal(row.salesStart) : null,
      salesEndLocal: row.salesEnd ? formatSaLocal(row.salesEnd) : null,
      remaining: availability === 'ON_SALE' && left !== null && left <= ONLY_N_LEFT_THRESHOLD ? left : null,
      maxPerOrder: row.maxPerOrder,
    };
  });
  const [controls, tenant] = await Promise.all([
    ticketingControlsFor(event.tenantId),
    prisma.tenant.findUniqueOrThrow({ where: { id: event.tenantId }, select: { name: true } }),
  ]);
  return {
    paused: event.salesPaused || controls.effective.salesPaused,
    sellerName: tenant.name,
    refundPolicy: event.ticketRefundPolicy,
    feesRefundable: FEES_REFUNDABLE,
    ticketTypes,
  };
};
