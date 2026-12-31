import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Prisma, type PlatformRole, type TicketOrderStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth } from '../../shared/prisma/set-join.util.js';
import { restBetweenBatches } from '../../shared/utils/send-as-written.util.js';
import { centsToDecimalString } from '../../shared/payments/money.util.js';
import { formatSaLocal } from '../reminder-schedule/reminder-schedule-time.util.js';
import { eventService } from '../event/event.service.js';
import { csvCell } from '../feedback/feedback-export.util.js';
import { orderMoney } from '../ticket-order/ticket-order-money.util.js';
import { isRefundDue } from '../ticket-order/ticket-order-view.js';
import { isDuplicateRefundDue } from '../ticket-order/duplicate-payment.util.js';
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
//  Two kinds of payment sold nothing, and each has a row of its own with no
//  tickets: one that came after its tickets had sold out (EG-80, Round 2c,
//  PAID_AFTER_SELL_OUT), and one for an order already paid for (Round 3,
//  PAID_TWICE; the order's first payment is its own row). Paystack split them
//  to the organiser like any other, so their amounts and fees are in the
//  totals, which say how much of them it is. They stay there once the
//  organiser has refunded the buyer: they paid that themselves, and the
//  payout doesn't change.
// ─────────────────────────────────────────

const PAGE_SIZE_MAX = 200;
const BATCH = 300;
const TAKEN_BACK: TicketOrderStatus[] = ['REFUNDED', 'REVERSED'];

const STATUS_LABEL: Partial<Record<TicketOrderStatus, string>> = {
  PAID: 'Paid',
  UNDER_REVIEW: 'Paid (chargeback open)',
  REFUNDED: 'Refunded through Paystack',
  REVERSED: 'Chargeback lost',
};

type Kind = 'SALE' | 'PAID_AFTER_SELL_OUT' | 'PAID_TWICE';
const NOT_A_SALE = { PAID_AFTER_SELL_OUT: 'Paid after sell-out', PAID_TWICE: 'Paid twice' } as const;

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

interface Position {
  paidAt: Date;
  orderId: string;
  // '' is the order's own payment; otherwise its duplicate payment's id.
  paymentId: string;
}

const secondPayments = (eventId: string): Prisma.Sql =>
  inBoth(
    Prisma.sql`SELECT o."id" AS "k" FROM "TicketOrder" o WHERE o."eventId" = ${eventId}`,
    Prisma.sql`SELECT p."orderId" AS "k", p."id", p."duplicatePaidAt" FROM "TicketOrderPayment" p WHERE p."duplicatePaidAt" IS NOT NULL`,
    Prisma.sql`r."duplicatePaidAt" AS "paidAt", l."k" AS "orderId", r."id" AS "paymentId"`
  );

// Which rows, in order: the orders paid (one held for a payment mismatch
// never was: both its dates are null) and the duplicate payments.
const findPositions = (eventId: string, page: { after?: Position; skip?: number; take: number }) =>
  prisma.$queryRaw<Position[]>`
    SELECT r."paidAt", r."orderId", r."paymentId" FROM (
      SELECT COALESCE(o."paidAt", o."soldOutPaidAt") AS "paidAt", o."id" AS "orderId", '' AS "paymentId"
      FROM "TicketOrder" o WHERE o."eventId" = ${eventId} AND (o."paidAt" IS NOT NULL OR o."soldOutPaidAt" IS NOT NULL)
      UNION ALL
      SELECT p."paidAt", p."orderId", p."paymentId" FROM (${secondPayments(eventId)}) p
    ) r
    ${page.after ? Prisma.sql`WHERE (r."paidAt", r."orderId", r."paymentId") > (${page.after.paidAt}, ${page.after.orderId}, ${page.after.paymentId})` : Prisma.empty}
    ORDER BY r."paidAt", r."orderId", r."paymentId"
    LIMIT ${page.take} OFFSET ${page.skip ?? 0}`;

const findRows = async (eventId: string, page: Parameters<typeof findPositions>[1]) => {
  const positions = await findPositions(eventId, page);
  const ids = [...new Set(positions.map((p) => p.orderId))];
  const orders = new Map(
    (
      await prisma.ticketOrder.findMany({
        where: { id: { in: ids } },
        include: { items: { select: { quantity: true } }, payments: { where: { duplicatePaidAt: { not: null } } } },
      })
    ).map((o) => [o.id, o])
  );
  return positions.map(({ paidAt, orderId, paymentId }) => {
    const o = orders.get(orderId)!;
    const twice = o.payments.find((p) => p.id === paymentId);
    const kind: Kind = twice ? 'PAID_TWICE' : o.paidAt === null ? 'PAID_AFTER_SELL_OUT' : 'SALE';
    // A duplicate's own status: refunded by the organiser, taken back
    // through Paystack, or neither.
    const status: TicketOrderStatus = twice ? (twice.takenBackAs ?? (twice.organiserRefundedOn ? 'REFUNDED' : 'UNDER_REVIEW')) : o.status;
    const { organiserRefundedOn } = twice ?? o;
    const refundDue = twice ? isDuplicateRefundDue(twice) : isRefundDue(o);
    // The same prices, with Paystack's real fee on this payment.
    const money = orderMoney(twice ? { ...o, actualFeeCents: twice.actualFeeCents } : o);
    const counted = !TAKEN_BACK.includes(status) || organiserRefundedOn !== null;
    return {
      orderId,
      // The payment to name when recording its refund (PAID_TWICE only).
      paymentId: twice ? twice.id : null,
      kind,
      paidAt,
      status,
      statusLabel:
        kind !== 'SALE' && organiserRefundedOn
          ? `${NOT_A_SALE[kind]}: refunded on ${isoDay(organiserRefundedOn)}`
          : kind !== 'SALE' && !TAKEN_BACK.includes(status)
            ? `${NOT_A_SALE[kind]}: refund due`
            : (STATUS_LABEL[status] ?? status),
      refundDue,
      refundedOn: organiserRefundedOn ? isoDay(organiserRefundedOn) : null,
      buyerName: o.buyerName,
      paystackReference: twice ? twice.reference : o.paidReference,
      tickets: kind === 'SALE' ? o.items.reduce((n, i) => n + i.quantity, 0) : 0,
      ...money,
      netCents: counted ? money.netCents : null,
      currency: o.currency,
      position: { paidAt, orderId, paymentId },
    };
  });
};

