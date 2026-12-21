# Chore: test tier-settings clean-up

## Ticket and round

Chore (no ticket): test files leave plan tier settings behind, which breaks
other files in a full run. One round.

## Branch

`chore/test-tier-settings-cleanup`, from `dev` (794b326).

## Status

Done (not committed; awaiting review)

## Brief

As given (2026-12-06):

> Chore: test files leave a tier-settings row for the Elevate plan behind,
> which breaks other files in a full run.
>
> 1. Find every test file that creates or changes plan tier settings
>    (Elevate or any other plan) and doesn't restore them. List them in the
>    changelog with what each leaves behind.
> 2. Fix at the source: each such file restores exactly what it changed in
>    afterEach/afterAll (or uses a transaction or unique fixture rows), so
>    tests never depend on run order. Don't hide the problem by clearing the
>    row in the ticket-sales files.
> 3. Also look at the 10 failures that need plan rows a fresh test database
>    doesn't have. If they need a seed that matches production's plans, add
>    a test seed (test database only) and say exactly which rows it creates.
>    If that's bigger than this chore, stop and report instead.
> 4. Prove it: the 11 previously affected files with the files that left
>    the row, in the order that used to fail, now pass; revert-and-fail
>    (remove one restore, the order-dependent failure returns); then the
>    full suite against local Postgres with the PC kept awake. Expected:
>    only the 2 known db-guard failures, plus anything from step 3 reported
>    instead of fixed.
> 5. No production code changes and no migrations.

## Audit summary

The three standard tiers' settings are `SubscriptionTierConfig` rows (one
per `SubscriptionTier`), shared by every test file. The code reads a
missing row differently from any row: with no row, limits are unlimited,
switches are off, and the capabilities follow their old in-code rule
(`tier-capabilities.util.ts`: on ELEVATE, public events, paid ticketing
and custom questions are on). A row created with only one column set has
those capabilities off. So an ELEVATE row left behind with "Memory Hub on,
everything else default" refuses paid ticketing to every later file: "The
Elevate plan does not support paid ticketing".

There is no plan catalog table: the plans are enums (`SubscriptionTier`,
`EventPassTier`). A "missing plan row" on a fresh test database can only be
a missing `SubscriptionTierConfig` row.

**Every test file that writes tier settings** was read, 27 in all: 21
that write the rows themselves (directly, or through the super admin's
`PUT /api/subscription-tiers/:tier`), 4 through
`tests/custom-tiers/custom-tier-fixtures.ts`, and 2 through
`tests/feedback/helpers.ts`. Those that don't put back
what they changed, each checked by running it alone on an empty tier table
(and, for the last two, on the three production-shaped rows) and reading
the table after:

| File | What it left behind |
|---|---|
| `tests/feedback/helpers.ts` (`enableMemoryHubOnElevate`/`restoreElevate`), through `feedback/guest-photo-opt-in` and `media-retention/media-retention` | an ELEVATE row with Memory Hub on and everything else at the column default: paid ticketing, public events, custom questions, export, designs off. Restored only a row it had found |
| `memory-hub/memory-hub-download` | the same ELEVATE row, the same way |
| `safety-limits/guest-ceiling` | an ELEVATE row (unlimited guests, everything else default), and from one test a SPARK row (50 guests, everything else default). Restored only rows it had found |
| `memory-hub/memory-hub-guest-view` | deleted the SPARK and CELEBRATE rows after each test that wrote them, whatever was there before (a row that existed was overwritten, then removed) |
| `memory-hub/memory-hub-guest-safe-messages` | the same, SPARK and CELEBRATE |

The other 21 restore what they change (a whole saved row, or exactly the
columns they changed; a row they created is deleted): `config/share-base-url`,
the `custom-tier-fixtures` users (`custom-tier-plan`, `event-grants`,
`admin-audit`, `admin-console`, `designs-configurable`),
`event-full-update/full-update`, `feature-flags/payments-off-tier-wording`,
`guest/guest-limit-serialised`, `invitation-design/canvas-design-organiser`,
`memory-hub/memory-hub-video-flag`, `public-events/public-registration`,
`public-events/registration-settings`, `sms/sms-delivery-report`,
`sms/sms-queue`, `subscription/drag-drop-builder-removed`,
`subscription/memory-hub-bytes-bigint`, `subscription/tier-capability-settings`,
`tenant/tenant-me-plan-settings`, `validation/frontend-rule-parity`,
`storage-retention` (its super admin test: the `PUT` can only update a row,
never create one). `event-duplicate`, `media-retention`, `stored-files`,
`storage-retention` and `memory-hub-share-gallery` also spy on
`findByTier`; spies are restored after each test.

