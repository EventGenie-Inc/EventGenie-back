import { Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  ACTIVITY HISTORY (EG-84): every change to an activity, who made it, and
//  what it was before and after, written in the change's own transaction.
//  Append-only. Apart from the super admin log (AdminAuditEntry), which an
//  organisation's own event edits never write to and which never holds
//  what a super admin typed.
// ─────────────────────────────────────────

// These hold amounts: written with `money` true, which whatever reads the
// history leaves out for anyone who can't see the activity's money.
const MONEY_ACTIONS = [
  'BUDGET_SET',
  'BUDGET_ENTRY_ADDED',
  'BUDGET_ENTRY_UPDATED',
  'BUDGET_ENTRY_DELETED',
  'BUDGET_ENTRY_RESTORED',
  'BUDGET_PROOF_ADDED',
  'BUDGET_PROOF_REMOVED',
  'BUDGET_PROOFS_EXPIRED',
  'MONEY_CATEGORY_CREATED',
  'MONEY_CATEGORY_UPDATED',
  'MONEY_CATEGORY_ARCHIVED',
  'MONEY_CATEGORY_RESTORED',
] as const;
type MoneyAuditAction = (typeof MONEY_ACTIONS)[number];

export type ActivityAuditAction =
  | MoneyAuditAction
  | 'CREATED'
  | 'UPDATED'
  | 'STATUS_CHANGED'
  | 'DELETED'
  | 'RESTORED'
  | 'MEMBER_ADDED'
  | 'MEMBER_UPDATED'
  | 'MEMBER_REMOVED'
  | 'MONEY_ACCESS_GRANTED'
  | 'MONEY_ACCESS_REMOVED'
  | 'TODO_CREATED'
  | 'TODO_UPDATED'
  | 'TODO_DONE'
  | 'TODO_REOPENED'
  | 'TODOS_REORDERED'
  | 'TODO_DELETED'
  | 'TODO_RESTORED'
  // An event's own activity, kept in step with it.
  | 'EVENT_SYNCED';

const json = (value: unknown) =>
  value === null ? Prisma.DbNull : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);

export const recordActivityChange = async (
  tx: Prisma.TransactionClient,
  // activityId null: a change to the organisation's money categories.
  entry: { tenantId: string; activityId: string | null; actorUserId: string; action: ActivityAuditAction; before: unknown; after: unknown }
): Promise<void> => {
  const actor = await tx.user.findUnique({ where: { id: entry.actorUserId }, select: { email: true } });
  await tx.activityAuditEntry.create({
    data: { ...entry, money: (MONEY_ACTIONS as readonly string[]).includes(entry.action), actorEmail: actor?.email ?? '', before: json(entry.before), after: json(entry.after) },
  });
};
