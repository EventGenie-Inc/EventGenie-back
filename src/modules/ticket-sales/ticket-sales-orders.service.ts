import ExcelJS from 'exceljs';
import { type PlatformRole, Prisma, type TicketCancelReasonCode, type TicketFeePayer, type TicketOrderStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth } from '../../shared/prisma/set-join.util.js';
import { admittingTickets, idsOf, orderItems } from '../event/event-people.sql.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { eventService } from '../event/event.service.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { ticketOrderRepository } from '../ticket-order/ticket-order.repository.js';
import { ticketOrderConfirmService } from '../ticket-order/ticket-order-confirm.service.js';
import { orderMoney } from '../ticket-order/ticket-order-money.util.js';
import { ticketOrderEmails } from '../ticket-order/ticket-order-emails.js';
import { formatSaLocal } from '../reminder-schedule/reminder-schedule-time.util.js';
import { isRefundDue, namedTicket, ticketLabel } from '../ticket-order/ticket-order-view.js';
import { DUPLICATE_REFUNDS_DUE, isDuplicateRefundDue } from '../ticket-order/duplicate-payment.util.js';
import { ticketSalesCounts } from '../ticket/ticket-sales-count.util.js';
import { countDayBreakdown, dayPlacesLeft } from '../event-day/day-capacity.util.js';
import { PAYMENT_TRANSACTION_OPTIONS } from '../payment-webhook/payment-context.util.js';

// ─────────────────────────────────────────
//  THE ORGANISER'S SALES VIEW, AND CANCELLING TICKETS (ticket sales Round B)
//
//  /api/events/:eventId/ticket-sales/{summary,orders,orders/:orderId/cancel}:
//  the event's admins only (requireEventAdmin, then eventService.getScoped:
//  tenant scoping and the assignment lock). Buyers' names, emails and
//  phones are here and nowhere else an organiser-facing list reaches.
//
//  Cancelling (one ticket, some, or the whole order, with a reason): the
//  tickets are CANCELLED (their QR stops working at once), their places
//  freed, the buyer emailed (naming the tickets and the reason, and that the
//  organiser handles any refund), and it is audited. It can't be undone.
//  Nothing moves money and Paystack isn't called: refunds are the
//  organiser's own (Refunds, version 1).
//
//  Ticket 9, Round B: a cancel carries a reason code. REFUNDED means the
//  organiser refunded the buyer themselves: the reason may then be left out
//  ("Refunded by the organiser"), and an optional amount, date and method
//  note are kept on one TicketRefundRecord for the cancel (never counted
//  once per ticket). GET …/refunds lists those records; …/refunds/export is
//  the same as a spreadsheet. Still no money moves through e-velope.
//
//  EG-80, Round 2c: an order paid after its tickets had sold out has no
//  tickets to cancel, so its refund is recorded on the order itself
//  (orders/:orderId/refunded): the day and a note, both required. The same
//  TicketRefundRecord, for the whole amount, with no tickets on it. Round 3:
//  the same route and rules for the second payment of an order paid twice,
//  recorded on that payment; the order and its tickets don't change.
// ─────────────────────────────────────────

export const TICKET_CANCEL_CODES = {
  REASON_REQUIRED: 'TICKET_CANCEL_REASON_REQUIRED',
  NOTHING_TO_CANCEL: 'TICKET_CANCEL_NOTHING_TO_CANCEL',
  ORDER_NOT_FOUND: 'TICKET_ORDER_NOT_FOUND',
  INVALID: 'TICKET_CANCEL_REQUEST_INVALID',
  REFUND_INVALID: 'TICKET_CANCEL_REFUND_INVALID',
  REFUND_NOTE_REQUIRED: 'TICKET_REFUND_NOTE_REQUIRED',
  REFUND_DATE_REQUIRED: 'TICKET_REFUND_DATE_REQUIRED',
  REFUND_NOT_DUE: 'TICKET_REFUND_NOT_DUE',
  REFUND_PAYMENT_REQUIRED: 'TICKET_REFUND_PAYMENT_REQUIRED',
} as const;

// In exports.
export const FEE_PAYER_LABEL: Record<TicketFeePayer, string> = { GUESTS: 'Guest', ORGANISER: 'Organiser' };

