import { Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth, withAny } from '../../shared/prisma/set-join.util.js';
import { admittingTickets, guestsFromRsvp, idsOf, orderItems } from '../event/event-people.sql.js';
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

type TicketOnPage = Omit<RosterTicketRow, 'ticketsInOrder'>;

const CONFIRMED = Prisma.sql`(o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))`;

// The day's tickets from the whole event, for a search or one state.
const searchTickets = ({ eventId, dayId, search, status, limit, after }: RosterPageQuery): Promise<TicketOnPage[]> => {
  const events = idsOf([eventId]);
  const sold = inBoth(
    Prisma.sql`SELECT t."orderId" AS "k", t."id", t."number", t."indexInOrder", t."orderItemId" FROM "IssuedTicket" t WHERE t."eventId" = ${eventId} AND t."status" = 'VALID'`,
    Prisma.sql`SELECT o."id" AS "k", o."buyerName", o."createdAt" FROM "TicketOrder" o WHERE o."eventId" = ${eventId} AND ${CONFIRMED}`,
    Prisma.sql`l."orderItemId" AS "k", l."id", l."number", l."indexInOrder", l."k" AS "orderId", r."buyerName", r."createdAt"`
  );
  const ofDay = inBoth(
    sold,
    Prisma.sql`SELECT i."k", i."typeName" FROM (${orderItems(events)}) i WHERE i."admitsAllDays" OR ${dayId} = ANY(i."admittedDayIds")`,
    Prisma.sql`l."id" AS "k", l."number", l."indexInOrder", l."orderId", l."buyerName", l."createdAt", r."typeName"`
  );
  const tickets = withAny(
    ofDay,
    Prisma.sql`SELECT c."issuedTicketId" AS "k", c."checkedInAt" FROM "TicketCheckIn" c WHERE c."eventDayId" = ${dayId}`,
    Prisma.sql`l."k" AS "id", l."number", l."indexInOrder", l."orderId", l."buyerName", l."createdAt", l."typeName", r."checkedInAt"`
  );
  return prisma.$queryRaw<TicketOnPage[]>`
    SELECT t."id", t."number", t."buyerName", t."typeName", t."indexInOrder", t."checkedInAt", t."createdAt"::text AS "orderCreatedAt", t."orderId"
    FROM (${tickets}) t
    WHERE true
      ${search ? Prisma.sql`AND (${matches(Prisma.sql`t."buyerName"`, search)} OR lower(t."number") LIKE ${like(search)})` : Prisma.empty}
      ${status === 'in' ? Prisma.sql`AND t."checkedInAt" IS NOT NULL` : status === 'out' ? Prisma.sql`AND t."checkedInAt" IS NULL` : Prisma.empty}
      ${after ? Prisma.sql`AND (t."buyerName" ${ICU}, t."createdAt", t."orderId", t."indexInOrder") > (${after[0]!} ${ICU}, ${after[1]!}::timestamp, ${after[2]!}, ${Number(after[3])}::int)` : Prisma.empty}
    ORDER BY t."buyerName" ${ICU}, t."createdAt", t."orderId", t."indexInOrder"
    LIMIT ${limit}`;
};

// The next orders by name, and their tickets of the day. null if those orders
// don't fill the page and there are more: too many without a ticket here.
const nextTickets = async ({ eventId, dayId, limit, after }: RosterPageQuery): Promise<TicketOnPage[] | null> => {
  const take = 2 * limit;
  const orders = await prisma.$queryRaw<{ orderId: string; buyerName: string; orderCreatedAt: string }[]>`
    SELECT o."id" AS "orderId", o."buyerName", o."createdAt"::text AS "orderCreatedAt" FROM "TicketOrder" o
    WHERE o."eventId" = ${eventId} AND ${CONFIRMED}
      ${after ? Prisma.sql`AND (o."buyerName" ${ICU}, o."createdAt", o."id") >= (${after[0]!} ${ICU}, ${after[1]!}::timestamp, ${after[2]!})` : Prisma.empty}
    ORDER BY o."buyerName" ${ICU}, o."createdAt", o."id"
    LIMIT ${take}`;
  const ids = orders.map((o) => o.orderId);
  const [items, tickets] = await Promise.all([
    prisma.ticketOrderItem.findMany({ where: { orderId: { in: ids } }, select: { id: true, typeName: true, admitsAllDays: true, admittedDayIds: true } }),
    prisma.issuedTicket.findMany({ where: { orderId: { in: ids }, status: 'VALID' }, orderBy: { indexInOrder: 'asc' }, select: { id: true, number: true, indexInOrder: true, orderId: true, orderItemId: true } }),
  ]);
  const itemOf = new Map(items.filter((i) => i.admitsAllDays || i.admittedDayIds.includes(dayId)).map((i) => [i.id, i]));
  const ofOrder = new Map<string, typeof tickets>(ids.map((id) => [id, []]));
  for (const t of tickets) if (itemOf.has(t.orderItemId)) ofOrder.get(t.orderId)!.push(t);
  const rows = orders
    .flatMap((o) => ofOrder.get(o.orderId)!.map((t) => ({ ...t, ...o, typeName: itemOf.get(t.orderItemId)!.typeName })))
    .filter((t) => !after || t.orderId !== after[2] || t.indexInOrder > Number(after[3]))
    .slice(0, limit);
  if (rows.length < limit && orders.length === take) return null;
  const arrived = await prisma.ticketCheckIn.findMany({ where: { issuedTicketId: { in: rows.map((t) => t.id) }, eventDayId: dayId }, select: { issuedTicketId: true, checkedInAt: true } });
  const arrivedAt = new Map(arrived.map((c) => [c.issuedTicketId, c.checkedInAt]));
  return rows.map(({ orderItemId: _, ...t }) => ({ ...t, checkedInAt: arrivedAt.get(t.id) ?? null }));
};

