import { Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { eventDayRepository } from '../event-day/event-day.repository.js';

// ─────────────────────────────────────────
//  TICKET STOCK (EG-80, Round 2)
//
//  Two counters hold everything a sale can run out of: a type's own
//  (Ticket.soldCount and heldCount against totalQuantity) and a day's
//  (EventDayTicketCount against EventDay.capacity: sold, held, and the
//  guests attending, attending-count.ts). Each is changed by ONE conditional UPDATE, "add n where
//  sold + held + n still fits": the database re-checks the condition on the
//  row as it stands once any other sale of it has committed, so sold plus
//  held can never pass the stock, and nothing is ever counted under a lock.
//
//  ONE ORDER, so no two sales can wait on each other:
//    1. the buyer's advisory lock      (checkout; confirming)
//    2. the TicketOrder row
//    3. the Event row, shared (the FOR KEY SHARE every insert naming the
//       event takes). Only a registration, or a reply that needs seats
//       counted, takes it FOR UPDATE, and then before anything below
//       (rsvp.service.ts's lockParty)
//    4. the buyer's Guest row, their plus-ones, their invite; then the
//       event's EventDay rows, shared (attending-count.ts)
//    5. Ticket rows, by id
//    6. EventDayTicketCount rows, by day id
//  5 and 6 are the last thing a checkout, a confirmation, a release or a
//  void does before it commits, and both happen in one call to the database
//  (holdTicketStock, moveTicketStock; migration eg_80_speed), so a busy type
//  or day is held for that call and the commit, and other buyers barely
//  queue: three calls instead of one set the pace of a whole on-sale. (A payment arriving
//  after its hold was given back takes them earlier: whether there is stock
//  left decides everything after it.)
//
//  DAY ROWS are made the first time a checkout needs one, from the real
//  count (ensureDayCounts), and only for days with a capacity. Every
//  change goes to whichever rows exist. A row could still drift (a day
//  added while an order was being written; a server on the release before
//  this one during a deploy), so healDayCounts recounts any that differ.
//  Making a row takes its EventDay row FOR UPDATE first: a guest change
//  shares that row, so it is either in the count or sees the new row.
//  Guests are never refused a place: a guest answering in the same instant
//  can still take a day over, as always.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// What an order takes from the stock: its items, as they were at checkout.
export interface StockLine {
  ticketTypeId: string;
  quantity: number;
  admitsAllDays: boolean;
  admittedDayIds: string[];
}

export interface DayCount {
  sold: number;
  held: number;
  attending: number;
}

export type StockShort = { ticketTypeId: string } | { eventDayId: string };

const perType = (lines: StockLine[]): [string, number][] => {
  const need = new Map<string, number>();
  for (const l of lines) need.set(l.ticketTypeId, (need.get(l.ticketTypeId) ?? 0) + l.quantity);
  return [...need].sort(([a], [b]) => (a < b ? -1 : 1));
};

const needOnDay = (lines: StockLine[], dayId: string): number =>
  lines.reduce((sum, l) => sum + (l.admitsAllDays || l.admittedDayIds.includes(dayId) ? l.quantity : 0), 0);

// The event's counted days these lines admit, by id. Archived days too: a
// ticket for every day is counted on them, so they are right if restored.
const perDay = async (tx: Tx, eventId: string, lines: StockLine[]): Promise<[string, number][]> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT c."eventDayId" AS "id" FROM "EventDayTicketCount" c JOIN "EventDay" d ON d."id" = c."eventDayId"
    WHERE d."eventId" = ${eventId} ORDER BY c."eventDayId"`;
  return rows.map(({ id }): [string, number] => [id, needOnDay(lines, id)]).filter(([, n]) => n > 0);
};

// Paid already, so a type hidden since still sells; only its number counts.
const sellType = (tx: Tx, id: string, n: number) => tx.$executeRaw`
  UPDATE "Ticket" SET "soldCount" = "soldCount" + ${n}
  WHERE "id" = ${id} AND "totalQuantity" IS NOT NULL AND "soldCount" + "heldCount" + ${n} <= "totalQuantity"`;

const sellDay = (tx: Tx, dayId: string, n: number) => tx.$executeRaw`
  UPDATE "EventDayTicketCount" c SET "soldCount" = c."soldCount" + ${n}
  FROM "EventDay" d
  WHERE c."eventDayId" = ${dayId} AND d."id" = c."eventDayId"
    AND (d."isArchived" OR d."capacity" IS NULL OR c."soldCount" + c."heldCount" + c."attendingCount" + ${n} <= d."capacity")`;

const linesJson = (lines: StockLine[]): string =>
  JSON.stringify(lines.map((l) => ({ type: l.ticketTypeId, quantity: l.quantity, allDays: l.admitsAllDays, days: l.admittedDayIds })));

// Guests who start or stop attending each day (attending-count.ts).
export type AttendingDelta = ReadonlyMap<string, number>;
const NO_CHANGE: AttendingDelta = new Map();

const move = async (tx: Tx, eventId: string, lines: StockLine[], sold: 1 | 0 | -1, held: 1 | 0 | -1, attending: AttendingDelta = NO_CHANGE): Promise<void> => {
  await tx.$queryRaw`SELECT "moveTicketStock"(${eventId}, ${linesJson(lines)}::jsonb, ${sold}::int, ${held}::int, ${JSON.stringify(Object.fromEntries(attending))}::jsonb)`;
};

// One day's row, right as of now: under the row's lock, so every sale that
// changed it has committed (and is counted) or hasn't touched it yet (and
// will add to this).
const recountDay = async (tx: Tx, dayId: string, onlyIfMissing = false): Promise<void> => {
  // Waits for another buyer making the same row, and then finds it made; and
  // for every guest change under way on this day, so it is counted.
  if (onlyIfMissing) await tx.$queryRaw`SELECT "id" FROM "EventDay" WHERE "id" = ${dayId} FOR UPDATE`;
  const made = await tx.$executeRaw`INSERT INTO "EventDayTicketCount" ("eventDayId") VALUES (${dayId}) ON CONFLICT DO NOTHING`;
  if (onlyIfMissing && made === 0) return;
  await tx.$queryRaw`SELECT "eventDayId" FROM "EventDayTicketCount" WHERE "eventDayId" = ${dayId} FOR UPDATE`;
  const count = (await eventDayRepository.countTicketsByDay([dayId], true, tx)).get(dayId) ?? { sold: 0, held: 0 };
  const attendingCount = (await eventDayRepository.countAttendingByDay([dayId], tx)).get(dayId) ?? 0;
  await tx.eventDayTicketCount.update({ where: { eventDayId: dayId }, data: { soldCount: count.sold, heldCount: count.held, attendingCount, countedAt: new Date() } });
};

const uncounted = async (dayIds: string[], db: Db): Promise<string[]> => {
  if (dayIds.length === 0) return [];
  const have = await db.eventDayTicketCount.findMany({ where: { eventDayId: { in: dayIds } }, select: { eventDayId: true } });
  return dayIds.filter((id) => !have.some((h) => h.eventDayId === id)).sort();
};

export const ticketStockRepository = {
  // Every one of these days has its row. Before the checkout's transaction,
  // in a short one of its own, so making a row never holds a checkout up.
  ensureDayCounts: async (dayIds: string[]): Promise<void> => {
    for (const id of await uncounted(dayIds, prisma)) await prisma.$transaction((tx) => recountDay(tx, id, true));
  },

  // Holds the lines, or says what ran out. On a refusal the caller rolls its
  // transaction back: what was held before it is given back with it.
  hold: async (tx: Tx, eventId: string, lines: StockLine[]): Promise<StockShort | null> => {
    const [row] = await tx.$queryRaw<{ short: string | null }[]>`SELECT "holdTicketStock"(${eventId}, ${linesJson(lines)}::jsonb) AS "short"`;
    if (!row?.short) return null;
    const id = row.short.slice(row.short.indexOf(':') + 1);
    return row.short.startsWith('type:') ? { ticketTypeId: id } : { eventDayId: id };
  },

  // The same inside a transaction, before it takes any stock or shares the
  // event's days: for a payment whose hold was given back.
  ensureDayCountsWithin: async (tx: Tx, eventId: string, lines: StockLine[]): Promise<void> => {
    const live = (await tx.eventDay.findMany({ where: { eventId, isArchived: false }, select: { id: true } })).map((d) => d.id);
    const capped = (await eventDayRepository.findCappedDays(live.filter((id) => needOnDay(lines, id) > 0), tx)).map((d) => d.id);
    for (const id of await uncounted(capped, tx)) await recountDay(tx, id, true);
  },

  // Sells lines nothing is held for (paid after the hold was given back), if
  // they still fit. A refusal leaves the stock as it was: the transaction
  // goes on, to record the payment.
  sellIfRoom: async (tx: Tx, eventId: string, lines: StockLine[]): Promise<StockShort | null> => {
    const undo: (() => Promise<unknown>)[] = [];
    const short = async (what: StockShort): Promise<StockShort> => {
      for (const u of undo) await u();
      return what;
    };
    for (const [id, n] of perType(lines)) {
      if ((await sellType(tx, id, n)) !== 1) return short({ ticketTypeId: id });
      undo.push(() => tx.$executeRaw`UPDATE "Ticket" SET "soldCount" = "soldCount" - ${n} WHERE "id" = ${id}`);
    }
    const days = await perDay(tx, eventId, lines);
    // Every day row of the event, in order: the buyer's own reply may stop
    // counting on another day, later in this same transaction.
    await tx.$queryRaw`
      SELECT c."eventDayId" FROM "EventDayTicketCount" c JOIN "EventDay" d ON d."id" = c."eventDayId"
      WHERE d."eventId" = ${eventId} ORDER BY c."eventDayId" FOR UPDATE OF c`;
    for (const [id, n] of days) {
      if ((await sellDay(tx, id, n)) !== 1) return short({ eventDayId: id });
      undo.push(() => tx.$executeRaw`UPDATE "EventDayTicketCount" SET "soldCount" = "soldCount" - ${n} WHERE "eventDayId" = ${id}`);
    }
    return null;
  },

  // The hold becomes sales: the total doesn't change, so it always fits.
  // `attending`: a buyer whose own reply stops counting (their tickets do).
  sellHeld: (tx: Tx, eventId: string, lines: StockLine[], attending?: AttendingDelta) => move(tx, eventId, lines, 1, -1, attending),
  release: (tx: Tx, eventId: string, lines: StockLine[]) => move(tx, eventId, lines, 0, -1),
  // Voided tickets free their places.
  unsell: (tx: Tx, eventId: string, lines: StockLine[], attending?: AttendingDelta) => move(tx, eventId, lines, -1, 0, attending),
  // Only guests change.
  moveAttending: (tx: Tx, eventId: string, attending: AttendingDelta) => move(tx, eventId, [], 0, 0, attending),

  // What each of these days has sold, held and attending, from its row.
  countsByDay: async (dayIds: string[], db: Db = prisma): Promise<Map<string, DayCount>> => {
    if (dayIds.length === 0) return new Map();
    const rows = await db.eventDayTicketCount.findMany({ where: { eventDayId: { in: dayIds } } });
    return new Map(rows.map((r) => [r.eventDayId, { sold: r.soldCount, held: r.heldCount, attending: r.attendingCount }]));
  },

  // The same for days whose rows may not be made yet: makes them.
  countsOf: async (dayIds: string[]): Promise<Map<string, DayCount>> => {
    const counts = await ticketStockRepository.countsByDay(dayIds);
    if (counts.size === new Set(dayIds).size) return counts;
    await ticketStockRepository.ensureDayCounts(dayIds);
    return ticketStockRepository.countsByDay(dayIds);
  },

  // Recounts every row of a day not yet over whose numbers aren't the real
  // ones. Returns the days it corrected.
  healDayCounts: async (now: Date = new Date(), eventIds?: string[]): Promise<string[]> => {
    const rows = await prisma.eventDayTicketCount.findMany({
      where: { eventDay: { isArchived: false, date: { gte: new Date(now.getTime() - 2 * 86_400_000) }, ...(eventIds && { eventId: { in: eventIds } }) } },
    });
    const healed: string[] = [];
    for (const row of rows) {
      const real = (await eventDayRepository.countTicketsByDay([row.eventDayId], true)).get(row.eventDayId);
      const attending = (await eventDayRepository.countAttendingByDay([row.eventDayId])).get(row.eventDayId) ?? 0;
      if (!real || (real.sold === row.soldCount && real.held === row.heldCount && attending === row.attendingCount)) continue;
      // Usually only a sale between the two reads: decided under the lock.
      await prisma.$transaction((tx) => recountDay(tx, row.eventDayId));
      healed.push(row.eventDayId);
    }
    return healed;
  },
};