export const DEFAULT_REFUND_REASON = 'Refunded by the organiser';
const MAX_METHOD_NOTE = 200;

interface RefundDetails {
  amountCents: number | null;
  refundedOn: Date | null;
  methodNote: string | null;
}

// The optional refund details; only with reasonCode REFUNDED.
const parseRefund = (raw: unknown, now: Date): RefundDetails => {
  if (raw === undefined || raw === null) return { amountCents: null, refundedOn: null, methodNote: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'refund must be an object.', TICKET_CANCEL_CODES.INVALID);
  const { amountCents, refundedOn, methodNote } = raw as { amountCents?: unknown; refundedOn?: unknown; methodNote?: unknown };
  const bad = (message: string) => new HttpError(422, message, TICKET_CANCEL_CODES.REFUND_INVALID);
  let amount: number | null = null;
  if (amountCents !== undefined && amountCents !== null) {
    if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents < 0 || amountCents > 100_000_000) {
      throw bad('The refund amount must be a whole number of cents, 0 or more.');
    }
    amount = amountCents;
  }
  let on: Date | null = null;
  if (refundedOn !== undefined && refundedOn !== null && refundedOn !== '') {
    if (typeof refundedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(refundedOn)) throw bad('The refund date must be a date (YYYY-MM-DD).');
    on = new Date(`${refundedOn}T00:00:00.000Z`);
    if (Number.isNaN(on.getTime()) || on.toISOString().slice(0, 10) !== refundedOn) throw bad('The refund date must be a date (YYYY-MM-DD).');
    // Not after today in South Africa (a day's grace for time zones).
    if (on.getTime() > now.getTime() + 24 * 60 * 60 * 1000) throw bad("The refund date can't be in the future.");
  }
  let note: string | null = null;
  if (methodNote !== undefined && methodNote !== null) {
    if (typeof methodNote !== 'string') throw bad('The refund method must be text.');
    note = methodNote.trim() || null;
    if (note && note.length > MAX_METHOD_NOTE) throw bad(`The refund method can be at most ${MAX_METHOD_NOTE} characters.`);
  }
  return { amountCents: amount, refundedOn: on, methodNote: note };
};

const organiserSideOf = (o: Parameters<typeof orderMoney>[0]) => {
  const { feePayer, commissionCents, processingFeeCents, feesDeductedCents, netCents, estimated } = orderMoney(o);
  return { feePayer, commissionCents, processingFeeCents, feesDeductedCents, organiserNetCents: netCents, estimated };
};

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const saDay = (at: Date): string => formatSaLocal(at).slice(0, 10);

const refundRecordsOf = (eventId: string) =>
  prisma.ticketRefundRecord.findMany({
    where: { eventId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      order: { select: { id: true, buyerName: true, buyerEmail: true, totalCents: true, feePayer: true, items: { select: { id: true, typeName: true } }, _count: { select: { tickets: true } } } },
      tickets: { orderBy: { indexInOrder: 'asc' }, select: { id: true, number: true, indexInOrder: true, orderItemId: true } },
    },
  });

const refundView = (r: Awaited<ReturnType<typeof refundRecordsOf>>[number]) => ({
  id: r.id,
  orderId: r.orderId,
  buyer: { name: r.order.buyerName, email: r.order.buyerEmail },
  // EG-63: what the guest paid for the whole order, fees included if they
  // paid them.
  guestPaidCents: r.order.totalCents,
  feePayer: r.order.feePayer,
  amountCents: r.amountCents,
  refundedOn: r.refundedOn ? r.refundedOn.toISOString().slice(0, 10) : null,
  methodNote: r.methodNote,
  reason: r.reason,
  recordedByUserId: r.recordedByUserId,
  recordedAt: r.createdAt,
  tickets: r.tickets.map((t) => ({
    id: t.id,
    number: t.number,
    typeName: r.order.items.find((i) => i.id === t.orderItemId)?.typeName ?? '',
    name: namedTicket(r.order.buyerName, t.indexInOrder, r.order._count.tickets),
  })),
});

const MAX_REASON = 500;
const PAGE_SIZE_MAX = 100;
// ?refundDue=: orders whose buyer the organiser still has to refund, because
// the payment came after the tickets had sold out (isRefundDue) or was the
// order's second (isDuplicateRefundDue).
const REFUND_DUE_KINDS = ['PAID_TWICE', 'SOLD_OUT'];

