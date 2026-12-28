import { type MoneyDirection, type MoneyEntryStatus } from '@prisma/client';
import { type MoneyTotals } from './activity-budget.types.js';

// The one place money is added up: a budget, its categories, the detail's
// summary and the organisation's all count the same way.
interface Countable {
  direction: MoneyDirection;
  status: MoneyEntryStatus;
  amountCents: number;
}

export const moneyTotals = (entries: readonly Countable[]): MoneyTotals => {
  const sum = (direction: MoneyDirection, status: MoneyEntryStatus) =>
    entries.reduce((total, e) => (e.direction === direction && e.status === status ? total + e.amountCents : total), 0);
  const side = (direction: MoneyDirection) => {
    const [planned, paid] = [sum(direction, 'PLANNED'), sum(direction, 'PAID')];
    return { planned, paid, total: planned + paid };
  };
  const [moneyIn, moneyOut] = [side('IN'), side('OUT')];
  return { in: moneyIn, out: moneyOut, balance: moneyIn.paid - moneyOut.paid, expectedBalance: moneyIn.total - moneyOut.total };
};

// The entries in groups by `keyOf`, in the order each key first appears.
export const groupEntries = <T>(entries: readonly T[], keyOf: (entry: T) => string): Map<string, [T, ...T[]]> => {
  const groups = new Map<string, [T, ...T[]]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
};

type CategoryRef = { id: string; name: string; sortOrder: number };
export const totalsByCategory = <T extends Countable & { category: CategoryRef }>(entries: readonly T[]) =>
  [...groupEntries(entries, (e) => e.category.id).values()]
    .sort(([a], [b]) => compareCategories(a.category, b.category))
    .map((group) => ({ category: { id: group[0].category.id, name: group[0].category.name }, totals: moneyTotals(group) }));

// The built-in ones in their own order, then the organisation's by name
// (theirs have sortOrder 0).
export const compareCategories = (a: CategoryRef, b: CategoryRef): number =>
  (a.sortOrder || Infinity) === (b.sortOrder || Infinity) ? a.name.localeCompare(b.name) || a.id.localeCompare(b.id) : (a.sortOrder || Infinity) - (b.sortOrder || Infinity);
