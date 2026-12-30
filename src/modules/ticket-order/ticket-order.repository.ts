import { Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

import { DUPLICATE_REFUND_DUE } from './duplicate-payment.util.js';

type Db = Prisma.TransactionClient | typeof prisma;

// Everything an order's views and rules read: items, every payment attempt,
// its tickets with their check-ins.
export const orderInclude = {
  items: { orderBy: { createdAt: 'asc' } },
  payments: { orderBy: { createdAt: 'asc' } },
  tickets: { orderBy: { indexInOrder: 'asc' }, include: { checkIns: true } },
} satisfies Prisma.TicketOrderInclude;

export type OrderRow = Prisma.TicketOrderGetPayload<{ include: typeof orderInclude }>;

export const ticketOrderRepository = {
  findById: (id: string, db: Db = prisma) => db.ticketOrder.findUnique({ where: { id }, include: orderInclude }),

  // Locks the order's row for the rest of the transaction: every write to an
  // order's state (confirm, fail, expire, retry, take back) takes it first.
  lock: async (tx: Prisma.TransactionClient, orderId: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "TicketOrder" WHERE id = ${orderId} FOR UPDATE`;
  },

  // The order this checkout already made: by its own key, else the same
  // buyer, event and items, still pending and held. One short statement when
  // there is none, as there nearly always isn't (EG-80, Round 3).
  findSameCheckout: async (
    { eventId, idempotencyKey, fingerprint }: { eventId: string; idempotencyKey: string; fingerprint: string },
    now: Date,
    db: Db = prisma
  ): Promise<{ order: OrderRow; viaKey: boolean } | null> => {
    const found = await db.$queryRaw<{ id: string; viaKey: boolean }[]>`
      (SELECT "id", true AS "viaKey" FROM "TicketOrder" WHERE "eventId" = ${eventId} AND "idempotencyKey" = ${idempotencyKey})
      UNION ALL
      (SELECT "id", false FROM "TicketOrder"
        WHERE "requestFingerprint" = ${fingerprint} AND "status" = 'PENDING' AND "holdExpiresAt" > ${now} AND "holdReleasedAt" IS NULL
        ORDER BY "createdAt" DESC LIMIT 1)`;
    const same = found.find((o) => o.viaKey) ?? found[0];
    return same ? { order: (await ticketOrderRepository.findById(same.id, db))!, viaKey: same.viaKey } : null;
  },

  findPaymentByReference: (reference: string, db: Db = prisma) =>
    db.ticketOrderPayment.findUnique({ where: { reference } }),

  // An order's second payment, by Paystack's keys: a refund or dispute of it
  // is never the order's.
  findDuplicateByPaymentKeys: (keys: { reference: string | null; transactionId: string | null }, db: Db = prisma) =>
    keys.reference || keys.transactionId
      ? db.ticketOrderPayment.findFirst({
          where: { status: 'DUPLICATE', ...(keys.reference ? { reference: keys.reference } : { paystackTransactionId: keys.transactionId }) },
          include: { order: true },
        })
      : Promise.resolve(null),

  // A payment by Paystack's keys (a refund or dispute names the original).
  findOrderByPaymentKeys: async (keys: { reference: string | null; transactionId: string | null }, db: Db = prisma) => {
    if (keys.reference) {
      const payment = await db.ticketOrderPayment.findUnique({ where: { reference: keys.reference } });
      if (payment) return db.ticketOrder.findUnique({ where: { id: payment.orderId }, include: orderInclude });
    }
    if (keys.transactionId) {
      return db.ticketOrder.findFirst({ where: { paystackTransactionId: keys.transactionId }, include: orderInclude });
    }
    return null;
  },

  markPdfReady: (orderId: string) => prisma.ticketOrder.update({ where: { id: orderId }, data: { ticketsPdfReadyAt: new Date() } }),

  markConfirmationEmailSent: (orderId: string) => prisma.ticketOrder.update({ where: { id: orderId }, data: { confirmationEmailSentAt: new Date() } }),

  // Takes up to `limit` orders due to be checked with Paystack
  // (ticket-payment-sweep.service.ts) and leases them until `leaseUntil`:
  // SKIP LOCKED, in a MATERIALIZED CTE as the email queue's claimDue. Also
  // an expired hold with no check planned (an order written by the release
  // before EG-80, during a deploy). `eventIds`: tests only.
  claimPaymentChecks: (now: Date, leaseUntil: Date, limit: number, eventIds?: string[]) =>
    prisma.$queryRaw<{ id: string }[]>`
      WITH due AS MATERIALIZED (
        SELECT o."id" FROM "TicketOrder" o
        WHERE (o."paymentCheckDueAt" <= ${now}
            OR (o."paymentCheckDueAt" IS NULL AND o."holdReleasedAt" IS NULL AND o."holdExpiresAt" <= ${now} AND o."status" IN ('PENDING', 'FAILED')))
          ${eventIds ? Prisma.sql`AND o."eventId" IN (${Prisma.join(eventIds)})` : Prisma.empty}
        ORDER BY o."paymentCheckDueAt" ASC NULLS FIRST
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "TicketOrder" AS t SET "paymentCheckDueAt" = ${leaseUntil}, "paymentCheckCount" = t."paymentCheckCount" + 1
      FROM due WHERE t."id" = due."id"
      RETURNING t."id"`,

  // The next check, unless the order was settled or tried again meanwhile
  // (either changes the lease).
  planPaymentCheck: (orderId: string, leaseUntil: Date, dueAt: Date | null) =>
    prisma.ticketOrder.updateMany({ where: { id: orderId, paymentCheckDueAt: leaseUntil }, data: { paymentCheckDueAt: dueAt } }),

  // Brings an unpaid order's next check forward.
  checkPaymentSoon: (orderId: string, now: Date) =>
    prisma.ticketOrder.updateMany({ where: { id: orderId, status: { in: ['PENDING', 'FAILED', 'EXPIRED'] }, paymentCheckDueAt: { gt: now } }, data: { paymentCheckDueAt: now } }),

  // Payments the organisers owe back: paid after sell-out, or paid twice.
  countRefundsDue: async (): Promise<number> => {
    const [soldOut, twice] = await Promise.all([
      prisma.ticketOrder.count({ where: { status: 'UNDER_REVIEW', reviewReason: 'SOLD_OUT' } }),
      prisma.ticketOrderPayment.count({ where: DUPLICATE_REFUND_DUE }),
    ]);
    return soldOut + twice;
  },

  // How many unpaid orders are waiting for a check, and how late the oldest is.
  paymentCheckBacklog: async (now: Date) => {
    const overdue = await prisma.ticketOrder.aggregate({ where: { paymentCheckDueAt: { lte: now } }, _count: { _all: true }, _min: { paymentCheckDueAt: true } });
    return { overdue: overdue._count._all, oldestDueAt: overdue._min.paymentCheckDueAt };
  },
};