const refundDueWhere = async (eventId: string, kind: string): Promise<Prisma.TicketOrderWhereInput> => {
  if (kind === 'SOLD_OUT') return { status: 'UNDER_REVIEW', reviewReason: 'SOLD_OUT' };
  const due = await prisma.$queryRaw<{ orderId: string }[]>`
    SELECT DISTINCT "orderId" FROM (${inBoth(
      Prisma.sql`SELECT o."id" AS "k" FROM "TicketOrder" o WHERE o."eventId" = ${eventId}`,
      DUPLICATE_REFUNDS_DUE,
      Prisma.sql`l."k" AS "orderId"`
    )}) x`;
  return { id: { in: due.map((o) => o.orderId) } };
};
const ORDER_STATUSES: TicketOrderStatus[] = ['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'UNDER_REVIEW', 'REFUNDED', 'REVERSED'];


export const ticketSalesOrdersService = {
  // Per type: sold, remaining, and the organiser's revenue (the ticket
  // subtotal of tickets still valid: never the fees). Per live day, by date:
  // its capacity, the tickets admitting it sold and held, the guests
  // attending, and the places left for sales (null with no capacity), from
  // day-capacity.util.ts's CHECKOUT count.
  summary: async (eventId: string, role: PlatformRole, tenantId: string | null) => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    const types = await prisma.ticket.findMany({ where: { eventId, isArchived: false }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    const counts = await ticketSalesCounts(types.map((t) => t.id));
    // Counted by the database, by CONFIRMED_ORDER's rule (EG-80, Round 3).
    const events = idsOf([eventId]);
    const priced = inBoth(
      Prisma.sql`SELECT t."orderItemId" AS "k", t."ticketTypeId" FROM (${admittingTickets(events)}) t`,
      orderItems(events),
      Prisma.sql`l."ticketTypeId", r."unitPriceCents"`
    );
    const sales = await prisma.$queryRaw<{ ticketTypeId: string; sold: number; revenueCents: number }[]>`
      SELECT "ticketTypeId", COUNT(*)::int AS "sold", SUM("unitPriceCents")::float8 AS "revenueCents" FROM (${priced}) x GROUP BY 1`;
    const rows = types.map((t) => {
      const mine = sales.find((s) => s.ticketTypeId === t.id);
      const count = counts.get(t.id) ?? { sold: 0, held: 0 };
      return {
        ticketTypeId: t.id,
        name: t.name,
        status: t.status,
        priceCents: t.priceCents,
        quantity: t.totalQuantity,
        sold: mine?.sold ?? 0,
        held: count.held,
        remaining: t.totalQuantity === null ? null : Math.max(0, t.totalQuantity - count.sold - count.held),
        revenueCents: mine?.revenueCents ?? 0,
      };
    });
    const liveDays = [...event.eventDays].filter((d) => !d.isArchived).sort((a, b) => a.date.getTime() - b.date.getTime());
    const byDay = await countDayBreakdown(liveDays.map((d) => d.id), 'CHECKOUT');
    const days = liveDays.map((d) => {
      const c = byDay.get(d.id) ?? { guests: 0, sold: 0, held: 0, total: 0 };
      return {
        eventDayId: d.id,
        label: d.label,
        capacity: d.capacity,
        sold: c.sold,
        held: c.held,
        guests: c.guests,
        remaining: d.capacity === null ? null : dayPlacesLeft(d.capacity, c.total),
      };
    });
    return {
      types: rows,
      days,
      totals: { sold: rows.reduce((s, r) => s + r.sold, 0), revenueCents: rows.reduce((s, r) => s + r.revenueCents, 0) },
    };
  },

  // Orders, newest first: buyer, items, amounts, status, date, and each
  // ticket with its status and check-ins per day.
  orders: async (eventId: string, role: PlatformRole, tenantId: string | null, query: Record<string, unknown>) => {
    await eventService.getScoped(eventId, role, tenantId);
    const page = Math.max(1, Number.parseInt(String(query['page'] ?? '1'), 10) || 1);
    const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.parseInt(String(query['pageSize'] ?? '25'), 10) || 25));
    const status = typeof query['status'] === 'string' ? query['status'].toUpperCase() : null;
    if (status && !ORDER_STATUSES.includes(status as TicketOrderStatus)) throw new HttpError(400, 'Unknown order status.');
    const refundDue = typeof query['refundDue'] === 'string' && query['refundDue'] ? query['refundDue'].toUpperCase() : null;
    if (refundDue && !REFUND_DUE_KINDS.includes(refundDue)) throw new HttpError(400, 'refundDue must be PAID_TWICE or SOLD_OUT.');
    const search = typeof query['search'] === 'string' ? query['search'].trim() : '';
    const where: Prisma.TicketOrderWhereInput = {
      eventId,
      AND: [status ? { status: status as TicketOrderStatus } : {}, refundDue ? await refundDueWhere(eventId, refundDue) : {}],
      ...(search && {
        OR: [
          { buyerName: { contains: search, mode: 'insensitive' } },
          { buyerEmail: { contains: search, mode: 'insensitive' } },
          { tickets: { some: { number: { contains: search.toUpperCase() } } } },
        ],
      }),
    };
    const [total, rows] = await Promise.all([
      prisma.ticketOrder.count({ where }),
      prisma.ticketOrder.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          tickets: { orderBy: { indexInOrder: 'asc' }, include: { checkIns: true } },
          payments: { where: { duplicatePaidAt: { not: null } }, orderBy: { duplicatePaidAt: 'asc' } },
        },
      }),
    ]);
    return {
      page,
      pageSize,
      total,
      items: rows.map((o) => ({
        id: o.id,
        status: o.status,
        reviewReason: o.reviewReason,
        disputeStatus: o.disputeStatus,
        oversold: o.oversold,
        buyer: { name: o.buyerName, email: o.buyerEmail, phone: o.buyerPhone },
        items: o.items.map((i) => ({ ticketTypeId: i.ticketTypeId, typeName: i.typeName, quantity: i.quantity, unitPriceCents: i.unitPriceCents })),
        // feesCents: what the guest paid on top, so subtotal + fees = total
        // whoever pays (EG-63). The organiser's side is the rest.
        amounts: { subtotalCents: o.subtotalCents, feesCents: orderMoney(o).bookingFeeCents, totalCents: o.totalCents, currency: o.currency, ...organiserSideOf(o) },
        createdAt: o.createdAt,
        paidAt: o.paidAt,
        // EG-80: paid after its tickets had sold out. refundDue: the
        // organiser still has to refund it (orders/:orderId/refunded).
        soldOutPaidAt: o.soldOutPaidAt,
        refundDue: isRefundDue(o),
        organiserRefundedOn: o.organiserRefundedOn ? isoDay(o.organiserRefundedOn) : null,
        // Paid twice: each further payment, refunded on its own
        // (orders/:orderId/refunded with its paymentId).
        duplicatePayments: o.payments.map((p) => ({
          paymentId: p.id,
          reference: p.reference,
          amountCents: o.totalCents,
          paidAt: p.duplicatePaidAt,
          refundDue: isDuplicateRefundDue(p),
          organiserRefundedOn: p.organiserRefundedOn ? isoDay(p.organiserRefundedOn) : null,
          returnedByPaystack: p.takenBackAs !== null,
        })),
        tickets: o.tickets.map((t) => ({
          id: t.id,
          number: t.number,
          typeName: o.items.find((i) => i.id === t.orderItemId)?.typeName ?? '',
          label: ticketLabel(t.indexInOrder, o.tickets.length),
          name: namedTicket(o.buyerName, t.indexInOrder, o.tickets.length),
          status: t.status,
          cancelReason: t.cancelReason,
          cancelReasonCode: t.cancelReasonCode,
          refundRecordId: t.refundRecordId,
          voidedAt: t.voidedAt,
          checkIns: t.checkIns.map((c) => ({ eventDayId: c.eventDayId, checkedInAt: c.checkedInAt })),
        })),
      })),
    };
  },

  // { reason, reasonCode?, refund?, ticketIds? } (ticketIds left out: every
  // valid ticket of the order). reasonCode: OTHER (the default) or REFUNDED;
  // refund { amountCents?, refundedOn?, methodNote? } only with REFUNDED.
  cancel: async (eventId: string, orderId: string, userId: string, role: PlatformRole, tenantId: string | null, body: unknown) => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'The request body must be an object.', TICKET_CANCEL_CODES.INVALID);
    const { reason: rawReason, ticketIds: rawIds, reasonCode: rawCode, refund: rawRefund } = body as {
      reason?: unknown; ticketIds?: unknown; reasonCode?: unknown; refund?: unknown;
    };
    if (rawCode !== undefined && rawCode !== 'OTHER' && rawCode !== 'REFUNDED') {
      throw new HttpError(400, 'reasonCode must be OTHER or REFUNDED.', TICKET_CANCEL_CODES.INVALID);
    }
    const reasonCode: TicketCancelReasonCode = rawCode === 'REFUNDED' ? 'REFUNDED' : 'OTHER';
    if (reasonCode !== 'REFUNDED' && rawRefund !== undefined) {
      throw new HttpError(400, 'Refund details go with reasonCode REFUNDED.', TICKET_CANCEL_CODES.INVALID);
    }
    const refund = reasonCode === 'REFUNDED' ? parseRefund(rawRefund, new Date()) : null;
    const reason = (typeof rawReason === 'string' ? rawReason.trim() : '') || (reasonCode === 'REFUNDED' ? DEFAULT_REFUND_REASON : '');
    if (!reason) throw new HttpError(422, 'Give a reason: the buyer is told it.', TICKET_CANCEL_CODES.REASON_REQUIRED);
    if (reason.length > MAX_REASON) throw new HttpError(422, `The reason can be at most ${MAX_REASON} characters.`, TICKET_CANCEL_CODES.REASON_REQUIRED);
    if (rawIds !== undefined && (!Array.isArray(rawIds) || !rawIds.every((id) => typeof id === 'string') || rawIds.length === 0)) {
      throw new HttpError(400, 'ticketIds must be a list of ticket ids, or left out for the whole order.', TICKET_CANCEL_CODES.INVALID);
    }
    const ticketIds = rawIds === undefined ? null : [...new Set(rawIds as string[])];

    const outcome = await prisma.$transaction(async (tx) => {
      const found = await tx.ticketOrder.findFirst({ where: { id: orderId, eventId }, select: { id: true } });
      if (!found) throw new HttpError(404, 'Order not found', TICKET_CANCEL_CODES.ORDER_NOT_FOUND);
      await ticketOrderRepository.lock(tx, orderId);
      const order = (await ticketOrderRepository.findById(orderId, tx))!;
      if (ticketIds && !ticketIds.every((id) => order.tickets.some((t) => t.id === id))) {
        throw new HttpError(404, 'Ticket not found', TICKET_CANCEL_CODES.ORDER_NOT_FOUND);
      }
      const record = refund
        ? await tx.ticketRefundRecord.create({ data: { orderId, eventId, ...refund, reason, recordedByUserId: userId } })
        : null;
      const voided = await ticketOrderConfirmService.voidTickets(tx, order, 'CANCELLED', ticketIds, {
        cancelReason: reason,
        cancelledByUserId: userId,
        cancelReasonCode: reasonCode,
        ...(record && { refundRecordId: record.id }),
      });
      if (voided.length === 0) throw new HttpError(409, 'There are no valid tickets to cancel.', TICKET_CANCEL_CODES.NOTHING_TO_CANCEL);
      return { order, voided, record };
    }, PAYMENT_TRANSACTION_OPTIONS);

    const cancelled = outcome.order.tickets
      .filter((t) => outcome.voided.includes(t.id))
      .map((t) => ({
        ticketId: t.id,
        number: t.number,
        wasCheckedIn: t.checkIns.length > 0,
        checkedInDays: t.checkIns.map((c) => ({ eventDayId: c.eventDayId, checkedInAt: c.checkedInAt })),
      }));

    await adminAuditService
      .record({
        actorUserId: userId,
        tenantId: event.tenantId,
        action: ADMIN_AUDIT_ACTIONS.TICKETS_CANCELLED,
        details: {
          eventId,
          orderId,
          tickets: cancelled.map((c) => ({ ticketId: c.ticketId, number: c.number, wasCheckedIn: c.wasCheckedIn })),
          reason,
          reasonCode,
          ...(outcome.record && {
            refund: {
              recordId: outcome.record.id,
              amountCents: outcome.record.amountCents,
              refundedOn: outcome.record.refundedOn?.toISOString().slice(0, 10) ?? null,
              methodNote: outcome.record.methodNote,
            },
          }),
        },
      })
      .catch((err: unknown) => console.error(`[ticket-sales] audit entry for cancelling tickets of order ${orderId} not written:`, err));

    const emailSent = await ticketOrderEmails.cancelled(orderId, outcome.voided, reason, outcome.record ? { amountCents: outcome.record.amountCents } : null);
    return { orderId, cancelled, reasonCode, refundRecordId: outcome.record?.id ?? null, emailSent };
  },

  // { refundedOn: 'YYYY-MM-DD', note, paymentId? }: the organiser refunded a
  // payment that sold nothing: the order's own, that came after its tickets
  // had sold out, or a second one (paymentId). Without paymentId: the
  // order's own when it is one, else its only second payment. Asked again (a
  // double click, a colleague): the first record stands and is returned,
  // nothing is written.
  markRefunded: async (eventId: string, orderId: string, userId: string, role: PlatformRole, tenantId: string | null, body: unknown) => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'The request body must be an object.', TICKET_CANCEL_CODES.INVALID);
    const { refundedOn: rawOn, note: rawNote, paymentId: rawPaymentId } = body as { refundedOn?: unknown; note?: unknown; paymentId?: unknown };
    if (rawPaymentId !== undefined && rawPaymentId !== null && typeof rawPaymentId !== 'string') throw new HttpError(400, 'paymentId must be text.', TICKET_CANCEL_CODES.INVALID);
    const { refundedOn, methodNote } = parseRefund({ refundedOn: rawOn, methodNote: rawNote }, new Date());
    if (!methodNote) throw new HttpError(422, 'Add a note about the refund, such as the EFT reference.', TICKET_CANCEL_CODES.REFUND_NOTE_REQUIRED);
    if (!refundedOn) throw new HttpError(422, 'Give the date you refunded the buyer.', TICKET_CANCEL_CODES.REFUND_DATE_REQUIRED);

    return prisma.$transaction(async (tx) => {
      const found = await tx.ticketOrder.findFirst({ where: { id: orderId, eventId }, select: { id: true } });
      if (!found) throw new HttpError(404, 'Order not found', TICKET_CANCEL_CODES.ORDER_NOT_FOUND);
      await ticketOrderRepository.lock(tx, orderId);
      const order = await tx.ticketOrder.findUniqueOrThrow({ where: { id: orderId }, include: { payments: { where: { duplicatePaidAt: { not: null } } } } });
      const ownPayment = isRefundDue(order) || (order.status === 'REFUNDED' && order.organiserRefundedOn !== null);
      if (!rawPaymentId && !ownPayment && order.payments.length > 1) {
        throw new HttpError(422, 'This order was paid more than twice. Choose which payment you refunded.', TICKET_CANCEL_CODES.REFUND_PAYMENT_REQUIRED);
      }
      const second = rawPaymentId ? order.payments.find((p) => p.id === rawPaymentId) : ownPayment ? undefined : order.payments[0];
      if (rawPaymentId && !second) throw new HttpError(409, 'No refund is due on this payment.', TICKET_CANCEL_CODES.REFUND_NOT_DUE);
      const paymentId = second?.id ?? null;
      const recorded = second ? second.organiserRefundedOn !== null : order.status === 'REFUNDED' && order.organiserRefundedOn !== null;
      const due = second ? isDuplicateRefundDue(second) : isRefundDue(order);
      const paidAt = second ? second.duplicatePaidAt : order.soldOutPaidAt;
      const answer = (r: { id: string; amountCents: number | null; refundedOn: Date | null; methodNote: string | null; recordedByUserId: string; createdAt: Date }, alreadyRecorded: boolean) => ({
        orderId,
        paymentId,
        // The order's, which a second payment's refund leaves as it was.
        status: second ? order.status : ('REFUNDED' as const),
        refundDue: false,
        refundRecordId: r.id,
        amountCents: r.amountCents,
        refundedOn: r.refundedOn ? isoDay(r.refundedOn) : null,
        note: r.methodNote,
        recordedByUserId: r.recordedByUserId,
        recordedAt: r.createdAt,
        alreadyRecorded,
      });
      if (recorded) {
        return answer(await tx.ticketRefundRecord.findFirstOrThrow({ where: { orderId, paymentId }, orderBy: { createdAt: 'desc' } }), true);
      }
      if (!due) throw new HttpError(409, 'No refund is due on this order.', TICKET_CANCEL_CODES.REFUND_NOT_DUE);
      if (isoDay(refundedOn) > saDay(new Date())) throw new HttpError(422, "The refund date can't be in the future.", TICKET_CANCEL_CODES.REFUND_INVALID);
      if (paidAt && isoDay(refundedOn) < saDay(paidAt)) {
        throw new HttpError(422, "The refund date can't be before the buyer paid.", TICKET_CANCEL_CODES.REFUND_INVALID);
      }
      const record = await tx.ticketRefundRecord.create({
        data: { orderId, eventId, paymentId, amountCents: order.totalCents, refundedOn, methodNote, reason: DEFAULT_REFUND_REASON, recordedByUserId: userId },
      });
      if (second) await tx.ticketOrderPayment.update({ where: { id: second.id }, data: { organiserRefundedOn: refundedOn } });
      // reviewReason goes with UNDER_REVIEW; soldOutPaidAt still says why.
      else await tx.ticketOrder.update({ where: { id: orderId }, data: { status: 'REFUNDED', reviewReason: null, organiserRefundedOn: refundedOn } });
      await adminAuditService.record(
        {
          actorUserId: userId,
          tenantId: event.tenantId,
          action: ADMIN_AUDIT_ACTIONS.TICKET_ORDER_REFUND_RECORDED,
          details: { eventId, orderId, ...(paymentId && { paymentId }), refundRecordId: record.id, amountCents: order.totalCents, refundedOn: isoDay(refundedOn), note: methodNote },
        },
        tx
      );
      return answer(record, false);
    }, PAYMENT_TRANSACTION_OPTIONS);
  },

  // GET …/refunds: the refunds this event's organiser recorded, newest first.
  refunds: async (eventId: string, role: PlatformRole, tenantId: string | null) => {
    await eventService.getScoped(eventId, role, tenantId);
    const records = (await refundRecordsOf(eventId)).map(refundView);
    return {
      items: records,
      totals: {
        records: records.length,
        tickets: records.reduce((n, r) => n + r.tickets.length, 0),
        // Only the amounts given.
        amountCents: records.reduce((n, r) => n + (r.amountCents ?? 0), 0),
      },
    };
  },

  // GET …/refunds/export: the same, one row per refund, as .xlsx.
  exportRefunds: async (eventId: string, role: PlatformRole, tenantId: string | null): Promise<{ buffer: Buffer; filename: string }> => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    const records = (await refundRecordsOf(eventId)).map(refundView);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Refunds');
    sheet.columns = [
      { header: 'Recorded', key: 'recordedAt', width: 20 },
      { header: 'Buyer', key: 'buyer', width: 24 },
      { header: 'Buyer email', key: 'email', width: 30 },
      { header: 'Tickets', key: 'tickets', width: 60 },
      { header: 'Number of tickets', key: 'count', width: 10 },
      { header: 'Guest paid for the order (R)', key: 'guestPaid', width: 16 },
      { header: 'Fees paid by', key: 'feePayer', width: 14 },
      { header: 'Amount refunded (R)', key: 'amount', width: 16 },
      { header: 'Refunded on', key: 'refundedOn', width: 14 },
      { header: 'Method', key: 'method', width: 28 },
      { header: 'Reason', key: 'reason', width: 40 },
      { header: 'Order', key: 'orderId', width: 28 },
    ];
    sheet.getRow(1).font = { bold: true };
    for (const r of records) {
      sheet.addRow({
        recordedAt: r.recordedAt.toISOString().replace('T', ' ').slice(0, 16),
        buyer: r.buyer.name,
        email: r.buyer.email,
        tickets: r.tickets.map((t) => `${t.name} (${t.number}, ${t.typeName})`).join('; '),
        count: r.tickets.length,
        guestPaid: r.guestPaidCents / 100,
        feePayer: FEE_PAYER_LABEL[r.feePayer],
        amount: r.amountCents === null ? '' : r.amountCents / 100,
        refundedOn: r.refundedOn ?? '',
        method: r.methodNote ?? '',
        reason: r.reason,
        orderId: r.orderId,
      });
    }
    const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'event';
    return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `${slug}-refunds.xlsx` };
  },
};
