import { type PlatformRole, type TicketOrderStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { centsToDecimalString } from '../../shared/payments/money.util.js';
import { formatSaLocal } from '../reminder-schedule/reminder-schedule-time.util.js';
import { eventService } from '../event/event.service.js';
import { csvCell } from '../feedback/feedback-export.util.js';
import { orderMoney } from '../ticket-order/ticket-order-money.util.js';
import { isRefundDue } from '../ticket-order/ticket-order-view.js';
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
//
//  A payment that came after its tickets had sold out (EG-80, Round 2c) has a
//  row of its own, kind PAID_AFTER_SELL_OUT: no tickets, but Paystack split
//  it to the organiser like any other, so its amounts and fees are in the
//  totals, which say how much of them it is. It stays there once the
//  organiser has refunded the buyer: they paid that themselves, and the
//  payout doesn't change.
// ─────────────────────────────────────────

const PAGE_SIZE_MAX = 200;
const TAKEN_BACK: TicketOrderStatus[] = ['REFUNDED', 'REVERSED'];

const STATUS_LABEL: Partial<Record<TicketOrderStatus, string>> = {
  PAID: 'Paid',
  UNDER_REVIEW: 'Paid (chargeback open)',
  REFUNDED: 'Refunded through Paystack',
  REVERSED: 'Chargeback lost',
};

const statusLabelOf = (o: { status: TicketOrderStatus; soldOutPaidAt: Date | null; organiserRefundedOn: Date | null }): string => {
  if (o.organiserRefundedOn) return `Paid after sell-out: refunded on ${o.organiserRefundedOn.toISOString().slice(0, 10)}`;
  if (o.soldOutPaidAt && !TAKEN_BACK.includes(o.status)) return 'Paid after sell-out: refund due';
  return STATUS_LABEL[o.status] ?? o.status;
};

const rowsOf = async (eventId: string) => {
  const orders = await prisma.ticketOrder.findMany({
    // Paid: one held for a payment mismatch never was (both are null).
    where: { eventId, OR: [{ paidAt: { not: null } }, { soldOutPaidAt: { not: null } }] },
    orderBy: { id: 'asc' },
    include: { items: { select: { quantity: true } } },
  });
  const rows = orders.map((o) => {
    const money = orderMoney(o);
    const soldOut = o.paidAt === null;
    const counted = !TAKEN_BACK.includes(o.status) || o.organiserRefundedOn !== null;
    return {
      orderId: o.id,
      kind: soldOut ? ('PAID_AFTER_SELL_OUT' as const) : ('SALE' as const),
      paidAt: (o.paidAt ?? o.soldOutPaidAt)!,
      status: o.status,
      statusLabel: statusLabelOf(o),
      refundDue: isRefundDue(o),
      refundedOn: o.organiserRefundedOn ? o.organiserRefundedOn.toISOString().slice(0, 10) : null,
      buyerName: o.buyerName,
      paystackReference: o.paidReference,
      // None was issued for a payment after sell-out.
      tickets: soldOut ? 0 : o.items.reduce((n, i) => n + i.quantity, 0),
      ...money,
      netCents: counted ? money.netCents : null,
      currency: o.currency,
    };
  });
  return rows.sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
};

type StatementRow = Awaited<ReturnType<typeof rowsOf>>[number];

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// What the totals are made of, in words: the CSV's last line and the page.
const includesText = (sales: number, late: number, takenBack: number): string =>
  [
    `Includes ${count(sales, 'sale', 'sales')}${late ? ` and ${count(late, 'payment', 'payments')} received after sell-out` : ''}.`,
    ...(late ? ['Refunds you pay buyers yourself are not taken off.'] : []),
    ...(takenBack ? [`Leaves out ${count(takenBack, 'order', 'orders')} refunded through Paystack or lost to a chargeback.`] : []),
  ].join(' ');

const totalsOf = (rows: StatementRow[]) => {
  const counted = rows.filter((r) => r.netCents !== null);
  const sum = (pick: (r: StatementRow) => number) => counted.reduce((n, r) => n + pick(r), 0);
  const late = counted.filter((r) => r.kind === 'PAID_AFTER_SELL_OUT');
  const lateSum = (of: StatementRow[], pick: (r: StatementRow) => number) => of.reduce((n, r) => n + pick(r), 0);
  const due = late.filter((r) => r.refundDue);
  const takenBackOrders = rows.length - counted.length;
  return {
    orders: counted.length,
    tickets: sum((r) => r.tickets),
    salesCents: sum((r) => r.salesCents),
    bookingFeeCents: sum((r) => r.bookingFeeCents),
    guestPaidCents: sum((r) => r.guestPaidCents),
    feesDeductedCents: sum((r) => r.feesDeductedCents),
    netCents: sum((r) => r.netCents ?? 0),
    // Orders listed but in none of these totals (the money went back).
    takenBackOrders,
    // How much of the totals above came from payments after sell-out.
    // refundDueCents: what those buyers paid and are still owed.
    paidAfterSellOut: {
      orders: late.length,
      guestPaidCents: lateSum(late, (r) => r.guestPaidCents),
      netCents: lateSum(late, (r) => r.netCents ?? 0),
      refundDueOrders: due.length,
      refundDueCents: lateSum(due, (r) => r.guestPaidCents),
    },
    includes: includesText(counted.length - late.length, late.length, takenBackOrders),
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
    const statement = await rowsOf(eventId);
    const totals = totalsOf(statement);
    const rows = statement.map((r) => [
      formatSaLocal(r.paidAt).replace('T', ' '),
      r.orderId,
      r.paystackReference,
      r.buyerName,
      r.statusLabel,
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
    // The last line, so it can be checked against the payout.
    const sumOf = (pick: (r: StatementRow) => number) => centsToDecimalString(statement.reduce((n, r) => n + (r.netCents === null ? 0 : pick(r)), 0));
    const totalRow = [
      'Total',
      null,
      null,
      null,
      totals.includes,
      totals.tickets,
      centsToDecimalString(totals.salesCents),
      null,
      centsToDecimalString(totals.bookingFeeCents),
      centsToDecimalString(totals.guestPaidCents),
      sumOf((r) => r.commissionCents),
      sumOf((r) => r.processingFeeCents),
      centsToDecimalString(totals.feesDeductedCents),
      centsToDecimalString(totals.netCents),
    ];
    const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'event';
    return {
      filename: `${slug}-ticket-statement.csv`,
      // The byte order mark lets Excel read accents.
      csv: '\uFEFF' + [CSV_HEADER, ...rows, totalRow].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    };
  },
};
