# EG-84, activities: Round 4b (backend), proofs kept for 30 days

## Ticket and round

EG-84: activities. Round 4b, backend: a deleted budget entry's proofs are kept
for 30 days, so a restore brings them back; money flags on `/me`; proof links
that open in the browser. Follows `2026-12-28-1700-eg-84-budgets.md` (Round 4).

## Branch

`feat/eg-84-proof-retention`, in the worktree
`.claude/worktrees/eg-84-proof-retention`, from `dev` at 3dbe3a9.

## Status

Done; committed on the branch and merged into `dev` (the merge commit is in
Levy's report).

## Brief

As given by Levy (2026-12-28), in short.

**Decided by Levy:** deleting a budget entry (or its activity) keeps its proof
files for 30 days. Restoring within 30 days brings the entry back with its
proofs. After 30 days they are removed for good through the existing retrying
deletion worker. Removing a single proof still deletes it straight away.

**Build:** the removal queued with its date; restore cancels it, or after 30
days returns the entry with no proofs and says so; a sweep on the existing job
pattern, safe to run twice; a deleted entry's proof links stay refused.

**Added while it was being built:**
1. `GET /api/tenants/me` gains `money: { canSeeAny, canManageCategories }` for
   every role, from the same money rules (tenant admins: true when the plan
   allows; vendor admins: true when they have vendors and the plan allows;
   event admins: only with a live grant on an activity they can still see;
   everyone else false). It never refuses, and makes no query per activity.
2. A proof's link opens in the browser; `?download=true` gives the attachment.
   Still the strictest delivery type, still 5 minutes.

## Audit summary

1. Deleting an entry asked for its files' deletion at once and dropped its
   proof rows, so a restored entry had none.
2. Deleting an activity did nothing to its proofs: they were kept for ever
   (Round 4 left that open for Levy).
3. An event's own activity is archived and restored with its event, by
   `syncEventActivity`, not by the activity routes.
4. A deleted entry, and an entry of a deleted activity, was already a 404 on
   every proof route.
5. The storage worker's sweep (every minute) already runs the other expiries
   (wizard drafts, unsaved uploads) before it deletes.

## Decisions

All 2026-12-28; Levy's are in the brief, the rest were made while building.

- **The date is on the proof** (`ActivityBudgetProof.removeAt`), set exactly
  while its entry or activity is deleted. The file stays `ATTACHED` until then,
  so the weekly storage report still expects it.
- **An entry deleted before its activity keeps its own, earlier date**, and
  restoring the activity doesn't bring that entry or its date back.
- **30 days means 30 days, whenever the sweep runs:** a restore after the date
  finds no proofs even if the sweep hasn't got to them.
- **"Says so" is `proofsRemovedAt` on the entry**, for either restore: an
  activity's restore shows it in its budget, to those who see its money. The
  activity routes say nothing of it to anyone else.
- **An event's own activity follows the same rule**: deleting the event starts
  its proofs' 30 days, and restoring the event cancels them. Its proofs aren't
  part of the archived-media purge, its reminder or its later date.
- **Activities already deleted when this is released** have their 30 days
  start then (the migration), as archived events' media did.
- **The removal is in the activity's history** (`BUDGET_PROOFS_EXPIRED`, marked
  `money`, the actor `proof-retention`), with the files' names.
- **A super admin's `money` flags are false**, as "everyone else" in the brief,
  though the money routes treat one with an organisation as its tenant admin.
- **A grant counts as the money routes count it:** on a live activity the event
  admin still manages. One left on an activity they only see is not enough.
- **Only `download=true` is a download**; any other value opens the file.

## Changes

**Database** (one additive migration,
`20261228190000_eg_84_proof_retention`): `ActivityBudgetProof.removeAt` with an
index, `ActivityBudgetEntry.proofsRemovedAt`, and the date for proofs of what is
already deleted.

**New:** `src/modules/activity/activity-proof-retention.ts` (`settleProofs`,
called after an entry or activity is deleted or restored, in its transaction;
`sweepDueProofs`, run by `runStorageSweep`).

**Changed:** `activity-budget.service.ts`, `activity-budget.repository.ts`,
`activity-budget.router.ts`, `activity-budget.types.ts`, `activity.service.ts`,
`event-activity.sync.ts`, `activity-audit.ts`, `money.service.ts` (`getFlags`),
`tenant.router.ts`, `storage-deletion.worker.ts`,
`cloudinary-private-asset.util.ts`.

### For the frontend

- `Entry` gains `proofsRemovedAt: string | null`: when earlier proofs of it
  were removed for good because it, or its activity, stayed deleted for 30
  days. It stays set if new proofs are added.
- `POST .../entries/:entryId/restore` → `{ entry, budget }` as before, `entry.proofs`
  now holding its files when restored within 30 days.
- `GET /api/tenants/me` → `data.money: { canSeeAny: boolean, canManageCategories:
  boolean }`, always there. Both false without `eventCalendarEnabled` or with the
  calendar switched off.
- `GET .../proofs/:proofId/link` → `{ url, expiresAt, fileName }`, the same
  shape; `url` now opens the file in the browser. `?download=true`: the same
  shape, `url` saves it.

## Tests

- `tests/activity/activity-proof-retention.test.ts` (12, new): delete and
  restore within 30 days; removed once after 30 days, by the real storage
  sweep; two sweeps at once; restored after 30 days before the sweep; links and
  every other proof route refused while deleted; an activity's and an event's;
  the sweep waiting for the activity's row, and getting past a failure; the
  migration's dates.
- `tests/activity/money-flags.test.ts` (7, new): each role, a grant given,
  taken back and no longer reaching, no plan, the calendar switched off, one
  query.
- `activity-budget-proofs.test.ts`: the link opens or saves, for a PDF, JPG and
  PNG. Its test that a deleted entry lost its files at once is gone.

Revert-and-fail: 34 mutations (20 on retention, 9 on the flags, 5 on the links),
all caught; the unchanged code passes the same runs. `db:check-drift` passes.
Full suite (260 files, 2,975 tests, on mains, no sleep; six shards and the
API key load test, each on a fresh database): only the 2 known db-guard
failures; 10 tests skipped (the opt-in timing tests).

## Open items / next

- The changelog and STEERING copies in the frontend repo are owed.
- To check on dev with real files (Cloudinary is faked in the tests): a PDF, a
  JPG and a PNG opening in the browser, and saved with `?download=true`. An
  account that blocks PDF delivery would refuse the PDF.
- `GET /api/money/categories` still refuses (403) a vendor admin whose vendors
  have no activity yet, while `canSeeAny` is true for them, as briefed. The
  summary answers them with nothing in it.
