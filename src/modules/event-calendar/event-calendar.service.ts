import { type PlatformRole } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { launchUnavailableMessage, tierRefusalMessage } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { resolveCalendarScope } from './event-calendar-access.util.js';
import { resolveEffectiveStatus } from '../event/event-status.util.js';
import { eventCalendarRepository } from './event-calendar.repository.js';
import {
  CALENDAR_MAX_RANGE_DAYS,
  EVENT_CALENDAR_ERROR_CODES as CODES,
  type CalendarDay,
  type CalendarEvent,
} from './event-calendar.types.js';

// ─────────────────────────────────────────
//  THE EVENTS CALENDAR (STEERING "Events calendar")
//
//  - The plan setting eventCalendarEnabled, read from the ORGANISATION's
//    plan (resolveTenantPlan: its custom tier while current, else its
//    standard tier). Organisation-wide, so an Event Pass or a grant never
//    unlocks it (they only enter through resolveEventPlan). 403
//    EVENT_CALENDAR_NOT_ON_PLAN in the plan's own words.
//  - Who sees what: event-calendar-access.util.ts, by role (Ticket 23).
//    Admins and event admins: the events list's scope (the tenant, then
//    the assignment lock, so a locked team member sees only their assigned
//    events). Vendor admins: no events (an empty calendar, not a 403).
//    Archived events are left out, as from the list.
//  - Dates: a day is on the date the organiser picked (EventDay.date), and
//    its times are the wall clock as entered (STEERING "Dates": stored as a
//    literal UTC clock). Nothing is converted to or from South African
//    time: an event at 22:30 is at 22:30 on its own date.
//  - Status: the effective status, the same as the list's.
// ─────────────────────────────────────────

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const invalidRange = () =>
  new HttpError(400, 'Choose the dates to show as from and to, each YYYY-MM-DD, with from no later than to.', CODES.RANGE_INVALID);

// A real calendar date (2026-02-30 is refused: null), as UTC midnight: the
// value Prisma reads a @db.Date column as.
export const readDateOnly = (raw: unknown): Date | null => {
  const match = typeof raw === 'string' ? DATE_ONLY.exec(raw) : null;
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === raw ? date : null;
};

const parseDateOnly = (raw: unknown): Date => {
  const date = readDateOnly(raw);
  if (!date) throw invalidRange();
  return date;
};

export const parseCalendarRange = (fromRaw: unknown, toRaw: unknown, maxDays: number = CALENDAR_MAX_RANGE_DAYS): { from: Date; to: Date } => {
  const from = parseDateOnly(fromRaw);
  const to = parseDateOnly(toRaw);
  if (from > to) throw invalidRange();
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
  if (days > maxDays) {
    throw new HttpError(422, `The calendar shows at most ${maxDays} days at a time. Choose a shorter range.`, CODES.RANGE_TOO_LONG);
  }
  return { from, to };
};

export const dateOnly = (date: Date): string => date.toISOString().slice(0, 10);
export const wallClock = (time: Date | null): string | null => (time ? time.toISOString().slice(11, 16) : null);

// THE CALENDAR'S PLAN CHECK, for the events calendar and everything about
// activities (EG-84): the caller's organisation, when its plan has
// eventCalendarEnabled.
export const requireCalendarPlan = async (tenantId: string | null) => {
  if (!tenantId) {
    throw new HttpError(403, 'The calendar shows one organisation\'s events. Sign in as one of its members.', CODES.NO_ORGANISATION);
  }
  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Organisation not found');

  const plan = await resolveTenantPlan(tenant);
  if (!plan.values.eventCalendarEnabled) {
    throw new HttpError(
      403,
      tierRefusalMessage(
        `The ${plan.name} plan doesn't include the events calendar. Upgrade your plan to see all your events on a calendar.`,
        launchUnavailableMessage('The events calendar'),
        plan
      ),
      CODES.NOT_ON_PLAN
    );
  }
  return tenant;
};

export const eventCalendarService = {
  // GET /api/events/calendar?from&to
  getRange: async (
    requestingRole: PlatformRole,
    organisationId: string | null,
    userId: string,
    query: { from?: unknown; to?: unknown }
  ): Promise<CalendarEvent[]> => {
    const { id: tenantId } = await requireCalendarPlan(organisationId);

    const { from, to } = parseCalendarRange(query.from, query.to);

    // Who sees what, by role (event-calendar-access.util.ts). A vendor admin
    // sees no events: nothing is read.
    const { events: scope } = await resolveCalendarScope(requestingRole, tenantId, userId);
    if (scope.kind === 'NONE') return [];
    const events = await eventCalendarRepository.findInRange(scope.tenantId, from, to, scope.eventIds);

    // eventDays are ALL the event's live days, in order (the repository), so
    // the whole event's span and each day's number come from the same read:
    // numbered first, then cut to the range.
    return events
      .map((event): CalendarEvent => ({
        id: event.id,
        name: event.name,
        status: resolveEffectiveStatus(event),
        firstDate: dateOnly(event.eventDays[0]!.date),
        lastDate: dateOnly(event.eventDays[event.eventDays.length - 1]!.date),
        totalDays: event.eventDays.length,
        days: event.eventDays
          .map((day, index) => ({ day, dayNumber: index + 1 }))
          .filter(({ day }) => day.date >= from && day.date <= to)
          .map(({ day, dayNumber }): CalendarDay => {
            const locationType = day.locationType ?? 'VENUE';
            return {
              id: day.id,
              date: dateOnly(day.date),
              startTime: wallClock(day.startTime),
              endTime: wallClock(day.endTime),
              locationType,
              venueName: locationType === 'VENUE' ? day.location : null,
              dayNumber,
            };
          }),
      }))
      .sort((a, b) => {
        const [x, y] = [a.days[0]!, b.days[0]!];
        return (
          x.date.localeCompare(y.date) ||
          (x.startTime ?? '').localeCompare(y.startTime ?? '') ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id)
        );
      });
  },
};
