import { ActivityStatus } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { readDateOnly } from '../event-calendar/event-calendar.service.js';
import { type ActivityDayWrite } from './activity.repository.js';
import { ACTIVITY_COLORS, ACTIVITY_ERROR_CODES, ACTIVITY_LIMITS, type ActivityColor } from './activity.types.js';

// ─────────────────────────────────────────
//  What a request about an activity may say. Every refusal is a 422
//  ACTIVITY_INVALID in words for the person filling in the form.
// ─────────────────────────────────────────

export interface ActivityInput {
  title?: string;
  description?: string | null;
  location?: string | null;
  color?: ActivityColor | null;
  vendorSpaceId?: string | null;
  linkedEventId?: string | null;
  days?: ActivityDayWrite[];
}

export const invalid = (message: string) => new HttpError(422, message, ACTIVITY_ERROR_CODES.INVALID);

export const readBody = (body: unknown): Record<string, unknown> => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid('Send the activity as an object.');
  return body as Record<string, unknown>;
};

// Trimmed; blank and null both mean none.
export const optionalText = (value: unknown, what: string, max: number): string | null => {
  if (value === null) return null;
  if (typeof value !== 'string') throw invalid(`${what} must be text.`);
  const text = value.trim();
  if (text.length > max) throw invalid(`${what} can be at most ${max} characters.`);
  return text || null;
};

export const optionalId = (value: unknown, what: string): string | null => {
  if (value === null) return null;
  if (typeof value !== 'string' || !value) throw invalid(`${what} isn't valid.`);
  return value;
};

export const readRoleNote = (value: unknown): string | null =>
  value === undefined ? null : optionalText(value, 'The role note', ACTIVITY_LIMITS.roleNote);

// The words of a search; anything but text is no search.
export const readSearch = (value: unknown): string[] =>
  typeof value === 'string' ? value.slice(0, ACTIVITY_LIMITS.search).split(/\s+/).filter(Boolean) : [];

export const readStatus = (value: unknown): ActivityStatus => {
  if (typeof value === 'string' && Object.hasOwn(ActivityStatus, value)) return value as ActivityStatus;
  throw invalid('Choose a status: planned, done or cancelled.');
};

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

// "HH:mm" on a date, as the literal UTC clock every event time is stored as
// (STEERING "Dates"): South African time as entered, never converted. A
// value with a zone or a date in it isn't HH:mm, so it is refused rather
// than moved.
export const readTime = (value: unknown, date: Date): Date | null => {
  const match = typeof value === 'string' ? TIME.exec(value) : null;
  return match ? new Date(date.getTime() + (Number(match[1]) * 60 + Number(match[2])) * 60_000) : null;
};

// A real date an activity can be on, as YYYY-MM-DD; else null.
export const readActivityDate = (value: unknown): Date | null => {
  const date = readDateOnly(value);
  return date && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100 ? date : null;
};

const readDay = (raw: unknown): ActivityDayWrite => {
  if (typeof raw !== 'object' || raw === null) throw invalid('Each day needs a date.');
  const day = raw as Record<string, unknown>;
  const date = readActivityDate(day['date']);
  if (!date) throw invalid('Each day needs a real date, as YYYY-MM-DD.');
  const hasTimes = (day['startTime'] ?? null) !== null || (day['endTime'] ?? null) !== null;
  if (day['allDay'] === true) {
    if (hasTimes) throw invalid(`${day['date'] as string} is all day, so it can't have times.`);
    return { date, allDay: true, startTime: null, endTime: null };
  }
  const startTime = readTime(day['startTime'], date);
  const endTime = readTime(day['endTime'], day['endsNextDay'] === true ? new Date(date.getTime() + DAY_MS) : date);
  if (!startTime || !endTime) throw invalid(`Give ${day['date'] as string} a start and an end time (HH:mm), or make it all day.`);
  if (endTime <= startTime) throw invalid(`The end time on ${day['date'] as string} must be after its start time, or on the next day.`);
  if (endTime.getTime() - startTime.getTime() > DAY_MS) throw invalid(`${day['date'] as string} can't run for more than 24 hours. Add another day instead.`);
  return { date, allDay: false, startTime, endTime };
};

const readDays = (value: unknown): ActivityDayWrite[] => {
  if (!Array.isArray(value) || value.length === 0) throw invalid('An activity needs at least one day.');
  if (value.length > ACTIVITY_LIMITS.days) throw invalid(`An activity can have at most ${ACTIVITY_LIMITS.days} days.`);
  const days = value.map(readDay).sort((a, b) => a.date.getTime() - b.date.getTime());
  if (new Set(days.map((day) => day.date.getTime())).size < days.length) throw invalid('Each date can be on an activity once.');
  return days;
};

// Only what was sent: a field left out isn't in the result.
export const readActivityInput = (raw: unknown): ActivityInput => {
  const body = readBody(raw);
  const input: ActivityInput = {};
  if (body['title'] !== undefined) {
    const title = optionalText(body['title'], 'The title', ACTIVITY_LIMITS.title);
    if (!title) throw invalid('An activity needs a title.');
    input.title = title;
  }
  if (body['description'] !== undefined) input.description = optionalText(body['description'], 'The description', ACTIVITY_LIMITS.description);
  if (body['location'] !== undefined) input.location = optionalText(body['location'], 'The location', ACTIVITY_LIMITS.location);
  if (body['color'] !== undefined) {
    if (body['color'] !== null && !(ACTIVITY_COLORS as readonly unknown[]).includes(body['color'])) throw invalid("That colour isn't one an activity can have.");
    input.color = body['color'] as ActivityColor | null;
  }
  if (body['vendorSpaceId'] !== undefined) input.vendorSpaceId = optionalId(body['vendorSpaceId'], 'The vendor');
  if (body['linkedEventId'] !== undefined) input.linkedEventId = optionalId(body['linkedEventId'], 'The event');
  if (body['days'] !== undefined) input.days = readDays(body['days']);
  return input;
};

export const requireTitleAndDays = (input: ActivityInput): { title: string; days: ActivityDayWrite[] } => {
  if (!input.title) throw invalid('An activity needs a title.');
  if (!input.days) throw invalid('An activity needs at least one day.');
  return { title: input.title, days: input.days };
};
