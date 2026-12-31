import { Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { type DoorCounts } from './check-in.types.js';

// ─────────────────────────────────────────
//  THE DOOR LIST, A PAGE AT A TIME (EG-80, Round 3)
//
//  The database sorts, filters and counts; this server only ever holds one
//  page. It used to load every ticket of the event for each view, and for
//  each ticket checked in by hand: 15 to 19 seconds at 95,000 tickets, with
//  nobody else served meanwhile.
//
//  WHO IS LISTED is unchanged: checkInRepository's liveInvitedToDay for
//  guests (one row each), ticket-check-in.ts's ticketAdmits and
//  ticketAdmitsDay for tickets. A change to either belongs here too.
//
//  Pages follow on from a row, not from a number (keyset): someone added or
//  checked in between two pages never makes a row appear twice or go
//  missing. Names sort as people read them (ICU's root collation, what
//  localeCompare did here before): É beside E.
// ─────────────────────────────────────────

export type RosterStatus = 'all' | 'in' | 'out';

export interface RosterPageQuery {
  eventId: string;
  dayId: string;
  // Lower case; '' for everyone.
  search: string;
  status: RosterStatus;
  limit: number;
  after: string[] | null;
}

const ICU = Prisma.sql`COLLATE "und-x-icu"`;
const like = (search: string): string => `%${search.replace(/[\\%_]/g, '\\$&')}%`;
const matches = (column: Prisma.Sql, search: string): Prisma.Sql => Prisma.sql`unaccent(lower(${column})) LIKE unaccent(${like(search)})`;

// ── Tickets ──

export interface RosterTicketRow {
  id: string;
  number: string;
  buyerName: string;
  typeName: string;
  indexInOrder: number;
  ticketsInOrder: number;
  checkedInAt: Date | null;
  // Where the next page starts.
  orderCreatedAt: string;
  orderId: string;
}

const ADMITTED_TICKET = (eventId: string, dayId: string): Prisma.Sql => Prisma.sql`
  it."eventId" = ${eventId} AND it."status" = 'VALID'
  AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
  AND (oi."admitsAllDays" OR ${dayId} = ANY(oi."admittedDayIds"))`;

export const findTicketPage = ({ eventId, dayId, search, status, limit, after }: RosterPageQuery): Promise<RosterTicketRow[]> => prisma.$queryRaw<RosterTicketRow[]>`
  SELECT it."id", it."number", o."buyerName", oi."typeName", it."indexInOrder",
    (SELECT COUNT(*)::int FROM "IssuedTicket" x WHERE x."orderId" = o."id") AS "ticketsInOrder",
    c."checkedInAt", o."createdAt"::text AS "orderCreatedAt", o."id" AS "orderId"
  FROM "TicketOrder" o
  JOIN "IssuedTicket" it ON it."orderId" = o."id"
  JOIN "TicketOrderItem" oi ON oi."id" = it."orderItemId"
  LEFT JOIN "TicketCheckIn" c ON c."issuedTicketId" = it."id" AND c."eventDayId" = ${dayId}
  WHERE o."eventId" = ${eventId} AND ${ADMITTED_TICKET(eventId, dayId)}
    ${search ? Prisma.sql`AND (${matches(Prisma.sql`o."buyerName"`, search)} OR lower(it."number") LIKE ${like(search)})` : Prisma.empty}
    ${status === 'in' ? Prisma.sql`AND c."id" IS NOT NULL` : status === 'out' ? Prisma.sql`AND c."id" IS NULL` : Prisma.empty}
    ${after
      ? Prisma.sql`AND (o."buyerName" ${ICU}, o."createdAt", o."id") >= (${after[0]!} ${ICU}, ${after[1]!}::timestamp, ${after[2]!})
          AND (o."buyerName" ${ICU}, o."createdAt", o."id", it."indexInOrder") > (${after[0]!} ${ICU}, ${after[1]!}::timestamp, ${after[2]!}, ${Number(after[3])}::int)`
      : Prisma.empty}
  ORDER BY o."buyerName" ${ICU}, o."createdAt", o."id", it."indexInOrder"
  LIMIT ${limit}`;

export const ticketCursor = (r: RosterTicketRow): string[] => [r.buyerName, r.orderCreatedAt, r.orderId, String(r.indexInOrder)];

// A day with a counter already knows how many tickets it sold, and how many
// guests said yes (ticket-stock.repository.ts).
const keptCounts = (dayId: string) =>
  prisma.eventDayTicketCount.findUnique({ where: { eventDayId: dayId }, select: { soldCount: true, attendingCount: true } });

const countValidTickets = async (eventId: string, dayId: string): Promise<number> => {
  const [all] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS "n" FROM "IssuedTicket" it
    JOIN "TicketOrder" o ON o."id" = it."orderId"
    JOIN "TicketOrderItem" oi ON oi."id" = it."orderItemId"
    WHERE ${ADMITTED_TICKET(eventId, dayId)}`;
  return all!.n;
};

// ADMITTED_TICKET's tickets that are in, without looking each one up: every
// check-in of the day, less those of tickets voided since. Only a ticket that
// admits the day is ever checked in, and an order that stops being confirmed
// voids its tickets with it (ticket-order-confirm.service.ts's voidTickets).
// 10 ms at 95,000 arrivals; looking them up took 90.
const countArrivedTickets = async (eventId: string, dayId: string): Promise<number> => {
  const [arrived] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT ((SELECT COUNT(*) FROM "TicketCheckIn" WHERE "eventDayId" = ${dayId})
      - (SELECT COUNT(*) FROM "IssuedTicket" it JOIN "TicketCheckIn" c ON c."issuedTicketId" = it."id" AND c."eventDayId" = ${dayId}
         WHERE it."eventId" = ${eventId} AND it."status" IN ('CANCELLED', 'REFUNDED', 'REVERSED')))::int AS "n"`;
  return arrived!.n;
};

export const countRosterTickets = async (eventId: string, dayId: string): Promise<{ valid: number; arrived: number }> => {
  const [kept, arrived] = await Promise.all([keptCounts(dayId), countArrivedTickets(eventId, dayId)]);
  return { valid: kept?.soldCount ?? (await countValidTickets(eventId, dayId)), arrived };
};

// ── Guests ──

export interface RosterGuestRow {
  guestId: string;
  inviteId: string;
  name: string;
  contact: string | null;
  isPlusOne: boolean;
  hostName: string | null;
  rsvp: 'YES' | 'NO' | 'NO_RESPONSE';
  checkedInAt: Date | null;
  sortKey: string;
}

const personName = (alias: string): Prisma.Sql => {
  const g = Prisma.raw(alias);
  return Prisma.sql`COALESCE(NULLIF(btrim(concat_ws(' ', NULLIF(${g}."firstName", ''), NULLIF(${g}."surname", ''))), ''), 'Guest')`;
};

// One row per guest invited to the day. Someone with two live invites is one
// person at the door: the invite that is checked in, otherwise the newest.
// `onlyIn`: only those who have arrived.
const guestRows = (eventId: string, dayId: string, onlyIn = false): Prisma.Sql => Prisma.sql`
  SELECT DISTINCT ON (g."id") g."id" AS "guestId", i."id" AS "inviteId", ${personName('g')} AS "name",
    COALESCE(g."email", g."phoneNumber") AS "contact", g."hostGuestId" IS NOT NULL AS "isPlusOne",
    CASE WHEN h."id" IS NOT NULL THEN ${personName('h')} END AS "hostName",
    lower(CASE WHEN h."id" IS NOT NULL THEN ${personName('h')} ELSE ${personName('g')} END) AS "sortKey",
    CASE WHEN i."status" = 'PENDING' THEN 'NO_RESPONSE'
         WHEN i."status" <> 'DECLINED' AND EXISTS (SELECT 1 FROM "Attendance" a WHERE a."inviteId" = i."id" AND a."eventDayId" = ${dayId}) THEN 'YES'
         ELSE 'NO' END AS "rsvp",
    c."checkedInAt"
  FROM "InviteEventDay" d
  JOIN "Invite" i ON i."id" = d."inviteId" AND i."eventId" = ${eventId} AND i."isArchived" = false
  JOIN "Guest" g ON g."id" = i."guestId" AND g."isArchived" = false AND g."pendingApproval" = false
    AND g."registrationDeclinedAt" IS NULL AND g."source" IS NULL
  LEFT JOIN "Guest" h ON h."id" = g."hostGuestId"
  ${onlyIn ? Prisma.sql`JOIN` : Prisma.sql`LEFT JOIN`} "CheckIn" c ON c."inviteId" = i."id" AND c."eventDayId" = d."eventDayId"
  WHERE d."eventDayId" = ${dayId}
    AND NOT EXISTS (
      SELECT 1 FROM "TicketOrder" o JOIN "IssuedTicket" t ON t."orderId" = o."id" AND t."status" = 'VALID'
      WHERE o."guestId" = g."id" AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE')))
  ORDER BY g."id", (c."id" IS NULL), i."createdAt" DESC`;

export const findGuestPage = ({ eventId, dayId, search, status, limit, after }: RosterPageQuery): Promise<RosterGuestRow[]> => prisma.$queryRaw<RosterGuestRow[]>`
  WITH r AS (${guestRows(eventId, dayId)})
  SELECT * FROM r
  WHERE true
    ${search ? Prisma.sql`AND (${matches(Prisma.sql`r."name"`, search)} OR ${matches(Prisma.sql`r."hostName"`, search)} OR lower(r."contact") LIKE ${like(search)})` : Prisma.empty}
    ${status === 'in' ? Prisma.sql`AND r."checkedInAt" IS NOT NULL` : status === 'out' ? Prisma.sql`AND r."checkedInAt" IS NULL` : Prisma.empty}
    ${after
      ? Prisma.sql`AND (r."sortKey" ${ICU}, r."isPlusOne", lower(r."name") ${ICU}, r."guestId") > (${after[0]!} ${ICU}, ${after[1] === '1'}, ${after[2]!} ${ICU}, ${after[3]!})`
      : Prisma.empty}
  ORDER BY r."sortKey" ${ICU}, r."isPlusOne", lower(r."name") ${ICU}, r."guestId"
  LIMIT ${limit}`;

export const guestCursor = (r: RosterGuestRow): string[] => [r.sortKey, r.isPlusOne ? '1' : '0', r.name.toLowerCase(), r.guestId];

export const countRosterGuests = async (eventId: string, dayId: string, onlyIn = false) => {
  const [row] = await prisma.$queryRaw<Record<'invited' | 'expected' | 'noResponse' | 'notAttending' | 'arrived' | 'arrivedExpected', number>[]>`
    WITH r AS (${guestRows(eventId, dayId, onlyIn)})
    SELECT COUNT(*)::int AS "invited",
      (COUNT(*) FILTER (WHERE "rsvp" = 'YES'))::int AS "expected",
      (COUNT(*) FILTER (WHERE "rsvp" = 'NO_RESPONSE'))::int AS "noResponse",
      (COUNT(*) FILTER (WHERE "rsvp" = 'NO'))::int AS "notAttending",
      (COUNT(*) FILTER (WHERE "checkedInAt" IS NOT NULL))::int AS "arrived",
      (COUNT(*) FILTER (WHERE "checkedInAt" IS NOT NULL AND "rsvp" = 'YES'))::int AS "arrivedExpected"
    FROM r`;
  return row!;
};

// ── The scanner's numbers (door-counts.ts) ──

// The list's own, guests and tickets together. Who is expected comes from the
// day's counter when it has one: it counts invitations, so it can differ from
// the list by a guest who holds two to the same day. One query after another:
// nobody waits for the last millisecond, and scans need the connections.
export const countDoor = async (eventId: string, dayId: string): Promise<DoorCounts> => {
  const kept = await keptCounts(dayId);
  const guests = await countRosterGuests(eventId, dayId, kept !== null);
  const arrivedTickets = await countArrivedTickets(eventId, dayId);
  return {
    arrived: guests.arrived + arrivedTickets,
    expected: kept ? kept.attendingCount + kept.soldCount : guests.expected + (await countValidTickets(eventId, dayId)),
    walkIns: guests.arrived - guests.arrivedExpected,
  };
};
