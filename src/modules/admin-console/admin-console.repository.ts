import { Prisma, type InviteStatus, type PlatformRole } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth, withAny } from '../../shared/prisma/set-join.util.js';
import { idsOf } from '../event/event-people.sql.js';
import { type ConsoleEventStatus } from './admin-console.types.js';
import { GUEST_TICKET_ORDERS_INCLUDE } from '../guest/guest-export.util.js';
import { eventStateWhere } from '../event/event-state-where.util.js';

// ─────────────────────────────────────────
//  THE SUPER ADMIN CONSOLE's reads (STEERING "Super admin console"). Read
//  only: nothing here writes. The internal e-velope organisation (its
//  templates) is left out of every one.
// ─────────────────────────────────────────

// Any event but a template (the internal organisation's).
const NOT_TEMPLATE: Prisma.EventWhereInput = { tenant: { isInternal: false } };

// The console's status as a query: the shared rule (event-state-where.util.ts,
// also the organisation's own event list's since Ticket 16). ARCHIVED is any
// deleted event; the others are live (not archived) events by their
// effective status.
export const consoleStatusWhere = (status: ConsoleEventStatus, now: Date): Prisma.EventWhereInput => eventStateWhere(status, now);

// Every word must match one of the fields (any order, any case).
const searchWhere = <W>(terms: string[], fields: string[]): W[] =>
  terms.map((term) => ({ OR: fields.map((f) => ({ [f]: { contains: term, mode: 'insensitive' } })) }) as W);

export interface EventFilters {
  terms: string[];
  tenantId: string | null;
  status: ConsoleEventStatus | null;
  // A live day's date within [from, to] (UTC dates, either may be open).
  from: Date | null;
  to: Date | null;
}

const eventsWhere = (f: EventFilters, now: Date): Prisma.EventWhereInput => ({
  AND: [
    NOT_TEMPLATE,
    ...(f.tenantId ? [{ tenantId: f.tenantId }] : []),
    ...(f.status ? [consoleStatusWhere(f.status, now)] : []),
    ...f.terms.map((term) => ({ name: { contains: term, mode: 'insensitive' as const } })),
    ...(f.from || f.to
      ? [{ eventDays: { some: { isArchived: false, date: { ...(f.from && { gte: f.from }), ...(f.to && { lte: f.to }) } } } }]
      : []),
  ],
});

// What the list and the detail read of an event: enough for its status, its
// plan's name (the tenant's plan state, its Event Pass, its grant) and its
// tenant's name.
const EVENT_SELECT = {
  id: true,
  name: true,
  status: true,
  isArchived: true,
  archivedAt: true,
  visibility: true,
  createdAt: true,
  tenantId: true,
  grantedTier: true,
  grantedCustomTierId: true,
  grantedInvitationDesigns: true,
  eventPass: { select: { passTier: true } },
  eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' }, select: { date: true, endTime: true } },
  tenant: {
    select: {
      id: true,
      name: true,
      subscriptionTier: true,
      subscriptionCancelAtPeriodEnd: true,
      subscriptionCurrentPeriodEnd: true,
      subscriptionGraceStartedAt: true,
      subscriptionNeedsSync: true,
      customTierId: true,
      customTierEndsAt: true,
      customTierGraceEndsAt: true,
      // Ticket 14, Round 8: an active once-off raises the plan's name.
      onceOffTier: true,
      onceOffStartsAt: true,
      onceOffEndsAt: true,
      customTier: { select: { name: true } },
    },
  },
} as const satisfies Prisma.EventSelect;

export type ConsoleEventRow = Prisma.EventGetPayload<{ select: typeof EVENT_SELECT }>;

export interface UserFilters {
  terms: string[];
  tenantId: string | null;
  role: PlatformRole | null;
}

const usersWhere = (f: UserFilters): Prisma.UserWhereInput => ({
  AND: [
    // A super admin has no organisation; nobody should be in the internal
    // one, but anyone who is is left out with it.
    { OR: [{ tenantId: null }, { tenant: { isInternal: false } }] },
    ...(f.tenantId ? [{ tenantId: f.tenantId }] : []),
    ...(f.role ? [{ role: f.role }] : []),
    ...searchWhere<Prisma.UserWhereInput>(f.terms, ['username', 'email']),
  ],
});