// Each table is read by itself, or whole (set-join.util.ts): an ordinary join
// timed out just after a sale of 6,000.
export const findTicketPage = async (page: RosterPageQuery): Promise<RosterTicketRow[]> => {
  const next = page.search || page.status !== 'all' ? null : await nextTickets(page);
  const rows = next ?? (await searchTickets(page));
  const sizes = await prisma.issuedTicket.groupBy({ by: ['orderId'], where: { orderId: { in: [...new Set(rows.map((t) => t.orderId))] } }, _count: { _all: true } });
  const sizeOf = new Map(sizes.map((o) => [o.orderId, o._count._all]));
  return rows.map((t) => ({ ...t, ticketsInOrder: sizeOf.get(t.orderId)! }));
};

export const ticketCursor = (r: RosterTicketRow): string[] => [r.buyerName, r.orderCreatedAt, r.orderId, String(r.indexInOrder)];

// A day with a counter already knows how many tickets it sold, and how many
// guests said yes (ticket-stock.repository.ts).
const keptCounts = (dayId: string) =>
  prisma.eventDayTicketCount.findUnique({ where: { eventDayId: dayId }, select: { soldCount: true, attendingCount: true } });

const countValidTickets = async (eventId: string, dayId: string): Promise<number> => {
  const events = idsOf([eventId]);
  const sold = inBoth(
    Prisma.sql`SELECT t."orderItemId" AS "k" FROM (${admittingTickets(events)}) t`,
    Prisma.sql`SELECT i."k" FROM (${orderItems(events)}) i WHERE i."admitsAllDays" OR ${dayId} = ANY(i."admittedDayIds")`,
    Prisma.sql`l."k"`
  );
  const [all] = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS "n" FROM (${sold}) x`;
  return all!.n;
};

// The day's tickets that are in, without looking each one up: every
// check-in of the day, less those of tickets voided since. Only a ticket that
// admits the day is ever checked in, and an order that stops being confirmed
// voids its tickets with it (ticket-order-confirm.service.ts's voidTickets).
// 10 ms at 95,000 arrivals; looking them up took 90.
export const countArrivedTickets = async (eventIds: string[], dayIds: string[]): Promise<number> => {
  const checkedIn = Prisma.sql`SELECT c."issuedTicketId" AS "k" FROM "TicketCheckIn" c WHERE c."eventDayId" = ANY(${idsOf(dayIds)})`;
  const voidedSince = inBoth(
    Prisma.sql`SELECT t."id" AS "k" FROM "IssuedTicket" t WHERE t."eventId" = ANY(${idsOf(eventIds)}) AND t."status" IN ('CANCELLED', 'REFUNDED', 'REVERSED')`,
    checkedIn,
    Prisma.sql`l."k"`
  );
  const [arrived] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT ((SELECT COUNT(*) FROM (${checkedIn}) c) - (SELECT COUNT(*) FROM (${voidedSince}) v))::int AS "n"`;
  return arrived!.n;
};

