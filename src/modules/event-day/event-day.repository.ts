import { Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth } from '../../shared/prisma/set-join.util.js';
import { withPlainDayCoordinates } from '../event/event-coordinates.util.js';
import { type DayVenue } from './event-day-venue.util.js';
import { admittingTickets, guestsFromRsvp, idsOf, orderItems } from '../event/event-people.sql.js';

const eventsOfDays = (days: Prisma.Sql): Prisma.Sql => Prisma.sql`ARRAY(SELECT e."eventId" FROM "EventDay" e WHERE e."id" = ANY(${days}))`;

// Values are validated and normalised by event-day.service.ts before they
// get here (label trimmed, date parsed, venue resolved) — this file only
// writes them. Every returned row goes through withPlainDayCoordinates:
// the venue's latitude/longitude are Decimal columns.
export interface EventDayWrite {
  label: string;
  date: Date;
  startTime: Date | null;
  endTime: Date | null;
  venue: DayVenue;
}

export interface EventDayPatch {
  label?: string;
  date?: Date;
  startTime?: Date | null;
  endTime?: Date | null;
  venue: DayVenue;
}

// Writes take an optional transaction client, so the full event update
// (event-full-update.service.ts) can apply every day in one transaction.
type Db = Prisma.TransactionClient | typeof prisma;

