import { Prisma, type MessageCreditPool, type MessageCreditShortfallResolution } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth } from '../../shared/prisma/set-join.util.js';
import { guestsFromRsvp, idsOf } from '../event/event-people.sql.js';
import { type CreditChannel, type CreditType, CREDIT_REASONS } from './message-credit.types.js';
import { PLACES_FROM_RSVP } from '../ticket-order/buyer-guest-where.util.js';

type Db = Prisma.TransactionClient | typeof prisma;

// One credit use to record (MessageCreditUse).
export interface NewCreditUse {
  tenantId: string;
  // The delivery channel (a round or an announcement is EMAIL).
  channel: CreditChannel;
  // Which allowance it counts against (Round 6).
  creditType: CreditType;
  pool: MessageCreditPool;
  reason: string;
  quantity: number;
  eventId: string | null;
  guestId: string | null;
  inviteId: string | null;
  emailSendItemId: string | null;
  emailSendId?: string | null;
  announcementId?: string | null;
  // Round 7: the bought lot a BOUGHT row was taken from (null: a PLAN row,
  // or bought SMS from the Event Pass SMS bundles).
  lotId?: string | null;
  periodStart: Date;
}

// The rows of one allowance. Every row has creditType (the Round 6
// migration filled it from channel); one written by Round 5 code during a
// deploy may not, and counts by its channel, which is what it was then.
const ofType = (type: CreditType): Prisma.MessageCreditUseWhereInput =>
  type === 'EMAIL' || type === 'SMS'
    ? { OR: [{ creditType: type }, { creditType: null, channel: type }] }
    : { creditType: type };

// What a refund copies from the use it gives back.
type RefundableUse = {
  id: string;
  tenantId: string;
  channel: CreditChannel;
  creditType: CreditType | null;
  pool: MessageCreditPool;
  quantity: number;
  eventId: string | null;
  guestId: string | null;
  inviteId: string | null;
  emailSendItemId: string | null;
  emailSendId: string | null;
  announcementId: string | null;
  lotId: string | null;
  periodStart: Date;
};

// Round 7: a bought lot with what it has left.
export interface LiveLot {
  id: string;
  quantity: number;
  guestCap: number | null;
  createdAt: Date;
  remaining: number;
}

// Net credits used per lot (refunds included).
const sumUsedByLot = async (db: Db, lotIds: string[]): Promise<Map<string, number>> => {
  if (!lotIds.length) return new Map();
  const rows = await db.messageCreditUse.groupBy({ by: ['lotId'], where: { lotId: { in: lotIds } }, _sum: { quantity: true } });
  return new Map(rows.map((r) => [r.lotId as string, r._sum.quantity ?? 0]));
};

const REFUNDABLE = { quantity: { gt: 0 }, reason: { not: CREDIT_REASONS.REFUND }, refund: { is: null } } as const;

// Round 7c: a guest an organiser's message can be for. Live, not a plus-one
// (covered by their host, never contacted) and not a registration awaiting
// approval (nothing reaches them until approved).
const MESSAGEABLE_GUEST = Prisma.sql`g."isArchived" = false AND g."hostGuestId" IS NULL AND g."pendingApproval" = false`;

