import { type MoneyDirection, type MoneyEntryStatus } from '@prisma/client';

// ─────────────────────────────────────────
//  ACTIVITY BUDGETS (EG-84, Round 4; docs/changelog/*-eg-84-budgets.md)
//
//  Every amount, in and out of the API, is whole cents in ZAR.
//
//  GET /api/activities/:id/budget → ActivityBudgetView
//  GET /api/money/summary?from&to&owner= → MoneySummary
//  GET /api/money/categories → MoneyCategoryView[]
// ─────────────────────────────────────────

export const BUDGET_LIMITS = {
  description: 300,
  counterpartyName: 200,
  categoryName: 60,
  // R20 000 000.00: well inside the column, and past any one entry.
  amount: 2_000_000_000,
  proofsPerEntry: 10,
} as const;

// The longest range the summary and the export answer, in days: ten years.
export const MONEY_MAX_RANGE_DAYS = 3660;

// Long enough to start a download, short enough that a link passed on is
// dead by the time someone else opens it. Every view mints a new one.
export const PROOF_LINK_TTL_MS = 5 * 60 * 1000;

// How long the proofs of a deleted entry, or activity, can still come back
// with it.
export const PROOF_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const BUDGET_ERROR_CODES = {
  // 422: a proof that isn't a PDF, JPG or PNG, or is over the size limit.
  PROOF_TYPE_NOT_ALLOWED: 'BUDGET_PROOF_TYPE_NOT_ALLOWED',
  PROOF_TOO_LARGE: 'BUDGET_PROOF_TOO_LARGE',
  // 409: the entry has as many proofs as it can hold.
  PROOF_LIMIT: 'BUDGET_PROOF_LIMIT',
  // 409: the organisation already has a category of that name.
  CATEGORY_EXISTS: 'MONEY_CATEGORY_EXISTS',
  // 403: a built-in category is the same for everyone.
  CATEGORY_BUILT_IN: 'MONEY_CATEGORY_BUILT_IN',
} as const;

// PLANNED: expected, not yet paid. PAID: done. total: the two together.
export interface MoneyAmounts {
  planned: number;
  paid: number;
  total: number;
}

export interface MoneyTotals {
  in: MoneyAmounts;
  out: MoneyAmounts;
  // Paid in less paid out: what has really moved.
  balance: number;
  // The same once everything planned is paid too.
  expectedBalance: number;
}

export interface ActivityBudgetSummary {
  plannedTotal: number | null;
  paidOut: number;
  paidIn: number;
  balance: number;
}

export interface BudgetProofView {
  id: string;
  fileName: string;
  format: string | null;
  sizeBytes: number | null;
  uploadedAt: Date;
}

export interface BudgetEntryView {
  id: string;
  direction: MoneyDirection;
  status: MoneyEntryStatus;
  category: { id: string; name: string };
  description: string;
  amount: number;
  // As entered: the part of the amount that is VAT. Null: not given.
  vat: number | null;
  // YYYY-MM-DD
  date: string;
  // vendorSpaceId null: a name typed in.
  counterparty: { vendorSpaceId: string | null; name: string } | null;
  // The activity's to-do it is for; null: none, or one since deleted.
  todo: { id: string; title: string } | null;
  createdBy: { userId: string; name: string };
  proofs: BudgetProofView[];
  // When earlier proofs of it were removed for good, because it (or its
  // activity) stayed deleted for 30 days; null: never.
  proofsRemovedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MoneyCategoryView {
  id: string;
  name: string;
  // Which side the form offers it on first; null: both. Never enforced.
  direction: MoneyDirection | null;
  // One of the built-in ones: not renamed or archived.
  isBuiltIn: boolean;
  isArchived: boolean;
}

export interface ActivityBudgetView {
  activityId: string;
  currency: 'ZAR';
  plannedTotal: number | null;
  // Money out against the planned total; null without one. remaining is
  // below zero when more is planned and paid than the total allows.
  againstPlannedTotal: { paid: number; committed: number; remaining: number } | null;
  totals: MoneyTotals;
  byCategory: { category: { id: string; name: string }; totals: MoneyTotals }[];
  entries: BudgetEntryView[];
  // What an entry may name, exactly what the save takes from this caller.
  options: { categories: MoneyCategoryView[]; vendors: { vendorSpaceId: string; name: string }[]; todos: { id: string; title: string }[] };
}

// entry: the one changed, or null once deleted.
export interface BudgetEntryChange {
  entry: BudgetEntryView | null;
  budget: ActivityBudgetView;
}

// On GET /api/tenants/me, for every role: which money screens to offer.
export interface MoneyFlags {
  canSeeAny: boolean;
  canManageCategories: boolean;
}

export interface MoneyOwner {
  type: 'ORGANISATION' | 'VENDOR';
  vendorSpaceId: string | null;
  name: string;
}

export interface MoneySummary {
  from: string;
  to: string;
  currency: 'ZAR';
  // Every owner the caller sees money of, whatever the filter.
  owners: MoneyOwner[];
  totals: MoneyTotals;
  // YYYY-MM, oldest first; a month with no entries is left out.
  byMonth: { month: string; totals: MoneyTotals }[];
  byCategory: { category: { id: string; name: string }; totals: MoneyTotals }[];
  byActivity: { activityId: string; title: string; owner: MoneyOwner; totals: MoneyTotals }[];
}
