import { type Prisma } from '@prisma/client';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { storedFileService } from '../storage/stored-file.service.js';
import { recordActivityChange } from './activity-audit.js';
import { activityBudgetRepository } from './activity-budget.repository.js';
import { PROOF_RETENTION_MS } from './activity-budget.types.js';
import { activityRepository } from './activity.repository.js';

// ─────────────────────────────────────────
//  A DELETED ENTRY'S PROOFS, KEPT 30 DAYS (EG-84, Round 4b;
//  docs/changelog/*-eg-84-proof-retention.md)
//
//  - Deleting a budget entry, or its activity (an event's own goes with its
//    event), dates its proofs: removeAt, 30 days on. Until then they are
//    kept but opened by nobody, because no route reads a deleted entry.
//  - Restoring before that date clears it. From that date on the proofs are
//    gone, whether or not the sweep has got to them yet, and the entry says
//    when (proofsRemovedAt).
//  - The storage sweep (storage-deletion.worker.ts) removes those due: each
//    file's deletion requested, its proof's row deleted, and the history
//    told, in one transaction. The worker then deletes the files.
//  - All of it holds the activity's row, so a sweep and a restore take turns,
//    and a second sweep finds nothing left.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;

// Who the history names for a removal nobody asked for.
const RETENTION_ACTOR = 'proof-retention';
const SWEEP_BATCH = 100;

// Takes proofs off for good, and asks for their files' deletion, in one write.
export const removeProofs = async (tx: Tx, proofs: { id: string; storedFileId: string }[], now: Date = new Date()): Promise<void> => {
  if (proofs.length === 0) return;
  await storedFileService.requestDeletion(tx, { id: { in: proofs.map((p) => p.storedFileId) } }, now);
  await activityBudgetRepository.deleteProofs(tx, proofs.map((p) => p.id));
};

// The activity's proofs whose 30 days are over. The caller holds its row.
const removeDueProofs = async (tx: Tx, activityId: string, now: Date): Promise<number> => {
  const due = await activityBudgetRepository.findDueProofs(tx, activityId, now);
  if (due.length === 0) return 0;
  await removeProofs(tx, due, now);

  const namesByEntry = new Map<string, string[]>();
  for (const proof of due) namesByEntry.set(proof.entryId, [...(namesByEntry.get(proof.entryId) ?? []), proof.fileName]);
  await activityBudgetRepository.markProofsRemoved(tx, [...namesByEntry.keys()], now);
  await recordActivityChange(tx, {
    tenantId: due[0]!.entry.activity.tenantId,
    activityId,
    actorUserId: RETENTION_ACTOR,
    action: 'BUDGET_PROOFS_EXPIRED',
    before: { entries: [...namesByEntry].map(([entryId, proofs]) => ({ entryId, proofs })) },
    after: null,
  });
  return due.length;
};

// Called after an entry or an activity is deleted or restored, in the same
// transaction and holding the activity's row: dates the proofs of what is
// now deleted (one already dated keeps its date), and clears the date of
// those that are back.
export const settleProofs = async (tx: Tx, activityId: string, now: Date = new Date()): Promise<void> => {
  await removeDueProofs(tx, activityId, now);
  await activityBudgetRepository.dateDeletedProofs(tx, activityId, new Date(now.getTime() + PROOF_RETENTION_MS));
  await activityBudgetRepository.undateLiveProofs(tx, activityId);
};

// One pass of the storage sweep. Returns how many proofs were removed. An
// activity that fails is reported and tried again next time, and holds up
// neither the others nor the rest of the sweep.
export const sweepDueProofs = async (now: Date = new Date()): Promise<number> => {
  let removed = 0;
  for (const activityId of await activityBudgetRepository.findActivitiesWithDueProofs(now, SWEEP_BATCH)) {
    try {
      removed += await activityRepository.withLock(activityId, (tx) => removeDueProofs(tx, activityId, now));
    } catch (err) {
      console.error(`[activity] removing the proofs of activity ${activityId} failed, tried again on the next sweep`);
      reportError(err);
    }
  }
  return removed;
};