export const adminConsoleRepository = {
  // The dashboard's numbers.
  countTenants: () => prisma.tenant.count({ where: { isArchived: false, isInternal: false } }),
  countEvents: (status: ConsoleEventStatus | null, now: Date) =>
    prisma.event.count({ where: status ? { AND: [NOT_TEMPLATE, consoleStatusWhere(status, now)] } : NOT_TEMPLATE }),
  // Live guests (plus-ones included: each is a Guest row; archived guests
  // left out; registrations awaiting approval in), as the console's guest
  // list counts them (findGuests). With a status: guests of the events the
  // events list shows for that status (eventsWhere's consoleStatusWhere,
  // Ticket 16 Round 6), so the dashboard and the list agree.
  countGuests: (status: ConsoleEventStatus | null = null, now: Date = new Date()) =>
    prisma.guest.count({
      where: { isArchived: false, event: status ? { AND: [NOT_TEMPLATE, consoleStatusWhere(status, now)] } : NOT_TEMPLATE },
    }),

  // Users, newest first.
  findUsers: async (f: UserFilters, skip: number, take: number) => {
    const where = usersWhere(f);
    const [rows, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        select: {
          id: true,
          username: true,
          email: true,
          role: true,
          isActive: true,
          isArchived: true,
          createdAt: true,
          tenant: { select: { id: true, name: true } },
        },
      }),
      prisma.user.count({ where }),
    ]);
    return { rows, total };
  },

  // When each user last signed in: a sign-in code used (verify-otp) or a
  // trusted device starting a session (the session exchange). A session
  // refresh isn't a sign-in.
  findLastSignIns: async (userIds: string[]): Promise<Map<string, Date>> => {
    const last = new Map<string, Date>();
    if (userIds.length === 0) return last;
    const [otps, devices] = await Promise.all([
      prisma.otpRecord.groupBy({ by: ['userId'], where: { userId: { in: userIds }, usedAt: { not: null } }, _max: { usedAt: true } }),
      prisma.deviceToken.groupBy({ by: ['userId'], where: { userId: { in: userIds }, lastUsedAt: { not: null } }, _max: { lastUsedAt: true } }),
    ]);
    const keep = (userId: string, at: Date | null) => {
      if (at && (!last.has(userId) || at > last.get(userId)!)) last.set(userId, at);
    };
    for (const o of otps) keep(o.userId, o._max.usedAt);
    for (const d of devices) keep(d.userId, d._max.lastUsedAt);
    return last;
  },

  // Events (never a template), newest first.
  findEvents: async (f: EventFilters, now: Date, skip: number, take: number) => {
    const where = eventsWhere(f, now);
    const [rows, total] = await Promise.all([
      prisma.event.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take, select: EVENT_SELECT }),
      prisma.event.count({ where }),
    ]);
    return { rows, total };
  },

  // One event (archived too; never a template), with its days in full.
  findEvent: (eventId: string) =>
    prisma.event.findFirst({
      where: { id: eventId, ...NOT_TEMPLATE },
      select: {
        ...EVENT_SELECT,
        description: true,
        hostName: true,
        ticketing: true,
        coverImageUrl: true,
        rsvpDeadline: true,
        capacity: true,
        updatedAt: true,
        eventGrantId: true,
        eventDays: {
          where: { isArchived: false },
          orderBy: { date: 'asc' },
          select: {
            id: true,
            label: true,
            date: true,
            startTime: true,
            endTime: true,
            locationType: true,
            location: true,
            address: true,
            onlineUrl: true,
            capacity: true,
          },
        },
      },
    }),

  // Invitation counts per event: live invitations of live guests, not
  // awaiting approval; checked in = with at least one check-in.
  countInvites: async (eventIds: string[]) => {
    const counts = new Map<string, { byStatus: Partial<Record<InviteStatus, number>>; checkedIn: number }>();
    if (eventIds.length === 0) return counts;
    for (const id of eventIds) counts.set(id, { byStatus: {}, checkedIn: 0 });
    const events = idsOf(eventIds);
    const invites = inBoth(
      Prisma.sql`SELECT i."guestId" AS "k", i."id", i."eventId", i."status" FROM "Invite" i WHERE i."eventId" = ANY(${events}) AND i."isArchived" = false`,
      Prisma.sql`SELECT g."id" AS "k" FROM "Guest" g WHERE g."eventId" = ANY(${events}) AND g."isArchived" = false AND g."pendingApproval" = false`,
      Prisma.sql`l."id" AS "k", l."eventId", l."status"`
    );
    const arrived = Prisma.sql`
      SELECT DISTINCT c."inviteId" AS "k" FROM "CheckIn" c
      WHERE c."eventDayId" = ANY(ARRAY(SELECT d."id" FROM "EventDay" d WHERE d."eventId" = ANY(${events})))`;
    const rows = await prisma.$queryRaw<{ eventId: string; status: InviteStatus; n: number; checkedIn: number }[]>`
      SELECT "eventId", "status", COUNT(*)::int AS "n", (COUNT(*) FILTER (WHERE "arrived"))::int AS "checkedIn"
      FROM (${withAny(invites, arrived, Prisma.sql`l."eventId", l."status", r."k" IS NOT NULL AS "arrived"`)}) x
      GROUP BY 1, 2`;
    for (const row of rows) {
      const count = counts.get(row.eventId)!;
      count.byStatus[row.status] = row.n;
      count.checkedIn += row.checkedIn;
    }
    return counts;
  },

  countPendingApproval: (eventId: string) =>
    prisma.guest.count({ where: { eventId, isArchived: false, hostGuestId: null, pendingApproval: true } }),

  // One event's live guests, newest first, each with their live invitation's
  // answer and check-ins.
  findGuests: async (eventId: string, terms: string[], skip: number, take: number) => {
    const where: Prisma.GuestWhereInput = {
      eventId,
      isArchived: false,
      AND: searchWhere<Prisma.GuestWhereInput>(terms, ['firstName', 'surname', 'email', 'phoneNumber']),
    };
    const [rows, total] = await Promise.all([
      prisma.guest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        select: {
          id: true,
          firstName: true,
          surname: true,
          email: true,
          phoneNumber: true,
          hostGuestId: true,
          pendingApproval: true,
          createdAt: true,
          invites: {
            where: { isArchived: false },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true, checkIns: { orderBy: { checkedInAt: 'asc' }, select: { eventDayId: true, checkedInAt: true } } },
          },
          // A buyer-guest's tickets, for their labels (Ticket 9, Round B, D12).
          source: true,
          ticketOrders: GUEST_TICKET_ORDERS_INCLUDE,
        },
      }),
      prisma.guest.count({ where }),
    ]);
    return { rows, total };
  },
};