export const eventDayRepository = {
  findAll: async (eventId: string) =>
    (
      await prisma.eventDay.findMany({
        where: { eventId, isArchived: false },
        orderBy: { date: 'asc' },
      })
    ).map(withPlainDayCoordinates),

  findById: async (id: string) => {
    const day = await prisma.eventDay.findFirst({ where: { id, isArchived: false } });
    return day ? withPlainDayCoordinates(day) : null;
  },

  create: (eventId: string, userId: string, data: EventDayWrite, db: Db = prisma) =>
    db.eventDay
      .create({
        data: {
          eventId,
          label: data.label,
          date: data.date,
          startTime: data.startTime,
          endTime: data.endTime,
          location: data.venue.location,
          address: data.venue.address,
          latitude: data.venue.latitude,
          longitude: data.venue.longitude,
          locationType: data.venue.locationType,
          onlineUrl: data.venue.onlineUrl,
          capacity: data.venue.capacity,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      })
      .then(withPlainDayCoordinates),

  // The venue is always written in full: the service has already merged
  // the request with the stored day (event-day-venue.util.ts), including
  // clearing coordinates when the address changed without new ones.
  update: (id: string, userId: string, data: EventDayPatch, db: Db = prisma) =>
    db.eventDay
      .update({
        where: { id },
        data: {
          ...(data.label !== undefined && { label: data.label }),
          ...(data.date !== undefined && { date: data.date }),
          ...(data.startTime !== undefined && { startTime: data.startTime }),
          ...(data.endTime !== undefined && { endTime: data.endTime }),
          location: data.venue.location,
          address: data.venue.address,
          latitude: data.venue.latitude,
          longitude: data.venue.longitude,
          locationType: data.venue.locationType,
          onlineUrl: data.venue.onlineUrl,
          capacity: data.venue.capacity,
          updatedBy: userId,
        },
      })
      .then(withPlainDayCoordinates),

  archive: (id: string, userId: string, db: Db = prisma) =>
    db.eventDay.update({
      where: { id },
      data: { isArchived: true, updatedBy: userId },
    }),

  // How many people attend each of these days: day-capacity.util.ts's rule
  // (countAttendingForDays), the per-day form of
  // eventRepository.countAcceptedInvitesForEvent. One Attendance row per
  // person per day: a guest's own, and one per plus-one (each its own
  // Guest+Invite pair, rsvp.service.ts). Days with nobody are left out.
  // A guest whose places come from tickets (created by a purchase, or
  // holding a valid ticket: buyer-guest.service.ts's PLACES_FROM_RSVP) is
  // left out: their tickets are counted instead (countTicketsByDay), never
  // both.
  countAttendingByDay: async (eventDayIds: string[], db: Db = prisma): Promise<Map<string, number>> => {
    if (eventDayIds.length === 0) return new Map();
    const days = idsOf(eventDayIds);
    const events = eventsOfDays(days);
    const accepted = inBoth(
      Prisma.sql`SELECT i."guestId" AS "k", i."id" FROM "Invite" i WHERE i."eventId" = ANY(${events}) AND i."isArchived" = false AND i."status" = 'ACCEPTED'`,
      guestsFromRsvp(events, Prisma.sql`g."pendingApproval" = false`),
      Prisma.sql`l."id" AS "k"`
    );
    const attending = inBoth(
      Prisma.sql`SELECT a."inviteId" AS "k", a."eventDayId" FROM "Attendance" a WHERE a."eventDayId" = ANY(${days})`,
      accepted,
      Prisma.sql`l."eventDayId"`
    );
    const rows = await db.$queryRaw<{ eventDayId: string; n: number }[]>`
      SELECT "eventDayId", COUNT(*)::int AS "n"
      FROM (${attending}) x GROUP BY "eventDayId"`;
    return new Map(rows.map((r) => [r.eventDayId, r.n]));
  },

  // Tickets admitting each of these days (day-capacity.util.ts's
  // countDayBreakdown): `sold`, the VALID tickets of a confirmed order (PAID,
  // or a chargeback still open: check-in's rule for a ticket that admits
  // someone); `held`, only when asked for, the tickets held by checkouts
  // whose hold hasn't been given back. One past its 30 minutes still counts
  // until Paystack has said it wasn't paid (EG-80). A ticket admits a day by its order item's snapshot, as at
  // the door (ticket-check-in.ts's ticketAdmitsDay): every day of its event,
  // or the chosen ones. Cancelled, refunded and reversed tickets never count.
  // One statement for both, so the two modes can't drift apart.
  countTicketsByDay: async (
    eventDayIds: string[],
    withHeld: boolean,
    db: Db = prisma
  ): Promise<Map<string, { sold: number; held: number }>> => {
    if (eventDayIds.length === 0) return new Map();
    const days = idsOf(eventDayIds);
    const events = eventsOfDays(days);
    const sold = inBoth(
      Prisma.sql`SELECT t."orderItemId" AS "k", t."eventId" FROM (${admittingTickets(events)}) t`,
      orderItems(events),
      Prisma.sql`l."eventId", r."admitsAllDays", r."admittedDayIds", 1 AS "sold", 0 AS "held"`
    );
    const held = inBoth(
      Prisma.sql`SELECT o."id" AS "k", o."eventId" FROM "TicketOrder" o WHERE o."eventId" = ANY(${events}) AND o."status" IN ('PENDING', 'FAILED') AND o."holdReleasedAt" IS NULL`,
      Prisma.sql`SELECT i.*, i."orderId" AS "k" FROM (SELECT "orderId", "quantity", "admitsAllDays", "admittedDayIds" FROM (${orderItems(events)}) q) i`,
      Prisma.sql`l."eventId", r."admitsAllDays", r."admittedDayIds", 0 AS "sold", r."quantity" AS "held"`
    );
    const rows = await db.$queryRaw<{ eventDayId: string; sold: number; held: number }[]>`
      SELECT d."id" AS "eventDayId", COALESCE(SUM(n."sold"), 0)::int AS "sold", COALESCE(SUM(n."held"), 0)::int AS "held"
      FROM "EventDay" d
      LEFT JOIN (
        SELECT "eventId", "admitsAllDays", "admittedDayIds", SUM("sold") AS "sold", SUM("held") AS "held"
        FROM (${sold} ${withHeld ? Prisma.sql`UNION ALL ${held}` : Prisma.empty}) t
        GROUP BY 1, 2, 3
      ) n ON n."eventId" = d."eventId" AND (n."admitsAllDays" OR d."id" = ANY(n."admittedDayIds"))
      WHERE d."id" = ANY(${days})
      GROUP BY d."id"`;
    return new Map(rows.map((r) => [r.eventDayId, { sold: r.sold, held: r.held }]));
  },

  // The live days among these ids that have a capacity, with what the
  // capacity messages name.
  findCappedDays: (eventDayIds: string[], db: Db = prisma) =>
    eventDayIds.length === 0
      ? Promise.resolve([])
      : db.eventDay.findMany({
          where: { id: { in: eventDayIds }, isArchived: false, capacity: { not: null } },
          select: { id: true, label: true, date: true, capacity: true },
          orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
        }),

  // An event's live VENUE days (a null locationType reads as VENUE): the
  // days an event-level capacity sent by an older frontend is applied to.
  findVenueDayIds: async (eventId: string, db: Db = prisma): Promise<string[]> =>
    (
      await db.eventDay.findMany({
        where: { eventId, isArchived: false, OR: [{ locationType: 'VENUE' }, { locationType: null }] },
        select: { id: true },
      })
    ).map((d) => d.id),

  setCapacity: (eventDayIds: string[], capacity: number | null, userId: string, db: Db = prisma) =>
    eventDayIds.length === 0
      ? Promise.resolve({ count: 0 })
      : db.eventDay.updateMany({ where: { id: { in: eventDayIds } }, data: { capacity, updatedBy: userId } }),
};
