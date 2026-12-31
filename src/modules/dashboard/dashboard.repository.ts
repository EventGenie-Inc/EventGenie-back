import { Prisma, type EventStatus, type InviteStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth, withAny } from '../../shared/prisma/set-join.util.js';
import { countArrivedTickets } from '../check-in/roster.repository.js';
import { eventDayRepository } from '../event-day/event-day.repository.js';
import { admittingTickets, guestsFromRsvp, idsOf } from '../event/event-people.sql.js';
import { eventStateWhere, unfinishedDay } from '../event/event-state-where.util.js';
import { SEAT_ROLES } from '../subscription-tier-config/seat-tier-enforcement.util.js';
import { vendorSpaceStateOf, type VendorSpaceItemState } from '../vendor/vendor.repository.js';
import { type TeamRole } from './dashboard.types.js';

// The caller's events: the organisation's, held to eventIds when present.
export interface DashboardEventScope {
  tenantId: string;
  eventIds: string[] | undefined;
}

const eventsWhere = ({ tenantId, eventIds }: DashboardEventScope): Prisma.EventWhereInput => ({ tenantId, ...(eventIds && { id: { in: eventIds } }) });

const liveEventIds = async (scope: DashboardEventScope, now: Date): Promise<string[]> =>
  (await prisma.event.findMany({ where: { AND: [eventsWhere(scope), eventStateWhere('LIVE', now)] }, select: { id: true } })).map((e) => e.id);

// The guests on the door list's terms (check-in.repository.ts): a
// registration awaiting approval isn't in yet; a ticket holder's place is
// their ticket.
const guestsOnList = (events: Prisma.Sql): Prisma.Sql =>
  guestsFromRsvp(events, Prisma.sql`g."isArchived" = false AND g."pendingApproval" = false AND g."registrationDeclinedAt" IS NULL`);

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

  // The people of live events: those an organiser invited, by their answer,
  // and those who registered (FROM_REGISTRATION). One who registered and has
  // since said no gave their place up (event-public.repository.ts's
  // countSeats).
  countInvites: async (scope: DashboardEventScope, now: Date): Promise<{ byAnswer: Record<InviteStatus, number>; registered: number }> => {
    const events = idsOf(await liveEventIds(scope, now));
    const guests = withAny(
      Prisma.sql`SELECT g."id", g."selfRegisteredAt" IS NOT NULL AS "registered", COALESCE(g."hostGuestId", '') AS "k" FROM (SELECT p."k" AS "id", p."selfRegisteredAt", p."hostGuestId" FROM (${guestsOnList(events)}) p) g`,
      Prisma.sql`SELECT h."id" AS "k" FROM "Guest" h WHERE h."eventId" = ANY(${events}) AND h."selfRegisteredAt" IS NOT NULL`,
      Prisma.sql`l."id" AS "k", (l."registered" OR r."k" IS NOT NULL) AS "registered"`
    );
    const invites = Prisma.sql`SELECT i."guestId" AS "k", i."status" FROM "Invite" i WHERE i."eventId" = ANY(${events}) AND i."isArchived" = false`;
    const rows = await prisma.$queryRaw<{ status: InviteStatus; registered: boolean; n: number }[]>`
      SELECT "status", "registered", COUNT(*)::int AS "n"
      FROM (${inBoth(invites, guests, Prisma.sql`l."status", r."registered"`)}) x
      GROUP BY 1, 2`;
    const count = (status: InviteStatus, registered: boolean) => rows.find((row) => row.status === status && row.registered === registered)?.n ?? 0;
    return {
      byAnswer: { PENDING: count('PENDING', false), ACCEPTED: count('ACCEPTED', false), DECLINED: count('DECLINED', false) },
      registered: count('PENDING', true) + count('ACCEPTED', true),
    };
  },

  // The tickets that admit someone to a live event, one person each.
  countTicketHolders: async (scope: DashboardEventScope, now: Date): Promise<number> => {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS "n" FROM (${admittingTickets(idsOf(await liveEventIds(scope, now)))}) t`;
    return row!.n;
  },

  // Expected and arrived on the published events' days in [from, to], as each
  // day's door list counts them (check-in.service.ts's countRows, and its
  // valid tickets). An online day has no door.
  countCheckIns: async ({ tenantId, eventIds }: DashboardEventScope, from: Date, to: Date): Promise<{ expected: number; checkedIn: number; walkIns: number }> => {
    const days = await prisma.eventDay.findMany({
      where: {
        isArchived: false,
        date: { gte: from, lte: to },
        OR: [{ locationType: null }, { locationType: { not: 'ONLINE' } }],
        event: { ...eventsWhere({ tenantId, eventIds }), status: 'PUBLISHED', isArchived: false },
      },
      select: { id: true, eventId: true },
    });
    if (days.length === 0) return { expected: 0, checkedIn: 0, walkIns: 0 };
    const dayIds = idsOf(days.map((d) => d.id));
    const events = idsOf([...new Set(days.map((d) => d.eventId))]);
    // Everyone on the list, then what each has on each day: invited to it,
    // said yes to it, checked in.
    const people = inBoth(
      Prisma.sql`SELECT i."guestId" AS "k", i."id", i."status" FROM "Invite" i WHERE i."eventId" = ANY(${events}) AND i."isArchived" = false`,
      guestsOnList(events),
      Prisma.sql`l."id" AS "k", l."status"`
    );
    const marks = (table: Prisma.Sql, mark: string): Prisma.Sql =>
      inBoth(
        Prisma.sql`SELECT m."inviteId" AS "k", m."eventDayId" FROM ${table} m WHERE m."eventDayId" = ANY(${dayIds})`,
        Prisma.sql`SELECT "k", "status" FROM "people"`,
        Prisma.sql`l."k", l."eventDayId", r."status", ${mark}::text AS "mark"`
      );
    const [[guests], soldByDay, arrivedTickets] = await Promise.all([
      prisma.$queryRaw<{ expected: number; checkedIn: number; walkIns: number }[]>`
        WITH "people" AS MATERIALIZED (${people}),
        "place" AS (
          SELECT bool_or("mark" = 'yes') AND MIN("status"::text) = 'ACCEPTED' AS "expected", bool_or("mark" = 'in') AS "arrived"
          FROM (${marks(Prisma.sql`"InviteEventDay"`, 'invited')} UNION ALL ${marks(Prisma.sql`"Attendance"`, 'yes')} UNION ALL ${marks(Prisma.sql`"CheckIn"`, 'in')}) m
          GROUP BY "k", "eventDayId"
          HAVING bool_or("mark" = 'invited')
        )
        SELECT COUNT(*) FILTER (WHERE "expected")::int AS "expected",
               COUNT(*) FILTER (WHERE "expected" AND "arrived")::int AS "checkedIn",
               COUNT(*) FILTER (WHERE NOT "expected" AND "arrived")::int AS "walkIns"
          FROM "place"`,
      eventDayRepository.countTicketsByDay(days.map((d) => d.id), false),
      countArrivedTickets(days.map((d) => d.eventId), days.map((d) => d.id)),
    ]);
    const tickets = [...soldByDay.values()].reduce((n, day) => n + day.sold, 0);
    return { expected: guests!.expected + tickets, checkedIn: guests!.checkedIn + arrivedTickets, walkIns: guests!.walkIns };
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
