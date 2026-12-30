import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { eventDayRepository } from '../event-day/event-day.repository.js';
import { dayPlacesLeft } from '../event-day/day-capacity.util.js';
import { ticketStockRepository, type DayCount, type StockLine } from '../ticket-order/ticket-stock.repository.js';
import { TICKET_ORDER_CODES } from '../ticket-order/ticket-order.types.js';

type Db = Prisma.TransactionClient | typeof prisma;

// ─────────────────────────────────────────
//  TICKET SALES STOP AT A DAY'S CAPACITY (STEERING "Venue", "Ticket sales")
//
//  A buyer pays for a place, so they can't be sold one that doesn't exist.
//  Every day a ticket admits (every live day of its event, or the chosen
//  ones) with a capacity: sold + held + attending guests + this order's
//  tickets admitting it must stay within it (day-capacity.util.ts's
//  CHECKOUT count). A day with no capacity, and every online day (never
//  one), has no limit. Guests are never refused: they only make the day
//  fuller for ticket buyers. Tickets never count towards the plan's guest
//  limit.
//
//  ATOMIC, without a lock on the day (EG-80): each day keeps a counter of
//  the tickets it has sold and held (ticket-stock.repository.ts), and an
//  order takes its places with one conditional UPDATE. assertStock reads the
//  same numbers first, without locking, only to refuse in words the buyer
//  can use; the UPDATE is what decides.
//
//  A payment after its hold was given back gets its tickets if they still
//  fit, by the same UPDATE; otherwise it is to be refunded
//  (ticket-order-confirm.service.ts).
// ─────────────────────────────────────────

const TICKET_ORDER_DAY_FULL = TICKET_ORDER_CODES.DAY_FULL;

// What a ticket (a type, or an order item's snapshot) admits.
export interface AdmittingLine {
  admitsAllDays: boolean;
  admittedDayIds: string[];
  quantity: number;
}

const admitted = (line: Omit<AdmittingLine, 'quantity'>, liveDayIds: string[]): string[] =>
  line.admitsAllDays ? liveDayIds : line.admittedDayIds.filter((id) => liveDayIds.includes(id));

// How many of this order's tickets admit each live day.
const needByDay = (lines: AdmittingLine[], liveDayIds: string[]): Map<string, number> => {
  const need = new Map<string, number>();
  for (const line of lines) for (const id of admitted(line, liveDayIds)) need.set(id, (need.get(id) ?? 0) + line.quantity);
  return need;
};

export type CappedDay = Awaited<ReturnType<typeof eventDayRepository.findCappedDays>>[number];

// The days with a capacity these tickets admit, of the event's live days:
// the only ones that can refuse.
export const cappedDaysOf = <D extends CappedDay>(lines: AdmittingLine[], liveDays: D[]): D[] => {
  const need = needByDay(lines, liveDays.map((d) => d.id));
  return liveDays.filter((d) => d.capacity !== null && need.has(d.id));
};

const takenOf = (count: DayCount | undefined): number => (count ? count.sold + count.held + count.attending : 0);

export interface DayShortfall {
  eventDayId: string;
  dayLabel: string;
  remaining: number;
}

export const dayFullMessage = (label: string, remaining: number): string =>
  remaining === 0
    ? `${label} is sold out.`
    : `Only ${remaining} ${remaining === 1 ? 'place is' : 'places are'} left on ${label}.`;

// Whether these numbers have room for the order: a look before the
// transaction, which then skips assertStock (EG-80, Round 3). Only a look:
// the UPDATE decides, and an order it refuses starts again with assertStock.
export const looksInStock = (
  lines: StockLine[],
  types: { id: string; totalQuantity: number | null; soldCount: number; heldCount: number }[],
  days: CappedDay[],
  counts: Map<string, DayCount>,
  liveDayIds: string[]
): boolean => {
  const need = needByDay(lines, liveDayIds);
  return (
    lines.every((line) => types.some((t) => t.id === line.ticketTypeId && t.totalQuantity !== null && t.soldCount + t.heldCount + line.quantity <= t.totalQuantity)) &&
    days.every((d) => takenOf(counts.get(d.id)) + (need.get(d.id) ?? 0) <= d.capacity!)
  );
};

// Refuses an order the stock can't take now: a type with too few left
// (worded by `refuseType`), then a day with no room (409 DAY_FULL; several
// days short, the first by date is named and every one is in details.days).
// Nothing of the order itself may be held yet. `days` have their counter
// rows (ensureDayCounts).
export const assertStock = async (
  tx: Db,
  lines: StockLine[],
  days: CappedDay[],
  liveDayIds: string[],
  refuseType: (ticketTypeId: string, remaining: number) => HttpError
): Promise<void> => {
  const types = await tx.ticket.findMany({
    where: { id: { in: lines.map((l) => l.ticketTypeId) } },
    select: { id: true, soldCount: true, heldCount: true, totalQuantity: true, status: true, isArchived: true },
  });
  for (const line of lines) {
    const type = types.find((t) => t.id === line.ticketTypeId);
    const onSale = type && type.totalQuantity !== null && type.status === 'ACTIVE' && !type.isArchived;
    const remaining = onSale ? Math.max(0, type.totalQuantity! - type.soldCount - type.heldCount) : 0;
    if (line.quantity > remaining) throw refuseType(line.ticketTypeId, remaining);
  }
  const ids = days.map((d) => d.id);
  const counts = await ticketStockRepository.countsByDay(ids, tx);
  const need = needByDay(lines, liveDayIds);
  const taken = (id: string): number => takenOf(counts.get(id));
  const short = days
    .filter((d) => taken(d.id) + (need.get(d.id) ?? 0) > d.capacity!)
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.id.localeCompare(b.id))
    .map((d): DayShortfall => ({ eventDayId: d.id, dayLabel: d.label, remaining: dayPlacesLeft(d.capacity!, taken(d.id)) }));
  const first = short[0];
  if (first) throw new HttpError(409, dayFullMessage(first.dayLabel, first.remaining), TICKET_ORDER_DAY_FULL, { ...first, days: short });
};

// Places left for ticket sales on each of these days that has a capacity,
// from its counter row, made first if it has none. Days with no capacity
// (and online days) are left out: no limit. For the public page.
export const placesLeftByDay = async (eventDayIds: string[]): Promise<Map<string, number>> => {
  const days = await eventDayRepository.findCappedDays([...new Set(eventDayIds)]);
  if (days.length === 0) return new Map();
  const ids = days.map((d) => d.id);
  const counts = await ticketStockRepository.countsOf(ids);
  return new Map(days.map((d) => [d.id, dayPlacesLeft(d.capacity!, takenOf(counts.get(d.id)))]));
};

// The lowest of a type's own remaining (null = unlimited) and the places
// left on each day it admits. null when neither limits it.
export const effectiveRemaining = (
  ownRemaining: number | null,
  type: { admitsAllDays: boolean; admittedDayIds: string[] },
  liveDayIds: string[],
  placesLeft: Map<string, number>
): number | null => {
  let lowest = ownRemaining;
  for (const id of admitted(type, liveDayIds)) {
    const left = placesLeft.get(id);
    if (left !== undefined && (lowest === null || left < lowest)) lowest = left;
  }
  return lowest;
};
