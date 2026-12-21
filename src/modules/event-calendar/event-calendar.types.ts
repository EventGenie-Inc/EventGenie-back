import { type EventDayLocationType, type EventStatus } from '@prisma/client';

// ─────────────────────────────────────────
//  THE EVENTS CALENDAR (STEERING "Events calendar")
//
//  GET /api/events/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
//    → CalendarEvent[]: every event of the organisation the caller may see
//      (the events list's scope and assignment lock) with at least one live
//      day in the range, and only its days in the range.
// ─────────────────────────────────────────

export interface CalendarDay {
  id: string;
  // The date the organiser picked (EventDay.date), YYYY-MM-DD.
  date: string;
  // The wall clock as entered, HH:mm (the UTC parts of the stored literal
  // clock, STEERING "Dates"); null when the day has none.
  startTime: string | null;
  endTime: string | null;
  locationType: EventDayLocationType;
  // The venue's name on a VENUE day; null on an ONLINE day.
  venueName: string | null;
  // Its position among ALL the event's live days, from 1 (date, then start
  // time, then id), not only those in the range: "Day 3 of 5".
  dayNumber: number;
}

export interface CalendarEvent {
  id: string;
  name: string;
  // The effective status, exactly as the events list gives it: DRAFT,
  // PUBLISHED (live), COMPLETED (finished, derived), CANCELLED.
  status: EventStatus;
  // The whole event, whatever the range: its first and last live day's date
  // (YYYY-MM-DD) and how many live days it has. Archived days never count.
  firstDate: string;
  lastDate: string;
  totalDays: number;
  // Only the days in the range.
  days: CalendarDay[];
}

// The longest range one request may ask for, in days (both ends counted).
export const CALENDAR_MAX_RANGE_DAYS = 62;

export const EVENT_CALENDAR_ERROR_CODES = {
  // 403: the organisation's plan doesn't have eventCalendarEnabled.
  NOT_ON_PLAN: 'EVENT_CALENDAR_NOT_ON_PLAN',
  // 400: from or to missing, not a real YYYY-MM-DD date, or from after to.
  RANGE_INVALID: 'EVENT_CALENDAR_RANGE_INVALID',
  // 422: more than CALENDAR_MAX_RANGE_DAYS days.
  RANGE_TOO_LONG: 'EVENT_CALENDAR_RANGE_TOO_LONG',
  // 403: the caller belongs to no organisation (a super admin): the
  // calendar is one organisation's.
  NO_ORGANISATION: 'EVENT_CALENDAR_NO_ORGANISATION',
} as const;
