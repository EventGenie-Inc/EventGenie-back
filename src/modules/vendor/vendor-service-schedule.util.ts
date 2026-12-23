import { HttpError } from '../../shared/errors/http-error.js';
import { VENDOR_ERROR_CODES } from './vendor.types.js';

// ─────────────────────────────────────────
//  A SERVICE'S HOURS (Ticket 16, Round 8; Levy, 23 Dec)
//
//  VendorService.operatingSchedule: a list of { day, open, close }, e.g.
//  [{"day":"MONDAY","open":"08:00","close":"17:00"},
//   {"day":"FRIDAY","open":"08:00","close":"13:00"}].
//   - A day not in the list is closed; an empty list is closed every day.
//   - Open all day is 00:00 to 23:59.
//   - null: the vendor hasn't set hours.
//
//  On a service's create or edit (parseOperatingSchedule): at most 7
//  entries, each day once, MONDAY to SUNDAY exactly; open and close in
//  24-hour HH:MM from 00:00 to 23:59, open before close (so no hours past
//  midnight). Saved sorted Monday to Sunday, with only those three keys.
//  Anything else is a 422 (VENDOR_SCHEDULE_INVALID) saying what is wrong.
//
//  The old free-text operatingDays and operatingHours are not converted:
//  sent, they are ignored like any unknown key, and no response carries
//  them (OLD_SERVICE_HOURS, vendor.repository.ts).
// ─────────────────────────────────────────

export const SCHEDULE_DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];

export interface OperatingScheduleEntry {
  day: ScheduleDay;
  open: string;
  close: string;
}

export type OperatingSchedule = OperatingScheduleEntry[];

// 00:00 to 23:59, two digits each.
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const dayLabel = (day: ScheduleDay): string => day.charAt(0) + day.slice(1).toLowerCase();

const invalid = (message: string): HttpError => new HttpError(422, message, VENDOR_ERROR_CODES.SCHEDULE_INVALID);

const isScheduleDay = (value: unknown): value is ScheduleDay =>
  typeof value === 'string' && (SCHEDULE_DAYS as readonly string[]).includes(value);

// The field from a create or edit body: undefined when it wasn't sent (an
// edit keeps the saved hours; a create saves none), null to clear it, else
// the checked list, sorted Monday to Sunday.
export const parseOperatingSchedule = (value: unknown): OperatingSchedule | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value)) {
    throw invalid('operatingSchedule must be a list of days with opening and closing times, or null.');
  }
  if (value.length > SCHEDULE_DAYS.length) {
    throw invalid(`operatingSchedule can have at most ${SCHEDULE_DAYS.length} days, one for each day of the week.`);
  }

  const seen = new Set<ScheduleDay>();
  const entries = value.map((raw: unknown): OperatingScheduleEntry => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw invalid('Each day in operatingSchedule must be an object with day, open and close.');
    }
    const { day, open, close } = raw as Record<string, unknown>;
    if (!isScheduleDay(day)) {
      throw invalid(`Each day in operatingSchedule must be one of ${SCHEDULE_DAYS.join(', ')}.`);
    }
    if (seen.has(day)) throw invalid(`${dayLabel(day)} appears more than once in operatingSchedule.`);
    seen.add(day);
    for (const [name, time] of [['open', open], ['close', close]] as const) {
      if (typeof time !== 'string' || !TIME.test(time)) {
        throw invalid(`${dayLabel(day)}'s ${name} time must be a 24-hour time from 00:00 to 23:59, like 08:00.`);
      }
    }
    // Same-length HH:MM strings compare in time order.
    if ((open as string) >= (close as string)) {
      throw invalid(`${dayLabel(day)}'s opening time must be before its closing time.`);
    }
    return { day, open: open as string, close: close as string };
  });

  return entries.sort((a, b) => SCHEDULE_DAYS.indexOf(a.day) - SCHEDULE_DAYS.indexOf(b.day));
};
