import { type Prisma, type PaymentAttemptStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { standingPending } from '../../shared/payments/pending-checkout.util.js';
import { type PricedLine } from './credit-pricing.util.js';

type Db = Prisma.TransactionClient | typeof prisma;

export const creditPurchaseRepository = {
  create: (
    data: { tenantId: string; createdById: string; amountCents: number; lines: PricedLine[]; paymentRef: string },
    db: Db = prisma
  ) =>
    db.creditPurchase.create({
      data: { ...data, lines: data.lines as unknown as Prisma.InputJsonValue },
    }),

  saveAuthorizationUrl: (id: string, authorizationUrl: string, db: Db = prisma) =>
    db.creditPurchase.update({ where: { id }, data: { authorizationUrl } }),

  findByPaymentRef: (paymentRef: string, db: Db = prisma) => db.creditPurchase.findUnique({ where: { paymentRef } }),

  findById: (id: string, db: Db = prisma) => db.creditPurchase.findUnique({ where: { id } }),

  lockRow: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "CreditPurchase" WHERE id = ${id} FOR UPDATE`;
  },

  // The organisation's checkout still pending (pending-checkout.util.ts).
  findRecentPending: (tenantId: string, db: Db = prisma) =>
    db.creditPurchase.findFirst({
      where: { tenantId, ...standingPending() },
      orderBy: { purchasedAt: 'desc' },
    }),

  // PAID purchases of the organisation started after `after` (the
  // double-payment check: an abandoned checkout paid after its replacement).
  findPaidAfter: (tenantId: string, after: Date, db: Db = prisma) =>
    db.creditPurchase.findMany({ where: { tenantId, status: 'PAID', purchasedAt: { gt: after } }, orderBy: { purchasedAt: 'asc' } }),

  markFailed: (paymentRef: string, db: Db = prisma) =>
    db.creditPurchase.updateMany({ where: { paymentRef, status: 'PENDING' }, data: { status: 'FAILED' } }),

  markUnderReview: (id: string, paystackTransactionId: string | null, db: Db) =>
    db.creditPurchase.update({ where: { id }, data: { status: 'UNDER_REVIEW', paystackTransactionId } }),

  markPaid: (id: string, paystackTransactionId: string | null, now: Date, db: Db) =>
    db.creditPurchase.update({ where: { id }, data: { status: 'PAID', paystackTransactionId, confirmedAt: now } }),

  markTakenBack: (id: string, status: Extract<PaymentAttemptStatus, 'REFUNDED' | 'REVERSED'>, db: Db) =>
    db.creditPurchase.update({ where: { id }, data: { status } }),

  // The lots a paid purchase grants: one per line, its credits and (rounds,
  // packs) the guests each covers.
  // Round 7b: under its fulfilment request; SMS held while it is PROCESSING.
  createLots: (
    tx: Prisma.TransactionClient,
    purchase: { id: string; tenantId: string },
    lines: PricedLine[],
    now: Date,
    fulfilment: { requestId: string; holdSms: boolean }
  ) =>
    tx.messageCreditLot.createMany({
      data: lines.map((line) => ({
        tenantId: purchase.tenantId,
        purchaseId: purchase.id,
        creditType: line.creditType,
        quantity: line.credits,
        guestCap: line.guests,
        createdAt: now,
        fulfilmentRequestId: fulfilment.requestId,
        held: fulfilment.holdSms && line.creditType === 'SMS',
      })),
    }),

  findLiveLotsOfPurchase: (tx: Prisma.TransactionClient, purchaseId: string) =>
    tx.messageCreditLot.findMany({ where: { purchaseId, removedAt: null }, orderBy: { createdAt: 'asc' } }),

  removeLot: (tx: Prisma.TransactionClient, id: string, data: { removedAt: Date; removedQuantity: number; usedAtRemoval: number }) =>
    tx.messageCreditLot.update({ where: { id }, data }),

  // The purchase a refund or chargeback names: our reference, else
  // Paystack's transaction id.
  findByPaymentKeys: (keys: { reference: string | null; transactionId: string | null }, db: Db = prisma) => {
    const or: Prisma.CreditPurchaseWhereInput[] = [];
    if (keys.reference) or.push({ paymentRef: keys.reference });
    if (keys.transactionId) or.push({ paystackTransactionId: keys.transactionId });
    return or.length ? db.creditPurchase.findFirst({ where: { OR: or } }) : Promise.resolve(null);
  },

  // The hourly stale sweep: pending checkouts older than `before`.
  findStalePending: (before: Date, tenantIds?: string[], db: Db = prisma) =>
    db.creditPurchase.findMany({
      where: { status: 'PENDING', purchasedAt: { lt: before }, ...(tenantIds && { tenantId: { in: tenantIds } }) },
    }),
};
