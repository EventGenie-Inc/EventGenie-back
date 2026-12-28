import { type ActivityTodoStatus } from '@prisma/client';
import { invalid, optionalId, optionalText, readActivityDate, readBody, readTime } from './activity-input.util.js';
import { type TodoFields } from './activity-todo.repository.js';
import { TODO_LIMITS } from './activity-todo.types.js';
import { wallClock } from '../event-calendar/event-calendar.service.js';

// What a request about a to-do may say. Every refusal is a 422
// ACTIVITY_INVALID in words for the person filling in the form.

// The fields as they become: what is sent changes, the rest stays (`before`,
// null for a new one). A time stays on its date when the date moves, and
// goes with it when the date is taken away.
export const readTodoFields = (raw: unknown, before: TodoFields | null): TodoFields => {
  const body = readBody(raw);
  const title = body['title'] === undefined ? before?.title : optionalText(body['title'], 'The title', TODO_LIMITS.title);
  if (!title) throw invalid('A to-do needs a title.');

  let dueDate = before?.dueDate ?? null;
  if (body['dueDate'] !== undefined) {
    dueDate = body['dueDate'] === null ? null : readActivityDate(body['dueDate']);
    if (body['dueDate'] !== null && !dueDate) throw invalid('The due date must be a real date, as YYYY-MM-DD.');
  }
  const time = body['dueTime'] === undefined ? (dueDate && wallClock(before?.dueTime ?? null)) : body['dueTime'];
  if (time !== null && !dueDate) throw invalid('Give the to-do a due date to go with its time.');
  const dueTime = time === null ? null : readTime(time, dueDate!);
  if (time !== null && !dueTime) throw invalid('The due time must be a time, as HH:mm.');

  return {
    title,
    notes: body['notes'] === undefined ? (before?.notes ?? null) : optionalText(body['notes'], 'The notes', TODO_LIMITS.notes),
    assigneeUserId: body['assigneeUserId'] === undefined ? (before?.assigneeUserId ?? null) : optionalId(body['assigneeUserId'], 'The person'),
    dueDate,
    dueTime,
  };
};

// Whether the request names someone (rather than leaving who it is, or
// saying nobody).
export const namesAssignee = (raw: unknown): boolean => (readBody(raw)['assigneeUserId'] ?? null) !== null;

export const readTodoStatus = (value: unknown): ActivityTodoStatus => {
  if (value === 'OPEN' || value === 'DONE') return value;
  throw invalid('Choose a status: open or done.');
};

export const readTodoOrder = (raw: unknown): string[] => {
  const ids = readBody(raw)['todoIds'];
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw invalid('Send the to-dos in their new order, as a list.');
  return ids as string[];
};

// ?status=open|done (open when left out) &from&to, each its own.
export const readTodoQuery = (query: Record<string, unknown>): { status: ActivityTodoStatus; from: Date | null; to: Date | null } => {
  const status = query['status'] ?? 'open';
  if (status !== 'open' && status !== 'done') throw invalid('Choose which to-dos to show: open or done.');
  const date = (value: unknown): Date | null => {
    if (value === undefined) return null;
    const read = readActivityDate(value);
    if (!read) throw invalid('Give the dates to show as YYYY-MM-DD.');
    return read;
  };
  const [from, to] = [date(query['from']), date(query['to'])];
  if (from && to && from > to) throw invalid('The first date to show must be no later than the last.');
  return { status: status === 'open' ? 'OPEN' : 'DONE', from, to };
};