const messageableGuests = (events: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`SELECT g."eventId", g."id" FROM "Guest" g WHERE g."eventId" = ANY(${events}) AND ${MESSAGEABLE_GUEST}`;

// ...and invited but not replied: their live invitation reached them and is
// still PENDING, and their places don't come from a ticket (a ticket holder
// counts as having accepted, PLACES_FROM_RSVP). Whom a reminder is for.
const pendingGuests = (events: Prisma.Sql): Prisma.Sql =>
  inBoth(
    guestsFromRsvp(events, MESSAGEABLE_GUEST),
    Prisma.sql`SELECT DISTINCT i."guestId" AS "k" FROM "Invite" i WHERE i."eventId" = ANY(${events}) AND i."isArchived" = false AND i."status" = 'PENDING' AND i."deliveredAt" IS NOT NULL`,
    Prisma.sql`l."eventId"`
  );

// The most of these guests on any one event (0 for none).
const largestPerEvent = async (guests: Prisma.Sql): Promise<number> => {
  const [top] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS "n" FROM (${guests}) x GROUP BY "eventId" ORDER BY 1 DESC LIMIT 1`;
  return top?.n ?? 0;
};

export const messageCreditRepository = {
  // Round 7c, for the buying calculator (GET /api/credits): across the
  // given events (the organisation's active ones), the most guests who are
  // invited and haven't replied on any one, and the most guests on any one.
  largestGuestCounts: async (eventIds: string[]): Promise<{ largestPendingGuests: number; largestEventGuests: number }> => {
    if (eventIds.length === 0) return { largestPendingGuests: 0, largestEventGuests: 0 };
    const events = idsOf(eventIds);
    const [largestPendingGuests, largestEventGuests] = await Promise.all([
      largestPerEvent(pendingGuests(events)),
      largestPerEvent(messageableGuests(events)),
    ]);
    return { largestPendingGuests, largestEventGuests };
  },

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

  // Plan credits of one type used in a period (net of refunds).
  sumPlanUsed: async (db: Db, tenantId: string, type: CreditType, periodStart: Date): Promise<number> => {
    const result = await db.messageCreditUse.aggregate({
      where: { tenantId, pool: 'PLAN', periodStart, ...ofType(type) },
      _sum: { quantity: true },
    });
    return result._sum.quantity ?? 0;
  },

  // Bought credits of one type used, ever (net of refunds), that came from no
  // lot: bought SMS taken from the Event Pass SMS bundles (Round 5). Bought
  // credits never reset. Round 7: every other bought row names its lot.
  sumUnlottedBoughtUsed: async (db: Db, tenantId: string, type: CreditType): Promise<number> => {
    const result = await db.messageCreditUse.aggregate({
      where: { tenantId, pool: 'BOUGHT', lotId: null, ...ofType(type) },
      _sum: { quantity: true },
    });
    return result._sum.quantity ?? 0;
  },

  // Round 7: the organisation's bought lots of one type still counting (not
  // removed by a refund or a lost chargeback), oldest first, each with what
  // it has left: its quantity minus every ledger row naming it (refunds
  // included), never below 0.
  findLiveLots: async (db: Db, tenantId: string, type: CreditType): Promise<LiveLot[]> => {
    const lots = await db.messageCreditLot.findMany({
      // Round 7b: a held lot (bought SMS waiting to be replenished) isn't
      // usable.
      where: { tenantId, creditType: type, removedAt: null, held: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, quantity: true, guestCap: true, createdAt: true },
    });
    if (!lots.length) return [];
    const used = await sumUsedByLot(db, lots.map((l) => l.id));
    return lots.map((lot) => ({ ...lot, remaining: Math.max(0, lot.quantity - (used.get(lot.id) ?? 0)) }));
  },

  sumUsedByLot: (db: Db, lotIds: string[]) => sumUsedByLot(db, lotIds),

  // Round 7b: bought credits of a type held (processing), not removed.
  sumHeldLots: async (db: Db, tenantId: string, type: CreditType): Promise<number> =>
    (await db.messageCreditLot.aggregate({ where: { tenantId, creditType: type, removedAt: null, held: true }, _sum: { quantity: true } }))._sum.quantity ?? 0,

  // The new rows' ids, in the order given.
  createUses: async (tx: Prisma.TransactionClient, rows: NewCreditUse[]): Promise<string[]> => {
    if (!rows.length) return [];
    const written = await tx.messageCreditUse.createManyAndReturn({ data: rows, select: { id: true } });
    return written.map((row) => row.id);
  },

  // The uses a queued message paid for that haven't been given back.
  findRefundableForItem: (db: Db, emailSendItemId: string) =>
    db.messageCreditUse.findMany({ where: { emailSendItemId, ...REFUNDABLE } }),

  findRefundableById: (db: Db, id: string) =>
    db.messageCreditUse.findFirst({ where: { id, ...REFUNDABLE } }),

  // Round 6: a reminder send's round, not yet given back.
  findRefundableRound: (db: Db, emailSendId: string) =>
    db.messageCreditUse.findMany({ where: { emailSendId, creditType: 'REMINDER_ROUND', ...REFUNDABLE } }),

  // Round 6: an announcement's use, not yet given back.
  findRefundableForAnnouncement: (db: Db, announcementId: string) =>
    db.messageCreditUse.findMany({ where: { announcementId, creditType: 'ANNOUNCEMENT', ...REFUNDABLE } }),

  // Round 6: the send's row lock, so the checks of whether any of its emails
  // went (one per email that ends without going) run one after the other,
  // and the last one sees every other outcome committed.
  lockEmailSend: async (tx: Prisma.TransactionClient, emailSendId: string): Promise<void> => {
    await tx.$queryRaw`SELECT "id" FROM "EmailSend" WHERE "id" = ${emailSendId} FOR UPDATE`;
  },

  // Round 6: a send's emails still waiting or going out, and those sent.
  countSendEmails: async (db: Db, emailSendId: string): Promise<{ pending: number; sent: number }> => {
    const rows = await db.emailSendItem.groupBy({
      by: ['status'],
      where: { sendId: emailSendId, channel: 'EMAIL', status: { in: ['QUEUED', 'SENDING', 'SENT'] } },
      _count: { _all: true },
    });
    const n = (status: string) => rows.find((r) => r.status === status)?._count._all ?? 0;
    return { pending: n('QUEUED') + n('SENDING'), sent: n('SENT') };
  },

  // A REFUND row for each use: the same tenant, channel, type, pool, period,
  // event, guest and send, the quantity negative. refundOfId is unique, so a
  // use is given back once whatever races (the second insert is skipped).
  createRefunds: async (tx: Prisma.TransactionClient, uses: RefundableUse[]): Promise<number> => {
    if (!uses.length) return 0;
    const { count } = await tx.messageCreditUse.createMany({
      data: uses.map((use) => ({
        tenantId: use.tenantId,
        channel: use.channel,
        creditType: use.creditType ?? use.channel,
        pool: use.pool,
        reason: CREDIT_REASONS.REFUND,
        quantity: -use.quantity,
        eventId: use.eventId,
        guestId: use.guestId,
        inviteId: use.inviteId,
        emailSendItemId: use.emailSendItemId,
        emailSendId: use.emailSendId,
        announcementId: use.announcementId,
        lotId: use.lotId,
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

  // Round 5b: open rows (resolvedAt null) are the emails still owed.
  countOpenShortfalls: (db: Db, tenantId: string, reason: string) =>
    db.messageCreditShortfall.count({ where: { tenantId, reason, resolvedAt: null } }),

  // Open rows, oldest first: an organisation's, or one event's (optionally
  // only some guests').
  findOpenShortfalls: (db: Db, where: { tenantId?: string; eventId?: string; guestIds?: string[]; reason: string }) =>
    db.messageCreditShortfall.findMany({
      where: {
        reason: where.reason,
        resolvedAt: null,
        ...(where.tenantId ? { tenantId: where.tenantId } : {}),
        ...(where.eventId ? { eventId: where.eventId } : {}),
        ...(where.guestIds ? { guestId: { in: where.guestIds } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, tenantId: true, eventId: true, guestId: true, inviteId: true, createdAt: true },
    }),

  // The guests behind open rows, as far as deciding whether they still need
  // the email: removed (archived, gone, or moved off the event), declined
  // (their registration, or their RSVP), and where to send it.
  findShortfallGuests: (db: Db, guestIds: string[]) =>
    db.guest.findMany({
      where: { id: { in: guestIds } },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        surname: true,
        email: true,
        isArchived: true,
        selfRegisteredAt: true,
        registrationDeclinedAt: true,
        invites: { where: { isArchived: false }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true } },
      },
    }),

  // Marks open rows dealt with. Only rows still open change, so a row is
  // resolved once. Returns the rows it changed.
  resolveShortfalls: (db: Db, ids: string[], resolution: MessageCreditShortfallResolution, now: Date, resolvedBy: string | null) =>
    ids.length
      ? db.messageCreditShortfall.updateManyAndReturn({
          where: { id: { in: ids }, resolvedAt: null },
          data: { resolvedAt: now, resolution, resolvedBy },
          select: { id: true, guestId: true },
        })
      : Promise.resolve([] as { id: string; guestId: string | null }[]),

  // Which guest each use is for (a batch reserved in one go).
  findUseGuests: (db: Db, ids: string[]) =>
    db.messageCreditUse.findMany({ where: { id: { in: ids } }, select: { id: true, guestId: true } }),

  // Opens rows again (an email that was going to be sent but wasn't).
  reopenShortfalls: (db: Db, ids: string[]) =>
    db.messageCreditShortfall.updateMany({ where: { id: { in: ids } }, data: { resolvedAt: null, resolution: null, resolvedBy: null } }),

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
