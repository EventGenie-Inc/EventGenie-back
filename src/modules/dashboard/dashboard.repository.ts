import { Prisma, type EventStatus, type InviteStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { eventStateWhere, unfinishedDay } from '../event/event-state-where.util.js';
import { FROM_REGISTRATION, GUEST_NOT_AWAITING_APPROVAL } from '../registration-approval/registration-approval-gate.util.js';
import { SEAT_ROLES } from '../subscription-tier-config/seat-tier-enforcement.util.js';
import { CONFIRMED_ORDER, PLACES_FROM_RSVP } from '../ticket-order/buyer-guest-where.util.js';
import { vendorSpaceStateOf, type VendorSpaceItemState } from '../vendor/vendor.repository.js';
import { type TeamRole } from './dashboard.types.js';

// The caller's events: the organisation's, held to eventIds when present.
export interface DashboardEventScope {
  tenantId: string;
  eventIds: string[] | undefined;
}

const eventsWhere = ({ tenantId, eventIds }: DashboardEventScope): Prisma.EventWhereInput => ({ tenantId, ...(eventIds && { id: { in: eventIds } }) });

// The invites on the door list's terms (check-in.repository.ts) of events
// that are live now. A registration awaiting approval isn't in yet; a ticket
// holder's place is their ticket.
const livePlaces = (scope: DashboardEventScope, now: Date, guest: Prisma.GuestWhereInput): Prisma.InviteWhereInput => ({
  isArchived: false,
  event: { AND: [eventsWhere(scope), eventStateWhere('LIVE', now)] },
  guest: { AND: [{ isArchived: false, ...GUEST_NOT_AWAITING_APPROVAL, ...PLACES_FROM_RSVP }, guest] },
});

// Counts only, each one query however many events, guests or vendors there
// are. Who may see them is dashboard.service.ts's.
export const dashboardRepository = {
  countEventsByStatus: async (scope: DashboardEventScope, now: Date): Promise<Record<EventStatus, number>> => {
    const events = eventsWhere(scope);
    const [stored, completed] = await Promise.all([
      prisma.event.groupBy({ by: ['status'], where: { ...events, isArchived: false }, _count: { _all: true } }),
      prisma.event.count({ where: { AND: [events, eventStateWhere('FINISHED', now)] } }),
    ]);
    const count = (status: EventStatus) => stored.find((row) => row.status === status)?._count._all ?? 0;
    // COMPLETED is never stored (event-status.util.ts).
    return { DRAFT: count('DRAFT'), PUBLISHED: count('PUBLISHED') - completed, COMPLETED: completed, CANCELLED: count('CANCELLED') };
  },

  // Published events with a day still to end, on or before `until`. The
  // first by their activity's dates, which every event has (EG-84).
  findUpcoming: async (scope: DashboardEventScope, now: Date, until: Date, take: number) => {
    const where: Prisma.EventWhereInput = {
      ...eventsWhere(scope),
      isArchived: false,
      status: 'PUBLISHED',
      eventDays: { some: { AND: [unfinishedDay(now), { date: { lte: until } }] } },
    };
    const [count, next] = await Promise.all([
      prisma.event.count({ where }),
      prisma.event.findMany({
        where,
        select: {
          id: true,
          name: true,
          eventDays: {
            where: { isArchived: false },
            orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
            select: { date: true, endTime: true, location: true, locationType: true },
          },
        },
        orderBy: [{ activity: { firstDate: { sort: 'asc', nulls: 'last' } } }, { name: 'asc' }, { id: 'asc' }],
        take,
      }),
    ]);
    return { count, next };
  },

  // The people an organiser invited to live events, by their answer.
  countInvitesByAnswer: async (scope: DashboardEventScope, now: Date): Promise<Record<InviteStatus, number>> => {
    const rows = await prisma.invite.groupBy({
      by: ['status'],
      where: livePlaces(scope, now, { NOT: FROM_REGISTRATION }),
      _count: { _all: true },
    });
    const count = (status: InviteStatus) => rows.find((row) => row.status === status)?._count._all ?? 0;
    return { PENDING: count('PENDING'), ACCEPTED: count('ACCEPTED'), DECLINED: count('DECLINED') };
  },

  // The people registered for live events: one who has since said no gave
  // their place up (event-public.repository.ts's countSeats).
  countRegistered: (scope: DashboardEventScope, now: Date): Promise<number> =>
    prisma.invite.count({ where: { ...livePlaces(scope, now, FROM_REGISTRATION), status: { not: 'DECLINED' } } }),

  // The tickets that admit someone to a live event, one person each.
  countTicketHolders: (scope: DashboardEventScope, now: Date): Promise<number> =>
    prisma.issuedTicket.count({ where: { status: 'VALID', order: CONFIRMED_ORDER, event: { AND: [eventsWhere(scope), eventStateWhere('LIVE', now)] } } }),

  // Expected and arrived on the published events' days in [from, to], as each
  // day's door list counts them (check-in.service.ts's countRows, and its
  // valid tickets), in one statement: "arrived, and had said yes to that same
  // day" can't be said in a Prisma filter. An online day has no door.
  countCheckIns: async ({ tenantId, eventIds }: DashboardEventScope, from: Date, to: Date): Promise<{ expected: number; checkedIn: number; walkIns: number }> => {
    const [row] = await prisma.$queryRaw<{ expected: number; checkedIn: number; walkIns: number }[]>`
      WITH "door" AS (
        SELECT d."id" AS "dayId", d."eventId"
          FROM "EventDay" d
          JOIN "Event" e ON e."id" = d."eventId"
         WHERE e."tenantId" = ${tenantId}
           AND e."status" = 'PUBLISHED' AND e."isArchived" = false
           ${eventIds ? Prisma.sql`AND e."id" = ANY(${eventIds}::text[])` : Prisma.empty}
           AND d."isArchived" = false AND d."locationType" IS DISTINCT FROM 'ONLINE'
           AND d."date" BETWEEN ${from}::date AND ${to}::date
      ), "person" AS (
        SELECT (i."status" = 'ACCEPTED' AND a."id" IS NOT NULL) AS "expected", c."id" IS NOT NULL AS "arrived"
          FROM "door"
          JOIN "Invite" i ON i."eventId" = "door"."eventId" AND i."isArchived" = false
          JOIN "InviteEventDay" ied ON ied."inviteId" = i."id" AND ied."eventDayId" = "door"."dayId"
          JOIN "Guest" g ON g."id" = i."guestId" AND g."isArchived" = false
           AND g."pendingApproval" = false AND g."registrationDeclinedAt" IS NULL AND g."source" IS NULL
          LEFT JOIN "Attendance" a ON a."inviteId" = i."id" AND a."eventDayId" = "door"."dayId"
          LEFT JOIN "CheckIn" c ON c."inviteId" = i."id" AND c."eventDayId" = "door"."dayId"
         WHERE NOT EXISTS (
           SELECT 1 FROM "TicketOrder" o JOIN "IssuedTicket" t ON t."orderId" = o."id" AND t."status" = 'VALID'
            WHERE o."guestId" = g."id" AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE')))
        UNION ALL
        SELECT true, tc."id" IS NOT NULL
          FROM "door"
          JOIN "IssuedTicket" t ON t."eventId" = "door"."eventId" AND t."status" = 'VALID'
          JOIN "TicketOrder" o ON o."id" = t."orderId" AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
          JOIN "TicketOrderItem" oi ON oi."id" = t."orderItemId" AND (oi."admitsAllDays" OR "door"."dayId" = ANY(oi."admittedDayIds"))
          LEFT JOIN "TicketCheckIn" tc ON tc."issuedTicketId" = t."id" AND tc."eventDayId" = "door"."dayId"
      )
      SELECT COUNT(*) FILTER (WHERE "expected")::int AS "expected",
             COUNT(*) FILTER (WHERE "expected" AND "arrived")::int AS "checkedIn",
             COUNT(*) FILTER (WHERE NOT "expected" AND "arrived")::int AS "walkIns"
        FROM "person"`;
    return row!;
  },

  // `spaces`: the caller's vendors, archived ones included.
  countVendors: async (spaces: Prisma.VendorSpaceWhereInput) => {
    const live = { isArchived: false, vendorSpace: { AND: [spaces, { isArchived: false }] } } satisfies Prisma.VendorServiceWhereInput;
    const [rows, services, products] = await Promise.all([
      prisma.vendorSpace.groupBy({ by: ['isArchived', 'isActive'], where: spaces, _count: { _all: true } }),
      prisma.vendorService.count({ where: live }),
      prisma.product.count({ where: { isArchived: false, vendorService: live } }),
    ]);
    const count = (state: VendorSpaceItemState) => rows.reduce((n, row) => (vendorSpaceStateOf(row) === state ? n + row._count._all : n), 0);
    return { listed: count('LISTED'), hidden: count('HIDDEN'), archived: count('ARCHIVED'), services, products };
  },

  // The team list's people (user.service.ts's getTeam) by role. Someone both
  // suspended and locked out is suspended.
  countTeam: async (tenantId: string) => {
    const where = { tenantId, role: { in: [...SEAT_ROLES] } } satisfies Prisma.UserWhereInput;
    const current = { ...where, isActive: true, isArchived: false } satisfies Prisma.UserWhereInput;
    const [byRole, paused, all] = await Promise.all([
      prisma.user.groupBy({ by: ['role'], where: current, _count: { _all: true } }),
      prisma.user.count({ where: { ...current, lockedAt: { not: null } } }),
      prisma.user.count({ where }),
    ]);
    const count = (role: TeamRole) => byRole.find((row) => row.role === role)?._count._all ?? 0;
    const roles = { TENANT_ADMIN: count('TENANT_ADMIN'), EVENT_ADMIN: count('EVENT_ADMIN'), EVENT_VENDOR: count('EVENT_VENDOR') };
    const members = roles.TENANT_ADMIN + roles.EVENT_ADMIN + roles.EVENT_VENDOR;
    return { byRole: roles, active: members - paused, paused, suspended: all - members };
  },
};
