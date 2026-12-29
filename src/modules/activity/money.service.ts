import { PlatformRole, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { centsToDecimalString } from '../../shared/payments/money.util.js';
import { isUniqueViolationOfIndex } from '../../shared/utils/prisma-error.util.js';
import { resolveCalendarScope } from '../event-calendar/event-calendar-access.util.js';
import { dateOnly } from '../event-calendar/event-calendar.service.js';
import { csvCell } from '../feedback/feedback-export.util.js';
import { moneyActivitiesWhere, type ActivityScope } from './activity-access.util.js';
import { recordActivityChange, type ActivityAuditAction } from './activity-audit.js';
import { readCategoryInput, readMoneyRange, readOwner } from './activity-budget-input.util.js';
import { activityBudgetRepository } from './activity-budget.repository.js';
import { categoryView } from './activity-budget.service.js';
import { compareCategories, groupEntries, moneyTotals, totalsByCategory } from './activity-budget-totals.util.js';
import { BUDGET_ERROR_CODES, type MoneyCategoryView, type MoneyFlags, type MoneySummary, type MoneyTotals } from './activity-budget.types.js';
import { invalid } from './activity-input.util.js';
import { ownerView, resolveCaller } from './activity.service.js';
import { ACTIVITY_ERROR_CODES, type ActivityActor } from './activity.types.js';

// ─────────────────────────────────────────
//  MONEY ACROSS ACTIVITIES (EG-84, Round 4): the summary, the export, and
//  the organisation's categories.
//
//  The summary and the export count the entries of every activity whose
//  money the caller sees (moneyActivitiesWhere), and nothing says what was
//  left out. A deleted activity's money is not counted until it is restored.
// ─────────────────────────────────────────

interface MoneyQuery {
  from?: unknown;
  to?: unknown;
  owner?: unknown;
}

const readEntries = async (scope: ActivityScope, query: MoneyQuery) => {
  const { from, to } = readMoneyRange(query);
  const owner = readOwner(query.owner);
  const activities: Prisma.ActivityWhereInput = { AND: [moneyActivitiesWhere(scope), ...(owner ? [owner] : [])] };
  return { from, to, entries: await activityBudgetRepository.findMoneyEntries(activities, from, to) };
};

const CSV_HEADER = ['Date', 'Activity', 'Category', 'Description', 'Paid to or by', 'Direction', 'Amount (ZAR)', 'VAT (ZAR)', 'Status', 'Proofs'];

const managesCategories = (scope: ActivityScope): boolean => scope.admin.kind === 'ALL' && scope.money === 'ADMIN';

// Whether there is any money for the caller to see: an admin's is all of
// what is theirs, entries or not; one who needs a grant, only with one that
// counts now (moneyActivitiesWhere, one query).
const seesAnyMoney = async (scope: ActivityScope): Promise<boolean> => {
  switch (scope.money) {
    case 'ADMIN':
      return scope.admin.kind === 'VENDORS' ? scope.admin.vendorSpaceIds.length > 0 : scope.admin.kind !== 'NONE';
    case 'WHEN_GRANTED':
      return activityBudgetRepository.hasMoneyActivity(moneyActivitiesWhere(scope));
    case 'NONE':
      return false;
  }
};

const categoryExists = () => new HttpError(409, 'There is already a category with that name.', BUDGET_ERROR_CODES.CATEGORY_EXISTS);

// The built-in names are taken too; the organisation's own are held by the
// index, so two saves at once can't both have one.
const assertNotBuiltInName = async (tx: Prisma.TransactionClient, tenantId: string, name: string): Promise<void> => {
  const builtIn = (await activityBudgetRepository.findCategories(tx, tenantId, false)).filter((c) => c.tenantId === null);
  if (builtIn.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw categoryExists();
};

type CategoryFields = { name: string; direction: MoneyCategoryView['direction']; isArchived: boolean };

const changeCategories = async (
  actor: ActivityActor,
  apply: (tx: Prisma.TransactionClient, scope: ActivityScope, audit: (action: ActivityAuditAction, before: unknown, after: unknown) => Promise<void>) => Promise<MoneyCategoryView>
): Promise<MoneyCategoryView> => {
  const { scope } = await resolveCaller(actor);
  if (!managesCategories(scope)) {
    throw new HttpError(403, "Only your organisation's admins can change its categories.", ACTIVITY_ERROR_CODES.NOT_ALLOWED);
  }
  try {
    return await prisma.$transaction((tx) =>
      apply(tx, scope, (action, before, after) =>
        recordActivityChange(tx, { tenantId: scope.tenantId, activityId: null, actorUserId: actor.userId, action, before, after })
      )
    );
  } catch (err) {
    if (isUniqueViolationOfIndex(err, 'MoneyCategory_tenantId_name_live_key')) throw categoryExists();
    throw err;
  }
};

const changeCategory = (id: string, actor: ActivityActor, action: ActivityAuditAction, next: (before: CategoryFields) => CategoryFields) =>
  changeCategories(actor, async (tx, scope, audit) => {
    await activityBudgetRepository.lockCategory(tx, id);
    const row = await activityBudgetRepository.findCategory(tx, scope.tenantId, id);
    if (!row) throw new HttpError(404, 'Category not found');
    if (row.tenantId === null) {
      throw new HttpError(403, "This category is built in, so it can't be changed. Add your own instead.", BUDGET_ERROR_CODES.CATEGORY_BUILT_IN);
    }
    const before: CategoryFields = { name: row.name, direction: row.direction, isArchived: row.isArchived };
    const after = next(before);
    if (JSON.stringify(before) === JSON.stringify(after)) return categoryView(row);
    if (!after.isArchived) await assertNotBuiltInName(tx, scope.tenantId, after.name);
    const saved = await activityBudgetRepository.updateCategory(tx, id, after);
    await audit(action, { categoryId: id, ...before }, { categoryId: id, ...after });
    return categoryView(saved);
  });

export const moneyService = {
  // Behind the plan and the calendar switch, which the caller has asked.
  canSeeAny: seesAnyMoney,

  // The summary's `totals` alone, worked out by the database (EG-87).
  getTotals: async (scope: ActivityScope, from: Date, to: Date): Promise<MoneyTotals> =>
    moneyTotals(await activityBudgetRepository.sumMoney(moneyActivitiesWhere(scope), from, to)),

  // GET /api/tenants/me's `money`: never a refusal, false instead.
  // planAllows: eventCalendarEnabled as /me's planSettings has it, absent
  // while the eventCalendar feature is off. A super admin's is false (Levy):
  // the flags are for the organisation's own people.
  getFlags: async (user: { id: string; role: PlatformRole; tenantId: string }, planAllows: boolean): Promise<MoneyFlags> => {
    if (!planAllows || user.role === PlatformRole.SUPER_ADMIN) return { canSeeAny: false, canManageCategories: false };
    const { activities: scope } = await resolveCalendarScope(user.role, user.tenantId, user.id);
    return { canSeeAny: await seesAnyMoney(scope), canManageCategories: managesCategories(scope) };
  },

  // GET /api/money/summary?from&to&owner=
  getSummary: async (actor: ActivityActor, query: MoneyQuery): Promise<MoneySummary> => {
    const { scope, organisationName } = await resolveCaller(actor);
    const { from, to, entries } = await readEntries(scope, query);
    const owners = await activityBudgetRepository.findOwners(moneyActivitiesWhere(scope));
    return {
      from: dateOnly(from),
      to: dateOnly(to),
      currency: 'ZAR',
      // The organisation first, then vendors by name.
      owners: owners
        .sort((a, b) => Number(a !== null) - Number(b !== null) || (a?.name ?? '').localeCompare(b?.name ?? ''))
        .map((vendor) => ownerView(organisationName, vendor)),
      totals: moneyTotals(entries),
      byMonth: [...groupEntries(entries, (e) => dateOnly(e.date).slice(0, 7))].map(([month, group]) => ({ month, totals: moneyTotals(group) })),
      byCategory: totalsByCategory(entries),
      byActivity: [...groupEntries(entries, (e) => e.activity.id).values()]
        .map((group) => ({
          activityId: group[0].activity.id,
          title: group[0].activity.title,
          owner: ownerView(organisationName, group[0].activity.vendorSpace),
          totals: moneyTotals(group),
        }))
        .sort((a, b) => a.title.localeCompare(b.title) || a.activityId.localeCompare(b.activityId)),
    };
  },

  // GET /api/money/export?from&to&owner=: one row an entry, in rands. csvCell
  // keeps a spreadsheet from running what someone typed as a formula.
  exportCsv: async (actor: ActivityActor, query: MoneyQuery): Promise<{ fileName: string; csv: string }> => {
    const { scope } = await resolveCaller(actor);
    const { from, to, entries } = await readEntries(scope, query);
    const rows = entries.map((e) => [
      dateOnly(e.date),
      e.activity.title,
      e.category.name,
      e.description,
      e.counterpartySpace?.name ?? e.counterpartyName,
      e.direction === 'IN' ? 'In' : 'Out',
      centsToDecimalString(e.amountCents),
      e.vatCents === null ? null : centsToDecimalString(e.vatCents),
      e.status === 'PAID' ? 'Paid' : 'Planned',
      e._count.proofs,
    ]);
    return {
      fileName: `e-velope-finances-${dateOnly(from)}-to-${dateOnly(to)}.csv`,
      // The byte order mark lets Excel read accents (Décor).
      csv: '\uFEFF' + [CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    };
  },

  // GET /api/money/categories: for whoever sees some activity's money; the
  // archived ones only for whoever may restore them.
  getCategories: async (actor: ActivityActor): Promise<{ canManage: boolean; categories: MoneyCategoryView[] }> => {
    const { scope } = await resolveCaller(actor);
    const canManage = managesCategories(scope);
    if (!canManage && !(await activityBudgetRepository.hasMoneyActivity(moneyActivitiesWhere(scope)))) {
      throw new HttpError(403, "You can't see any activity's money.", ACTIVITY_ERROR_CODES.MONEY_NOT_ALLOWED);
    }
    const categories = await activityBudgetRepository.findCategories(prisma, scope.tenantId, canManage);
    return { canManage, categories: categories.sort(compareCategories).map(categoryView) };
  },

  // POST /api/money/categories { name, direction? }
  createCategory: (actor: ActivityActor, body: unknown): Promise<MoneyCategoryView> =>
    changeCategories(actor, async (tx, scope, audit) => {
      const { name, direction = null } = readCategoryInput(body);
      if (!name) throw invalid('A category needs a name.');
      await assertNotBuiltInName(tx, scope.tenantId, name);
      const row = await activityBudgetRepository.createCategory(tx, { tenantId: scope.tenantId, name, direction });
      await audit('MONEY_CATEGORY_CREATED', null, { categoryId: row.id, name, direction });
      return categoryView(row);
    }),

  // PUT /api/money/categories/:id { name?, direction? }: its entries follow.
  updateCategory: (id: string, actor: ActivityActor, body: unknown) =>
    changeCategory(id, actor, 'MONEY_CATEGORY_UPDATED', (before) => ({ ...before, ...readCategoryInput(body) })),

  // DELETE /api/money/categories/:id: no longer offered; entries that have
  // it keep it. And POST .../restore.
  archiveCategory: (id: string, actor: ActivityActor) =>
    changeCategory(id, actor, 'MONEY_CATEGORY_ARCHIVED', (before) => ({ ...before, isArchived: true })),
  restoreCategory: (id: string, actor: ActivityActor) =>
    changeCategory(id, actor, 'MONEY_CATEGORY_RESTORED', (before) => ({ ...before, isArchived: false })),
};
