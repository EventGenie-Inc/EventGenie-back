import { Prisma, type MessageCreditPool } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { type CreditChannel, CREDIT_REASONS } from './message-credit.types.js';

type Db = Prisma.TransactionClient | typeof prisma;

// One credit use to record (MessageCreditUse).
export interface NewCreditUse {
  tenantId: string;
  channel: CreditChannel;
  pool: MessageCreditPool;
  reason: string;
  quantity: number;
  eventId: string | null;
  guestId: string | null;
  inviteId: string | null;
  emailSendItemId: string | null;
  periodStart: Date;
}

export const messageCreditRepository = {
  // The organisation's credit lock: every reservation takes it, inside its
  // own transaction, so two sends of the same organisation (on any events,
  // from any server) count and spend one after the other and can never both
  // take the last credits. An advisory lock of its own, not a row lock:
  // it never waits on, or holds up, the team lock (Tenant row) or an
  // event's email lock (Event row). Always taken AFTER an event's email lock
  // where both are held, and nothing takes them the other way round.
  lockTenantCredits: async (tx: Prisma.TransactionClient, tenantId: string): Promise<void> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`message-credits:${tenantId}`}, 0))`;
  },

  // Plan credits used in a period (net of refunds).
  sumPlanUsed: async (db: Db, tenantId: string, channel: CreditChannel, periodStart: Date): Promise<number> => {
    const result = await db.messageCreditUse.aggregate({
      where: { tenantId, channel, pool: 'PLAN', periodStart },
      _sum: { quantity: true },
    });
    return result._sum.quantity ?? 0;
  },

  // Bought credits used, ever (net of refunds): bought credits never reset.
  sumBoughtUsed: async (db: Db, tenantId: string, channel: CreditChannel): Promise<number> => {
    const result = await db.messageCreditUse.aggregate({
      where: { tenantId, channel, pool: 'BOUGHT' },
      _sum: { quantity: true },
    });
    return result._sum.quantity ?? 0;
  },

  // The new rows' ids, in the order given.
  createUses: async (tx: Prisma.TransactionClient, rows: NewCreditUse[]): Promise<string[]> => {
    if (!rows.length) return [];
    const written = await tx.messageCreditUse.createManyAndReturn({ data: rows, select: { id: true } });
    return written.map((row) => row.id);
  },

  // The uses a queued message paid for that haven't been given back.
  findRefundableForItem: (db: Db, emailSendItemId: string) =>
    db.messageCreditUse.findMany({
      where: { emailSendItemId, quantity: { gt: 0 }, reason: { not: CREDIT_REASONS.REFUND }, refund: { is: null } },
    }),

  findRefundableById: (db: Db, id: string) =>
    db.messageCreditUse.findFirst({ where: { id, quantity: { gt: 0 }, reason: { not: CREDIT_REASONS.REFUND }, refund: { is: null } } }),

  // A REFUND row for each use: the same tenant, channel, pool, period, event
  // and guest, the quantity negative. refundOfId is unique, so a use is
  // given back once whatever races (the second insert is skipped).
  createRefunds: async (
    tx: Prisma.TransactionClient,
    uses: { id: string; tenantId: string; channel: CreditChannel; pool: MessageCreditPool; quantity: number; eventId: string | null; guestId: string | null; inviteId: string | null; emailSendItemId: string | null; periodStart: Date }[]
  ): Promise<number> => {
    if (!uses.length) return 0;
    const { count } = await tx.messageCreditUse.createMany({
      data: uses.map((use) => ({
        tenantId: use.tenantId,
        channel: use.channel,
        pool: use.pool,
        reason: CREDIT_REASONS.REFUND,
        quantity: -use.quantity,
        eventId: use.eventId,
        guestId: use.guestId,
        inviteId: use.inviteId,
        emailSendItemId: use.emailSendItemId,
        refundOfId: use.id,
        periodStart: use.periodStart,
      })),
      skipDuplicates: true,
    });
    return count;
  },

  // ── The SMS top-up: Event Pass SMS bundles (EventSmsBundlePurchase) ──

  // Every event of the organisation with SMS bundles still counted as paid,
  // with what was bought and what the event's own texts have used of it
  // (parts sent, plus texts still queued against the bundle: the same sum
  // sms-tier-enforcement.util.ts subtracts). Summed at read time, never a
  // counter, as the bundle always was.
  findBundleBalances: async (db: Db, tenantId: string) => {
    const paid = await db.eventSmsBundlePurchase.groupBy({
      by: ['eventId'],
      where: { tenantId, status: 'PAID' },
      _sum: { smsCount: true },
    });
    if (!paid.length) return [];
    const eventIds = paid.map((p) => p.eventId);
    const [sent, queued, events] = await Promise.all([
      db.smsSendLog.groupBy({ by: ['eventId'], where: { eventId: { in: eventIds }, source: 'BUNDLE' }, _sum: { parts: true } }),
      db.emailSendItem.groupBy({
        by: ['eventId'],
        where: { eventId: { in: eventIds }, channel: 'SMS', smsSource: 'BUNDLE', status: { in: ['QUEUED', 'SENDING'] } },
        _count: { _all: true },
      }),
      db.event.findMany({
        where: { id: { in: eventIds } },
        select: { id: true, name: true, tenantId: true, eventPass: { select: { passTier: true } }, eventDays: { where: { isArchived: false } } },
      }),
    ]);
    return events.map((event) => ({
      event,
      purchased: paid.find((p) => p.eventId === event.id)?._sum.smsCount ?? 0,
      used: (sent.find((s) => s.eventId === event.id)?._sum.parts ?? 0) + (queued.find((q) => q.eventId === event.id)?._count._all ?? 0),
    }));
  },

  // ── Shortfalls (MessageCreditShortfall) ──

  createShortfall: (
    db: Db,
    row: { tenantId: string; channel: CreditChannel; reason: string; needed: number; available: number; eventId: string | null; guestId: string | null; inviteId: string | null; periodStart: Date }
  ) => db.messageCreditShortfall.create({ data: row, select: { id: true } }),

  countShortfalls: (db: Db, tenantId: string, reason: string, periodStart: Date) =>
    db.messageCreditShortfall.count({ where: { tenantId, reason, periodStart } }),

  // The event as the plan resolution needs it (pass, live days, grant).
  findEventForCredits: (db: Db, eventId: string) =>
    db.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        tenantId: true,
        eventPass: { select: { passTier: true } },
        eventDays: { where: { isArchived: false } },
        grantedTier: true,
        grantedCustomTierId: true,
        grantedInvitationDesigns: true,
      },
    }),
};
