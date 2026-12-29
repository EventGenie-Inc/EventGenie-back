import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { moneyTotals } from './activity-budget-totals.util.js';
import { type ActivityBudgetSummary } from './activity-budget.types.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const CATEGORY = { select: { id: true, name: true, sortOrder: true } } as const;

const ENTRY_SELECT = {
  id: true,
  direction: true,
  status: true,
  category: CATEGORY,
  description: true,
  amountCents: true,
  vatCents: true,
  date: true,
  counterpartySpaceId: true,
  counterpartySpace: { select: { name: true } },
  counterpartyName: true,
  todoId: true,
  todo: { select: { id: true, title: true, isArchived: true } },
  isArchived: true,
  proofsRemovedAt: true,
  createdByUser: { select: { id: true, username: true } },
  createdAt: true,
  updatedAt: true,
  proofs: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, fileName: true, createdAt: true, storedFile: { select: { id: true, publicId: true, format: true, bytes: true, status: true } } },
  },
} as const satisfies Prisma.ActivityBudgetEntrySelect;

export type BudgetEntryRow = Prisma.ActivityBudgetEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

export interface BudgetEntryFields {
  direction: BudgetEntryRow['direction'];
  status: BudgetEntryRow['status'];
  categoryId: string;
  description: string;
  amountCents: number;
  vatCents: number | null;
  date: Date;
  counterpartySpaceId: string | null;
  counterpartyName: string | null;
  todoId: string | null;
}

