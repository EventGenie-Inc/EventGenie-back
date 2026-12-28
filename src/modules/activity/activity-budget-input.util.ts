import { type MoneyDirection, type MoneyEntryStatus } from '@prisma/client';
import { readDateOnly } from '../event-calendar/event-calendar.service.js';
import { invalid, optionalId, optionalText, readBody } from './activity-input.util.js';
import { BUDGET_LIMITS, MONEY_MAX_RANGE_DAYS } from './activity-budget.types.js';

// ─────────────────────────────────────────
//  What a request about money may say. Every refusal is a 422
//  ACTIVITY_INVALID in words for the person filling in the form.
// ─────────────────────────────────────────

export type Counterparty = { vendorSpaceId: string } | { name: string };

export interface BudgetEntryInput {
  direction?: MoneyDirection;
  status?: MoneyEntryStatus;
  categoryId?: string;
  description?: string;
  amountCents?: number;
  vatCents?: number | null;
  date?: Date;
  counterparty?: Counterparty | null;
  todoId?: string | null;
}

// Whole cents. A number with a fraction is refused, never rounded: it is
// most likely rands.
const readCents = (value: unknown, what: string, min: number): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw invalid(`${what} must be ${min > 0 ? 'more than zero' : 'zero or more'}, in whole cents.`);
  }
  if (value > BUDGET_LIMITS.amount) throw invalid(`${what} can be at most R20 000 000.`);
  return value;
};

const readDirection = (value: unknown): MoneyDirection => {
  if (value === 'IN' || value === 'OUT') return value;
  throw invalid('Say whether this is money in or money out.');
};

const readDate = (value: unknown, message: string): Date => {
  const date = readDateOnly(value);
  if (!date || date.getUTCFullYear() < 2000 || date.getUTCFullYear() > 2100) throw invalid(message);
  return date;
};

const readCounterparty = (value: unknown): Counterparty | null => {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid("Who it was paid to or by isn't valid.");
  const { vendorSpaceId = null, name = null } = value as Record<string, unknown>;
  const id = optionalId(vendorSpaceId, 'The vendor');
  if (id) return { vendorSpaceId: id };
  const text = optionalText(name, 'The name', BUDGET_LIMITS.counterpartyName);
  return text ? { name: text } : null;
};

export const readPlannedTotal = (raw: unknown): number | null => {
  const value = readBody(raw)['plannedTotal'];
  return value === null ? null : readCents(value, 'The planned total', 0);
};

// Only what was sent: a field left out isn't in the result.
export const readBudgetEntryInput = (raw: unknown): BudgetEntryInput => {
  const body = readBody(raw);
  const input: BudgetEntryInput = {};
  if (body['direction'] !== undefined) input.direction = readDirection(body['direction']);
  if (body['status'] !== undefined) {
    if (body['status'] !== 'PLANNED' && body['status'] !== 'PAID') throw invalid('Say whether this is planned or paid.');
    input.status = body['status'];
  }
  if (body['categoryId'] !== undefined) {
    const id = optionalId(body['categoryId'], 'The category');
    if (!id) throw invalid('Choose a category.');
    input.categoryId = id;
  }
  if (body['description'] !== undefined) {
    const description = optionalText(body['description'], 'The description', BUDGET_LIMITS.description);
    if (!description) throw invalid('Say what this is for.');
    input.description = description;
  }
  if (body['amount'] !== undefined) input.amountCents = readCents(body['amount'], 'The amount', 1);
  if (body['vat'] !== undefined) input.vatCents = body['vat'] === null ? null : readCents(body['vat'], 'The VAT', 0);
  if (body['date'] !== undefined) input.date = readDate(body['date'], 'Give a real date, as YYYY-MM-DD.');
  if (body['counterparty'] !== undefined) input.counterparty = readCounterparty(body['counterparty']);
  if (body['todoId'] !== undefined) input.todoId = optionalId(body['todoId'], 'The to-do');
  return input;
};

export const assertVatWithin = (amountCents: number, vatCents: number | null): void => {
  if (vatCents !== null && vatCents > amountCents) throw invalid("The VAT can't be more than the amount it is part of.");
};

export const requireWholeEntry = (input: BudgetEntryInput) => {
  const { direction, status, categoryId, description, amountCents, date } = input;
  if (!direction) throw invalid('Say whether this is money in or money out.');
  if (!status) throw invalid('Say whether this is planned or paid.');
  if (!categoryId) throw invalid('Choose a category.');
  if (!description) throw invalid('Say what this is for.');
  if (amountCents === undefined) throw invalid('Give an amount.');
  if (!date) throw invalid('Give a date.');
  return { direction, status, categoryId, description, amountCents, date, vatCents: input.vatCents ?? null, todoId: input.todoId ?? null };
};

export const readCategoryInput = (raw: unknown): { name?: string; direction?: MoneyDirection | null } => {
  const body = readBody(raw);
  const input: { name?: string; direction?: MoneyDirection | null } = {};
  if (body['name'] !== undefined) {
    const name = optionalText(body['name'], 'The name', BUDGET_LIMITS.categoryName);
    if (!name) throw invalid('A category needs a name.');
    input.name = name;
  }
  if (body['direction'] !== undefined) input.direction = body['direction'] === null ? null : readDirection(body['direction']);
  return input;
};

export const readMoneyRange = (query: { from?: unknown; to?: unknown }): { from: Date; to: Date } => {
  const message = 'Choose the dates as from and to, each YYYY-MM-DD, with from no later than to.';
  const [from, to] = [readDate(query.from, message), readDate(query.to, message)];
  if (from > to) throw invalid(message);
  if ((to.getTime() - from.getTime()) / 86_400_000 + 1 > MONEY_MAX_RANGE_DAYS) throw invalid('Choose a range of at most ten years.');
  return { from, to };
};

// ORGANISATION, a vendor space's id, or nothing: every owner. An owner the
// caller doesn't see money of simply has none to show.
export const readOwner = (value: unknown): { vendorSpaceId: string | null } | null => {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid("That owner isn't valid.");
  return { vendorSpaceId: value === 'ORGANISATION' ? null : value };
};
