import { type PlatformRole, type TicketOrderStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { centsToDecimalString } from '../../shared/payments/money.util.js';
import { formatSaLocal } from '../reminder-schedule/reminder-schedule-time.util.js';
import { eventService } from '../event/event.service.js';
import { csvCell } from '../feedback/feedback-export.util.js';
import { orderMoney } from '../ticket-order/ticket-order-money.util.js';
import { FEE_PAYER_LABEL } from './ticket-sales-orders.service.js';

// ─────────────────────────────────────────
//  THE PAYOUT STATEMENT (EG-63; Ticketing Terms draft: "payout statements
//  show sales, fees deducted and the amount paid")
//
//  /api/events/:eventId/ticket-sales/statement (and /export, a CSV): every
//  order of the event that was paid, oldest first: its sales (the tickets'
//  price), the booking fee the guest paid, the fees taken out of the
//  organiser's share and who paid them, and the net. Read from each order's
//  own columns, never priced again.
//
//  The net is what Paystack's split sends to the organiser's payout account
//  for that order. Paystack pays it out on its own schedule: this is not a
//  bank statement and doesn't say when an amount arrived. When the organiser
//  pays the fees, the processing fee is the one Paystack really took;
//  `estimated` marks an order where Paystack didn't say it.
//
//  A cancelled ticket stays in its order's figures: cancelling moves no money
//  through e-velope, and fees aren't refunded. An order refunded through
//  Paystack or lost to a chargeback is listed with its status, but has no net
//  and is in no total: the money went back.
// ─────────────────────────────────────────

const PAGE_SIZE_MAX = 200;
const TAKEN_BACK: TicketOrderStatus[] = ['REFUNDED', 'REVERSED'];

const STATUS_LABEL: Partial<Record<TicketOrderStatus, string>> = {
  PAID: 'Paid',
  UNDER_REVIEW: 'Paid (chargeback open)',
  REFUNDED: 'Refunded through Paystack',
  REVERSED: 'Chargeback lost',
};

const rowsOf = async (eventId: string) => {
  const orders = await prisma.ticketOrder.findMany({
    // Paid: one held for a payment mismatch never was (paidAt is null).
    where: { eventId, paidAt: { not: null } },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
    include: { items: { select: { quantity: true } } },
  });
  return orders.map((o) => {
    const money = orderMoney(o);
    const counted = !TAKEN_BACK.includes(o.status);
    return {
      orderId: o.id,
      paidAt: o.paidAt!,
      status: o.status,
      buyerName: o.buyerName,
      paystackReference: o.paidReference,
      tickets: o.items.reduce((n, i) => n + i.quantity, 0),
      ...money,
      netCents: counted ? money.netCents : null,
      currency: o.currency,
    };
  });
};

type StatementRow = Awaited<ReturnType<typeof rowsOf>>[number];

const totalsOf = (rows: StatementRow[]) => {
  const counted = rows.filter((r) => r.netCents !== null);
  const sum = (pick: (r: StatementRow) => number) => counted.reduce((n, r) => n + pick(r), 0);
  return {
    orders: counted.length,
    tickets: sum((r) => r.tickets),
    salesCents: sum((r) => r.salesCents),
    bookingFeeCents: sum((r) => r.bookingFeeCents),
    guestPaidCents: sum((r) => r.guestPaidCents),
    feesDeductedCents: sum((r) => r.feesDeductedCents),
    netCents: sum((r) => r.netCents ?? 0),
    // Orders listed but in none of these totals (the money went back).
    takenBackOrders: rows.length - counted.length,
  };
};

const CSV_HEADER = [
  'Paid (SAST)',
  'Order',
  'Paystack reference',
  'Buyer',
  'Status',
  'Tickets',
  'Sales (ZAR)',
  'Fees paid by',
  'Booking fee paid by guest (ZAR)',
  'Guest paid (ZAR)',
  'e-velope commission (ZAR)',
  'Processing fee (ZAR)',
  'Fees deducted from you (ZAR)',
  'Net to you (ZAR)',
];

export const ticketStatementService = {
  // ?page&pageSize (default 50): the totals are always the whole event's.
  statement: async (eventId: string, role: PlatformRole, tenantId: string | null, query: Record<string, unknown>) => {
    await eventService.getScoped(eventId, role, tenantId);
    const page = Math.max(1, Number.parseInt(String(query['page'] ?? '1'), 10) || 1);
    const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.parseInt(String(query['pageSize'] ?? '50'), 10) || 50));
    const rows = await rowsOf(eventId);
    return { page, pageSize, total: rows.length, totals: totalsOf(rows), items: rows.slice((page - 1) * pageSize, page * pageSize) };
  },

  exportCsv: async (eventId: string, role: PlatformRole, tenantId: string | null): Promise<{ csv: string; filename: string }> => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    const rows = (await rowsOf(eventId)).map((r) => [
      formatSaLocal(r.paidAt).replace('T', ' '),
      r.orderId,
      r.paystackReference,
      r.buyerName,
      STATUS_LABEL[r.status] ?? r.status,
      r.tickets,
      centsToDecimalString(r.salesCents),
      FEE_PAYER_LABEL[r.feePayer],
      centsToDecimalString(r.bookingFeeCents),
      centsToDecimalString(r.guestPaidCents),
      centsToDecimalString(r.commissionCents),
      centsToDecimalString(r.processingFeeCents),
      centsToDecimalString(r.feesDeductedCents),
      r.netCents === null ? null : centsToDecimalString(r.netCents),
    ]);
    const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'event';
    return {
      filename: `${slug}-ticket-statement.csv`,
      // The byte order mark lets Excel read accents.
      csv: '\uFEFF' + [CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    };
  },
};