**The order-dependent failures** (ticket 9's full runs): the 11 files that
failed after a leaker are `ticket-sales/` `ticket-day-capacity` (19),
`confirmation` (17), `checkout` (17), `paid-switch` (13), `ticket-scan` (8),
`ticket-orders-admin` (7), `public-ticket-view` (7), `ticket-types` (1),
`validation/choice-options` (5), `admin-console/day-capacity` (2),
`validation/bad-values-coded` (2): 98.

**The fresh-database failures (step 3).** Each run alone on an empty tier
table; every one needs an ELEVATE row, none fails for another reason:

| File | Failed | Why |
|---|---|---|
| `public-events/registration-approval` | 1 | the guest list export: "The Elevate plan does not include guest list export" (no row: off) |
| `public-events/registration-answers` | 1 | the same |
| `public-events/multi-select-answers` | 2 | the same |
| `guest-document/guest-documents` | 2 | the export (1); "takes exactly 5 MB" expects the 5 MB per document every plan has at launch (no row: the 20 MB ceiling) (1) |
| `event-duplicate/event-duplicate` | 3 | `withLimits` lays its limits over the real ELEVATE row through `findByTier`, and with no row there is nothing to lay them over |
| `invitation-design/canvas-design-storage` | 1 | the source event's Large Event Pass gives it Elevate's settings, and with no row invitation designs are off, so its design can't be saved (403) |
| `storage-retention/storage-retention` | 7 | not in ticket 9's 10: like `event-duplicate`, its `planOverride` needs a real row, and its super admin test's `PUT` returns 500 with no row ("No configuration found for tier: ELEVATE"). It passed in full runs only because a leaker had left an ELEVATE row by then, so fixing the leaks alone would have turned it red |

That is ticket 9's 10 plus `storage-retention`'s 7.

**Found by the first full run** (below): `invitation-design/canvas-design-organiser`,
17 of 26 failed alone on an empty table too ("The Elevate plan doesn't
include invitation designs"). It sets invitation designs per tier with an
`updateMany`, which changes only rows that exist, so with no ELEVATE row
designs read off. Like `storage-retention`, it had passed in full runs only
because a leaked ELEVATE row was there by then. It restored correctly; it
needed a row (D2).

## Decisions

- 2026-12-06, Levy Mashilo: **D1. The approach is approved:** a shared
  helper (`tests/helpers/tier-config.ts`) saves the tier rows a file is
  about to write and puts them back exactly as found (the whole row,
  `updatedAt` included; deleted if it wasn't there), used by every file
  that left rows behind. Nothing in the ticket-sales files.
- 2026-12-06, Levy Mashilo: **D2. Step 3, how the fresh-database failures
  are settled.** No global seed of tier settings: `storage-retention` and
  any of the 10 that need tier rows set up exactly the rows they need with
  the helper, and restore them afterwards, like the leakers. Only if a plan
  row itself is missing (a plan catalog table) is an idempotent test seed
  added, for the plan catalog only, matching production's plan names and
  keys. Any of the 10 failing for another reason is listed with its cause
  and left alone.

## Changes

Tests only: no production code, no migration, no seed.

- `tests/helpers/tier-config.ts` (new):
  - `saveTierConfigs(tiers)` reads the rows and returns a restore that puts
    each back whole (`updatedAt` included), or deletes it if there was none.
  - `writeTierConfig(tier, values)` writes the whole row as the code's own
    no-row fallback reads (`planValuesFromConfig(null, tier)`), with only
    `values` changed. A file gets just the settings it names, never the
    "everything off" of a bare row, whatever was there before.
- The five that left rows behind:
  - `tests/feedback/helpers.ts`, `memory-hub-download`, `guest-ceiling`
    (ELEVATE, and SPARK in its plan-limit test, in its `finally`): save
    before writing, restore after.
  - `memory-hub-guest-view`, `memory-hub-guest-safe-messages`: each test's
    first write of a tier saves it, and `afterEach` restores every saved
    tier after the test's own clean-up (even when the test failed before
    registering it). The `deleteTierConfig` clean-ups are gone.
- The seven that needed a row (step 3, D2), each in `beforeAll`/`afterAll`,
  saving ELEVATE first and restoring it after:
  - `registration-approval`, `registration-answers`, `multi-select-answers`:
    ELEVATE with `guestExportEnabled` on.
  - `guest-documents`: ELEVATE with `guestExportEnabled` on and
    `maxDocumentBytesPerFile` 5 MB.
  - `canvas-design-storage`: ELEVATE with `invitationDesignsEnabled` on.
  - `event-duplicate`, `storage-retention`: ELEVATE as the fallback reads
    (no setting changed; the row only has to exist).
  - `canvas-design-organiser` (after the first full run): unchanged where
    rows exist (designs off on Spark and Celebrate, on for Elevate); with no
    ELEVATE row it writes one as the fallback reads with designs on, and it
    restores through the helper, so a row it made goes.
- Nothing in the ticket-sales files.

## Tests

Local Postgres `evelope_test`, migrations as `dev`
(`20261206110000_ticket_buyer_guest` last), no tier rows at the start of
each run. Files run one per `vitest run`, in the order given, reading the
tier table after each.

**Before** (2026-12-06, unchanged `dev` tests):
- Each suspect alone on an empty table: `guest-photo-opt-in`,
  `media-retention`, `memory-hub-download` each left ELEVATE (Memory Hub on,
  paid ticketing off); `guest-ceiling` left SPARK and ELEVATE.
  `storage-retention` alone: 7 failed of 27.
- `memory-hub-guest-view`, `memory-hub-guest-safe-messages` alone, starting
  from the three production-shaped rows (`prisma/seed.ts`'s values): each
  left only ELEVATE (SPARK and CELEBRATE deleted).
- The four leakers, then the 11: the leakers pass, then **98 failed** in the
  11 (19, 17, 17, 13, 8, 7, 7, 1, 5, 2, 2: ticket 9's counts exactly).

**After:**
- The 13 changed files, each alone, on an empty table: all pass (185
  tests), the table empty after each. Again starting from the three
  production-shaped rows: all pass, the rows unchanged after each
  (compared without `updatedAt`).
- The four leakers, then the 11, in the same order: **0 failed**, 152
  passed in the 11; the table empty after every file.

**Revert-and-fail:**

| Revert | Run | Result |
|---|---|---|
| `restoreTiers()` removed from `memory-hub-download`'s `afterAll` | `memory-hub-download`, then `ticket-sales/checkout` | `memory-hub-download` left ELEVATE (Memory Hub on, paid ticketing off), and `checkout` failed **17 of 17**: "The Elevate plan does not support paid ticketing" |
| `writeTierConfig('ELEVATE')` removed from `storage-retention`'s `beforeAll` | `storage-retention` alone, empty table | **7 of 27 failed** again |

Both put back after.

**Full suite, first run** (`npm test`, 2026-12-06 14:14–14:23 SAST, kept
awake, no tier rows at the start): 1790 passed, 19 failed, 10 skipped, in 2
files: `auth/db-guard` (2, known) and `canvas-design-organiser` (17, above).
Alone on an empty table, unchanged from `dev`, it fails the same 17, so the
leaks had been hiding it. Fixed (Changes); afterwards it passes 26 of 26
alone from an empty table (left empty) and from the three production-shaped
rows (left identical).

**Full suite, second run** (`npm test`, 2026-12-06 14:25–14:35 SAST, kept
awake, no tier rows at the start): **1807 passed, 2 failed, 10 skipped**
(1819), in 574 s. The 2 are `auth/db-guard`, the known environment
failures ("Invalid URL": `DATABASE_URL` unset in the local `.env`). No tier
rows left after the run. Before this chore, ticket 9's runs on the same
database had 93 and 111 failures.

System log: the machine entered Modern Standby at 14:25:31 (idle timeout)
and left it at 14:26:04 (keyboard), 33 seconds at the very start of the
run, despite the keep-awake call. No test failed or timed out from it, and
the duration matches the first run (541 s, no standby). The first run had
none; a 1-second standby at 14:11 fell in the "after" order run, which all
passed.

## Open items / next

- None from this chore. The full suite no longer depends on file order for
  the tier rows: a run on a fresh test database needs no tier rows cleared
  or added first.
- A new test that writes a tier row should use `tests/helpers/tier-config.ts`
  (`saveTierConfigs` before writing, its restore after; `writeTierConfig`
  when it needs a row to exist).
- The keep-awake call doesn't always stop Modern Standby on an idle timeout
  (seen again here, briefly). Worth checking the power plan's idle timeout
  before long runs.
