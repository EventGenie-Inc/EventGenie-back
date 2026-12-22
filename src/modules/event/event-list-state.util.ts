import { type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { eventStateWhere } from './event-state-where.util.js';

// ─────────────────────────────────────────
//  THE ORGANISATION'S EVENT LIST, BY STATE (Ticket 16, Round 1: the filter
//  pill, ACTIVE by default)
//
//  GET /api/events?state=
//    ACTIVE     not archived: every draft, live, finished and cancelled
//               event (the list as it always was; the default)
//    DRAFT, PUBLISHED, COMPLETED, CANCELLED
//               not archived, by the status each event in the list shows
//               (withEffectiveStatus: COMPLETED once its last day has ended)
//    ARCHIVED   archived (the older ?archived=true)
//    ALL        everything
//
//  The statuses are the ones the list's own events carry, so a pill can
//  filter on exactly what a card shows. The console's names for the same
//  rule are LIVE and FINISHED (event-state-where.util.ts).
// ─────────────────────────────────────────

export const EVENT_LIST_STATES = ['ACTIVE', 'DRAFT', 'PUBLISHED', 'COMPLETED', 'CANCELLED', 'ARCHIVED', 'ALL'] as const;
export type EventListState = (typeof EVENT_LIST_STATES)[number];

export const eventListStateWhere = (state: EventListState, now: Date): Prisma.EventWhereInput => {
  switch (state) {
    case 'ACTIVE':
      return { isArchived: false };
    case 'ALL':
      return {};
    case 'PUBLISHED':
      return eventStateWhere('LIVE', now);
    case 'COMPLETED':
      return eventStateWhere('FINISHED', now);
    default:
      return eventStateWhere(state, now);
  }
};

// From the query: ?state= (any case), or the older ?archived=true|false
// (true: ARCHIVED). Both at once, or an unknown value: 400.
export const parseEventListState = (query: Record<string, unknown>): EventListState => {
  const rawState = query['state'];
  const rawArchived = query['archived'];
  if (rawState !== undefined) {
    if (rawArchived !== undefined) throw new HttpError(400, 'Send state or archived, not both.');
    const state = typeof rawState === 'string' ? rawState.trim().toUpperCase() : '';
    if (!(EVENT_LIST_STATES as readonly string[]).includes(state)) {
      throw new HttpError(400, `state must be one of ${EVENT_LIST_STATES.join(', ')}.`);
    }
    return state as EventListState;
  }
  if (rawArchived === undefined || rawArchived === 'false') return 'ACTIVE';
  if (rawArchived === 'true') return 'ARCHIVED';
  throw new HttpError(400, 'archived must be true or false.');
};
