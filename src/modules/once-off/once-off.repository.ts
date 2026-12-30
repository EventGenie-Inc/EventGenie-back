import { type OnceOffPurchaseKind, type PaymentAttemptStatus, type Prisma, type SubscriptionTier } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { standingPending } from '../../shared/payments/pending-checkout.util.js';

type Db = Prisma.TransactionClient | typeof prisma;

// The Tenant columns the once-off rules read (with the billing and custom
// tier state resolvePlanIdentity needs).
export const ONCE_OFF_TENANT_FIELDS = {
  id: true,
  name: true,
  email: true,
  isInternal: true,
  subscriptionTier: true,
  subscriptionCurrentPeriodEnd: true,
  subscriptionCancelAtPeriodEnd: true,
  subscriptionGraceStartedAt: true,
  subscriptionNeedsSync: true,
  customTierId: true,
  customTierEndsAt: true,
  customTierGraceEndsAt: true,
  onceOffTier: true,
  onceOffStartsAt: true,
  onceOffEndsAt: true,
} satisfies Prisma.TenantSelect;

export const onceOffRepository = {
  create: (data: { tenantId: string; createdById: string; tier: SubscriptionTier; amountCents: number; paymentRef: string }, db: Db = prisma) =>
    db.onceOffPurchase.create({ data }),

  saveAuthorizationUrl: (id: string, authorizationUrl: string, db: Db = prisma) =>
    db.onceOffPurchase.update({ where: { id }, data: { authorizationUrl } }),

  findByPaymentRef: (paymentRef: string, db: Db = prisma) => db.onceOffPurchase.findUnique({ where: { paymentRef } }),

  findById: (id: string, db: Db = prisma) => db.onceOffPurchase.findUnique({ where: { id } }),

  lockRow: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "OnceOffPurchase" WHERE id = ${id} FOR UPDATE`;
  },

  // The organisation's row, locked: every change to its once-off columns
  // (confirm, take back, the end) happens under it, so two never interleave.
  lockTenant: async (tx: Prisma.TransactionClient, tenantId: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
  },

  findTenant: (tenantId: string, db: Db = prisma) => db.tenant.findUnique({ where: { id: tenantId }, select: ONCE_OFF_TENANT_FIELDS }),

  setTenantOnceOff: (tenantId: string, data: { onceOffTier: SubscriptionTier | null; onceOffStartsAt: Date | null; onceOffEndsAt: Date | null }, db: Db) =>
    db.tenant.update({ where: { id: tenantId }, data }),

  // The organisation's checkout still pending (pending-checkout.util.ts).
  findRecentPending: (tenantId: string, db: Db = prisma) =>
    db.onceOffPurchase.findFirst({
      where: { tenantId, ...standingPending() },
      orderBy: { purchasedAt: 'desc' },
    }),

  // PAID once-offs of the same tier started after `after` (the
  // double-payment check: an abandoned checkout paid after its replacement).
  findPaidAfter: (tenantId: string, tier: SubscriptionTier, after: Date, db: Db = prisma) =>
    db.onceOffPurchase.findFirst({ where: { tenantId, tier, status: 'PAID', purchasedAt: { gt: after } }, orderBy: { purchasedAt: 'asc' } }),

  // The paid purchases behind the organisation's current once-off (not
  // superseded, ending after `now`), latest end first.
  findCurrentPaid: (tenantId: string, now: Date, db: Db = prisma) =>
    db.onceOffPurchase.findMany({
      where: { tenantId, status: 'PAID', supersededAt: null, endsAt: { gt: now } },
      orderBy: { endsAt: 'desc' },
    }),

  // A higher tier replaced it: the days still to come of every current paid
  // purchase stop at `now`.
  supersedeCurrent: (tenantId: string, now: Date, exceptId: string, db: Db) =>
    db.onceOffPurchase.updateMany({
      where: { tenantId, status: 'PAID', supersededAt: null, endsAt: { gt: now }, id: { not: exceptId } },
      data: { supersededAt: now },
    }),

  markFailed: (paymentRef: string, db: Db = prisma) =>
    db.onceOffPurchase.updateMany({ where: { paymentRef, status: 'PENDING' }, data: { status: 'FAILED' } }),

  markUnderReview: (id: string, paystackTransactionId: string | null, db: Db) =>
    db.onceOffPurchase.update({ where: { id }, data: { status: 'UNDER_REVIEW', paystackTransactionId } }),

  markPaid: (
    id: string,
    data: { paystackTransactionId: string | null; confirmedAt: Date; kind: OnceOffPurchaseKind; startsAt: Date; endsAt: Date },
    db: Db
  ) => db.onceOffPurchase.update({ where: { id }, data: { status: 'PAID', ...data } }),

  markTakenBack: (id: string, status: Extract<PaymentAttemptStatus, 'REFUNDED' | 'REVERSED'>, db: Db) =>
    db.onceOffPurchase.update({ where: { id }, data: { status } }),

  // The purchase a refund or chargeback names: our reference, else
  // Paystack's transaction id.
  findByPaymentKeys: (keys: { reference: string | null; transactionId: string | null }, db: Db = prisma) => {
    const or: Prisma.OnceOffPurchaseWhereInput[] = [];
    if (keys.reference) or.push({ paymentRef: keys.reference });
    if (keys.transactionId) or.push({ paystackTransactionId: keys.transactionId });
    return or.length ? db.onceOffPurchase.findFirst({ where: { OR: or } }) : Promise.resolve(null);
  },

  // The organisation's purchases, newest first (GET /api/once-offs).
  listForTenant: (tenantId: string, take = 20, db: Db = prisma) =>
    db.onceOffPurchase.findMany({
      where: { tenantId, status: { in: ['PAID', 'REFUNDED', 'REVERSED', 'UNDER_REVIEW'] } },
      orderBy: { purchasedAt: 'desc' },
      take,
    }),

  // The hourly stale sweep: pending checkouts older than `before`.
  findStalePending: (before: Date, tenantIds?: string[], db: Db = prisma) =>
    db.onceOffPurchase.findMany({
      where: { status: 'PENDING', purchasedAt: { lt: before }, ...(tenantIds && { tenantId: { in: tenantIds } }) },
    }),

  // The hourly end: organisations whose once-off has ended but whose columns
  // still name it.
  findEnded: (now: Date, tenantIds?: string[], db: Db = prisma) =>
    db.tenant.findMany({
      where: { onceOffTier: { not: null }, onceOffEndsAt: { lte: now }, ...(tenantIds && { id: { in: tenantIds } }) },
      select: { id: true, onceOffEndsAt: true },
    }),

  // Cleared only if the end is still the one seen (a purchase confirmed in
  // between moved it): never clears a once-off just extended.
  clearIfEnded: (tenantId: string, endsAt: Date, db: Db = prisma) =>
    db.tenant.updateMany({
      where: { id: tenantId, onceOffEndsAt: endsAt },
      data: { onceOffTier: null, onceOffStartsAt: null, onceOffEndsAt: null },
    }),
};