type StatementRow = Awaited<ReturnType<typeof findRows>>[number];

// Every row, BATCH at a time (EG-80, Round 3): other requests are served in
// between, however many orders the event has.
const batchesOf = async function* (eventId: string) {
  let after: Position | undefined;
  for (;;) {
    const rows: StatementRow[] = await findRows(eventId, { ...(after && { after }), take: BATCH });
    if (rows.length > 0) yield rows;
    if (rows.length < BATCH) return;
    after = rows[rows.length - 1]!.position;
    await restBetweenBatches();
  }
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const listed = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

// What the totals are made of, in words: the CSV's last line and the page.
const includesText = (sales: number, late: number, twice: number, takenBack: number): string =>
  [
    `Includes ${listed([
      count(sales, 'sale', 'sales'),
      ...(late ? [`${count(late, 'payment', 'payments')} received after sell-out`] : []),
      ...(twice ? [count(twice, 'second payment for an order already paid', 'second payments for orders already paid')] : []),
    ])}.`,
    ...(late + twice ? ['Refunds you pay buyers yourself are not taken off.'] : []),
    ...(takenBack ? [`Leaves out ${count(takenBack, 'payment', 'payments')} refunded through Paystack or lost to a chargeback.`] : []),
  ].join(' ');

const SUMMED = ['tickets', 'salesCents', 'bookingFeeCents', 'guestPaidCents', 'commissionCents', 'processingFeeCents', 'feesDeductedCents'] as const;

const newTotals = () => {
  const sums = { tickets: 0, salesCents: 0, bookingFeeCents: 0, guestPaidCents: 0, commissionCents: 0, processingFeeCents: 0, feesDeductedCents: 0, netCents: 0 };
  const part = () => ({ orders: 0, guestPaidCents: 0, netCents: 0, refundDueOrders: 0, refundDueCents: 0 });
  const of: Record<Kind, ReturnType<typeof part>> = { SALE: part(), PAID_AFTER_SELL_OUT: part(), PAID_TWICE: part() };
  let takenBackOrders = 0;
  return {
    add: (rows: StatementRow[]): void => {
      for (const r of rows) {
        if (r.netCents === null) {
          takenBackOrders++;
          continue;
        }
        for (const key of SUMMED) sums[key] += r[key];
        sums.netCents += r.netCents;
        const kind = of[r.kind];
        kind.orders++;
        kind.guestPaidCents += r.guestPaidCents;
        kind.netCents += r.netCents;
        if (r.refundDue) {
          kind.refundDueOrders++;
          kind.refundDueCents += r.guestPaidCents;
        }
      }
    },
    result: () => {
      const { commissionCents, processingFeeCents, ...shown } = sums;
      return {
        fees: { commissionCents, processingFeeCents },
        totals: {
          // Payments counted, the two kinds below included.
          orders: of.SALE.orders + of.PAID_AFTER_SELL_OUT.orders + of.PAID_TWICE.orders,
          ...shown,
          // Listed but in none of these totals (the money went back).
          takenBackOrders,
          // How much of the totals above came from payments that sold
          // nothing. refundDueCents: what those buyers are still owed.
          paidAfterSellOut: of.PAID_AFTER_SELL_OUT,
          paidTwice: of.PAID_TWICE,
          includes: includesText(of.SALE.orders, of.PAID_AFTER_SELL_OUT.orders, of.PAID_TWICE.orders, takenBackOrders),
        },
      };
    },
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
    const sum = newTotals();
    for await (const rows of batchesOf(eventId)) sum.add(rows);
    const { totals } = sum.result();
    const rows = await findRows(eventId, { skip: (page - 1) * pageSize, take: pageSize });
    return { page, pageSize, total: totals.orders + totals.takenBackOrders, totals, items: rows.map(({ position: _position, ...row }) => row) };
  },

  exportCsv: async (eventId: string, role: PlatformRole, tenantId: string | null): Promise<{ write: (out: Writable) => Promise<void>; filename: string }> => {
    const event = await eventService.getScoped(eventId, role, tenantId);
    const cells = (r: StatementRow) => [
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
    ];
    const lines = (rows: (string | number | null)[][]): string => rows.map((row) => row.map(csvCell).join(',') + '\r\n').join('');
    const csv = async function* () {
      const sum = newTotals();
      // The byte order mark lets Excel read accents.
      yield '\uFEFF' + lines([CSV_HEADER]);
      for await (const rows of batchesOf(eventId)) {
        sum.add(rows);
        yield lines(rows.map(cells));
      }
      // The last line, so it can be checked against the payout.
      const { totals, fees } = sum.result();
      yield lines([
        [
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
          centsToDecimalString(fees.commissionCents),
          centsToDecimalString(fees.processingFeeCents),
          centsToDecimalString(totals.feesDeductedCents),
          centsToDecimalString(totals.netCents),
        ],
      ]);
    };
    const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'event';
    return {
      filename: `${slug}-ticket-statement.csv`,
      write: (out) => pipeline(Readable.from(csv()), out),
    };
  },
};
