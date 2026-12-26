import { HttpError } from '../../shared/errors/http-error.js';
import { sastDay } from '../../shared/utils/sast-date.util.js';
import { ANALYTICS_ERROR_CODES as CODES, type DayRange } from './analytics.types.js';

export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const dayToDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
export const dateToDay = (date: Date): string => date.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dateToDay(new Date(dayToDate(day).getTime() + n * DAY_MS));

const parseDay = (field: string, raw: unknown): string | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date = dayToDate(raw);
    // A real date: 2026-02-30 reads back as another day, or as none.
    if (!Number.isNaN(date.getTime()) && dateToDay(date) === raw) return raw;
  }
  throw new HttpError(400, `${field} must be a date (YYYY-MM-DD).`, CODES.RANGE_INVALID);
};

// from and to: South African days, both included. Left out: up to today,
// and the DEFAULT_RANGE_DAYS that end on `to`.
export const parseDayRange = (query: Record<string, unknown>, now: Date = new Date()): DayRange => {
  const to = parseDay('to', query['to']) ?? sastDay(now);
  const from = parseDay('from', query['from']) ?? addDays(to, 1 - DEFAULT_RANGE_DAYS);
  if (from > to) throw new HttpError(400, 'from must be no later than to.', CODES.RANGE_INVALID);
  if (addDays(from, MAX_RANGE_DAYS - 1) < to) {
    throw new HttpError(422, `Choose at most ${MAX_RANGE_DAYS} days at a time.`, CODES.RANGE_TOO_LONG);
  }
  return { from, to };
};

export const daysOf = ({ from, to }: DayRange): string[] => {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
};