export const countRosterTickets = async (eventId: string, dayId: string): Promise<{ valid: number; arrived: number }> => {
  const [kept, arrived] = await Promise.all([keptCounts(dayId), countArrivedTickets([eventId], [dayId])]);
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

const personName = (first: Prisma.Sql, last: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`COALESCE(NULLIF(btrim(concat_ws(' ', NULLIF(${first}, ''), NULLIF(${last}, ''))), ''), 'Guest')`;

// The live invitations to the day of guests on the list, and what each has
// there. `onlyIn`: only those who have arrived.
const guestPlaces = (eventId: string, dayId: string, onlyIn: boolean): Prisma.Sql => {
  const people = inBoth(
    Prisma.sql`SELECT i."guestId" AS "k", i."id", i."status", i."createdAt" FROM "Invite" i WHERE i."eventId" = ${eventId} AND i."isArchived" = false`,
    guestsFromRsvp(idsOf([eventId]), Prisma.sql`g."isArchived" = false AND g."pendingApproval" = false AND g."registrationDeclinedAt" IS NULL`),
    Prisma.sql`l."id" AS "k", l."status", l."createdAt", r."k" AS "guestId", r."hostGuestId", r."firstName", r."surname", r."email", r."phoneNumber"`
  );
  const seen = (onlyIn ? inBoth : withAny)(
    people,
    Prisma.sql`SELECT c."inviteId" AS "k", c."checkedInAt" FROM "CheckIn" c WHERE c."eventDayId" = ${dayId}`,
    Prisma.sql`l."k", l."status", l."createdAt", l."guestId", l."hostGuestId", l."firstName", l."surname", l."email", l."phoneNumber", r."checkedInAt"`
  );
  const invited = inBoth(
    seen,
    Prisma.sql`SELECT d."inviteId" AS "k" FROM "InviteEventDay" d WHERE d."eventDayId" = ${dayId}`,
    Prisma.sql`l."k", l."status", l."createdAt", l."guestId", l."hostGuestId", l."firstName", l."surname", l."email", l."phoneNumber", l."checkedInAt"`
  );
  return withAny(
    invited,
    Prisma.sql`SELECT a."inviteId" AS "k" FROM "Attendance" a WHERE a."eventDayId" = ${dayId}`,
    Prisma.sql`l."k" AS "inviteId", l."createdAt", l."guestId", l."hostGuestId", l."firstName", l."surname", l."email", l."phoneNumber", l."checkedInAt",
      CASE WHEN l."status" = 'PENDING' THEN 'NO_RESPONSE' WHEN l."status" <> 'DECLINED' AND r."k" IS NOT NULL THEN 'YES' ELSE 'NO' END AS "rsvp"`
  );
};

// One row per guest. Someone with two live invites is one person at the door:
// the invite that is checked in, otherwise the newest.
const onePerGuest = (places: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT DISTINCT ON (p."guestId") p.* FROM (${places}) p ORDER BY p."guestId", (p."checkedInAt" IS NULL), p."createdAt" DESC`;

const guestRows = (eventId: string, dayId: string): Prisma.Sql => {
  const withHost = withAny(
    Prisma.sql`SELECT COALESCE(o."hostGuestId", '') AS "k", o."guestId", o."inviteId", o."hostGuestId", o."firstName", o."surname", o."email", o."phoneNumber", o."rsvp", o."checkedInAt" FROM (${onePerGuest(guestPlaces(eventId, dayId, false))}) o`,
    Prisma.sql`SELECT h."id" AS "k", h."firstName", h."surname" FROM "Guest" h WHERE h."eventId" = ${eventId}`,
    Prisma.sql`l.*, r."k" IS NOT NULL AS "hosted", r."firstName" AS "hostFirstName", r."surname" AS "hostSurname"`
  );
  return Prisma.sql`
  SELECT n.*, lower(COALESCE(n."hostName", n."name")) AS "sortKey" FROM (
    SELECT g."guestId", g."inviteId", ${personName(Prisma.sql`g."firstName"`, Prisma.sql`g."surname"`)} AS "name",
      COALESCE(g."email", g."phoneNumber") AS "contact", g."hostGuestId" IS NOT NULL AS "isPlusOne",
      CASE WHEN g."hosted" THEN ${personName(Prisma.sql`g."hostFirstName"`, Prisma.sql`g."hostSurname"`)} END AS "hostName", g."rsvp", g."checkedInAt"
    FROM (${withHost}) g
  ) n`;
};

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
    WITH r AS (${onePerGuest(guestPlaces(eventId, dayId, onlyIn))})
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
  const arrivedTickets = await countArrivedTickets([eventId], [dayId]);
  return {
    arrived: guests.arrived + arrivedTickets,
    expected: kept ? kept.attendingCount + kept.soldCount : guests.expected + (await countValidTickets(eventId, dayId)),
    walkIns: guests.arrived - guests.arrivedExpected,
  };
};