const IN_ORDER = [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.ActivityBudgetEntryOrderByWithRelationInput[];

const MONEY_ENTRY_SELECT = {
  direction: true,
  status: true,
  category: CATEGORY,
  description: true,
  amountCents: true,
  vatCents: true,
  date: true,
  counterpartySpace: { select: { name: true } },
  counterpartyName: true,
  activity: { select: { id: true, title: true, vendorSpace: { select: { id: true, name: true } } } },
  _count: { select: { proofs: true } },
} as const satisfies Prisma.ActivityBudgetEntrySelect;

export type MoneyEntryRow = Prisma.ActivityBudgetEntryGetPayload<{ select: typeof MONEY_ENTRY_SELECT }>;

// A built-in category, or one of the organisation's.
const categoriesOf = (tenantId: string): Prisma.MoneyCategoryWhereInput => ({ OR: [{ tenantId: null }, { tenantId }] });

const moneyWhere = (activities: Prisma.ActivityWhereInput, from: Date, to: Date): Prisma.ActivityBudgetEntryWhereInput => ({
  isArchived: false,
  date: { gte: from, lte: to },
  activity: activities,
});

// Nothing here decides who sees money: the caller has been judged by
// canSeeMoney, or `activities` is moneyActivitiesWhere.
export const activityBudgetRepository = {
  findPlannedTotal: async (db: Db, activityId: string): Promise<number | null> =>
    (await db.activityBudget.findUnique({ where: { activityId }, select: { plannedTotalCents: true } }))?.plannedTotalCents ?? null,

  setPlannedTotal: (tx: Tx, activityId: string, plannedTotalCents: number | null, updatedBy: string) =>
    tx.activityBudget.upsert({ where: { activityId }, create: { activityId, plannedTotalCents, updatedBy }, update: { plannedTotalCents, updatedBy } }),

  findEntries: (db: Db, activityId: string): Promise<BudgetEntryRow[]> =>
    db.activityBudgetEntry.findMany({ where: { activityId, isArchived: false }, orderBy: [...IN_ORDER], select: ENTRY_SELECT }),

  findEntry: (db: Db, activityId: string, id: string): Promise<BudgetEntryRow | null> =>
    db.activityBudgetEntry.findFirst({ where: { id, activityId }, select: ENTRY_SELECT }),

  createEntry: (tx: Tx, activityId: string, userId: string, fields: BudgetEntryFields) =>
    tx.activityBudgetEntry.create({ data: { activityId, ...fields, createdByUserId: userId, updatedBy: userId }, select: ENTRY_SELECT }),

  updateEntry: (tx: Tx, id: string, userId: string, data: BudgetEntryFields | { isArchived: boolean }) =>
    tx.activityBudgetEntry.update({ where: { id }, data: { ...data, updatedBy: userId }, select: ENTRY_SELECT }),

  addProof: (tx: Tx, data: { entryId: string; storedFileId: string; fileName: string; uploadedByUserId: string }) =>
    tx.activityBudgetProof.create({ data, select: { id: true } }),

  deleteProofs: (tx: Tx, ids: string[]) => tx.activityBudgetProof.deleteMany({ where: { id: { in: ids } } }),

  // ── A deleted entry's proofs (activity-proof-retention.ts) ──

  dateDeletedProofs: (tx: Tx, activityId: string, removeAt: Date) =>
    tx.activityBudgetProof.updateMany({
      where: { removeAt: null, entry: { activityId, OR: [{ isArchived: true }, { activity: { isArchived: true } }] } },
      data: { removeAt },
    }),

  undateLiveProofs: (tx: Tx, activityId: string) =>
    tx.activityBudgetProof.updateMany({
      where: { removeAt: { not: null }, entry: { activityId, isArchived: false, activity: { isArchived: false } } },
      data: { removeAt: null },
    }),

  findDueProofs: (tx: Tx, activityId: string, now: Date) =>
    tx.activityBudgetProof.findMany({
      where: { removeAt: { lte: now }, entry: { activityId } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, entryId: true, storedFileId: true, fileName: true, entry: { select: { activity: { select: { tenantId: true } } } } },
    }),

  findActivitiesWithDueProofs: async (now: Date, limit: number): Promise<string[]> =>
    (
      await prisma.activity.findMany({
        where: { budgetEntries: { some: { proofs: { some: { removeAt: { lte: now } } } } } },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: limit,
      })
    ).map((activity) => activity.id),

  markProofsRemoved: (tx: Tx, entryIds: string[], proofsRemovedAt: Date) =>
    tx.activityBudgetEntry.updateMany({ where: { id: { in: entryIds } }, data: { proofsRemovedAt } }),

  findPayableSpaces: (db: Db, among: Prisma.VendorSpaceWhereInput) =>
    db.vendorSpace.findMany({ where: among, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),

  // The activity's to-dos, deleted ones left out, in their list's order.
  findTodos: (db: Db, activityId: string, id?: string) =>
    db.activityTodo.findMany({
      where: { activityId, isArchived: false, ...(id !== undefined && { id }) },
      select: { id: true, title: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),

  // ── Categories ──

  findCategories: (db: Db, tenantId: string, includeArchived: boolean) =>
    db.moneyCategory.findMany({ where: { AND: [categoriesOf(tenantId), includeArchived ? {} : { isArchived: false }] } }),

  findCategory: (db: Db, tenantId: string, id: string) => db.moneyCategory.findFirst({ where: { AND: [{ id }, categoriesOf(tenantId)] } }),

  lockCategory: (tx: Tx, id: string) => tx.$queryRaw`SELECT "id" FROM "MoneyCategory" WHERE "id" = ${id} FOR NO KEY UPDATE`,

  createCategory: (tx: Tx, data: Prisma.MoneyCategoryUncheckedCreateInput) => tx.moneyCategory.create({ data }),

  updateCategory: (tx: Tx, id: string, data: Pick<Prisma.MoneyCategoryUncheckedUpdateInput, 'name' | 'direction' | 'isArchived'>) =>
    tx.moneyCategory.update({ where: { id }, data }),

  // ── Across activities ──

  hasMoneyActivity: async (activities: Prisma.ActivityWhereInput): Promise<boolean> =>
    (await prisma.activity.findFirst({ where: activities, select: { id: true } })) !== null,

  findOwners: async (activities: Prisma.ActivityWhereInput): Promise<({ id: string; name: string } | null)[]> =>
    (await prisma.activity.findMany({ where: activities, distinct: ['vendorSpaceId'], select: { vendorSpace: { select: { id: true, name: true } } } })).map((a) => a.vendorSpace),

  // What moneyTotals adds up, each direction and status already summed.
  sumMoney: async (activities: Prisma.ActivityWhereInput, from: Date, to: Date) =>
    (
      await prisma.activityBudgetEntry.groupBy({
        by: ['direction', 'status'],
        where: moneyWhere(activities, from, to),
        _sum: { amountCents: true },
      })
    ).map(({ direction, status, _sum }) => ({ direction, status, amountCents: _sum.amountCents ?? 0 })),

  findMoneyEntries: (activities: Prisma.ActivityWhereInput, from: Date, to: Date): Promise<MoneyEntryRow[]> =>
    prisma.activityBudgetEntry.findMany({
      where: moneyWhere(activities, from, to),
      orderBy: [...IN_ORDER],
      select: MONEY_ENTRY_SELECT,
    }),
};

// The detail's own figures: asked only for someone with canSeeMoney.
export const findBudgetSummary = async (activityId: string): Promise<ActivityBudgetSummary> => {
  const [plannedTotal, entries] = await Promise.all([
    activityBudgetRepository.findPlannedTotal(prisma, activityId),
    prisma.activityBudgetEntry.findMany({ where: { activityId, isArchived: false }, select: { direction: true, status: true, amountCents: true } }),
  ]);
  const totals = moneyTotals(entries);
  return { plannedTotal, paidOut: totals.out.paid, paidIn: totals.in.paid, balance: totals.balance };
};
