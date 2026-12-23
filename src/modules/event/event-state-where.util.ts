import { type Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  AN EVENT'S STATE, AS A QUERY
//
//  One rule for both lists that filter events by state on the server: the
//  super admin console (admin-console.repository.ts, DRAFT, LIVE, FINISHED,
//  CANCELLED, ARCHIVED) and the organisation's own list (GET /api/events,
//  Ticket 16, Round 1: event-list-state.util.ts). The effective status is
//  resolveEffectiveStatus's (event-status.util.ts): a published event is
//  finished once all of its live days have ended, live while one hasn't or
//  it has none. ARCHIVED is any deleted event; the others are live (not
//  archived) events.
// ─────────────────────────────────────────

export type EventStateFilter = 'DRAFT' | 'LIVE' | 'FINISHED' | 'CANCELLED' | 'ARCHIVED';

export const utcMidnight = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// A live day that hasn't ended: its endTime still ahead, or with none, its
// date today or later. event-status.util.ts's rule (a day without an
// endTime ends at the end of its UTC date), as a query. Also the public
// website's "upcoming" (Ticket 18, Round 2: public-events.service.ts).
export const unfinishedDay = (now: Date): Prisma.EventDayWhereInput => ({
  isArchived: false,
  OR: [{ endTime: { gte: now } }, { endTime: null, date: { gte: utcMidnight(now) } }],
});

export const eventStateWhere = (state: EventStateFilter, now: Date): Prisma.EventWhereInput => {
  switch (state) {
    case 'ARCHIVED':
      return { isArchived: true };
    case 'DRAFT':
      return { isArchived: false, status: 'DRAFT' };
    case 'CANCELLED':
      return { isArchived: false, status: 'CANCELLED' };
    case 'LIVE':
      return {
        isArchived: false,
        status: 'PUBLISHED',
        OR: [{ eventDays: { none: { isArchived: false } } }, { eventDays: { some: unfinishedDay(now) } }],
      };
    case 'FINISHED':
      return { isArchived: false, status: 'PUBLISHED', eventDays: { some: { isArchived: false }, none: unfinishedDay(now) } };
  }
};
