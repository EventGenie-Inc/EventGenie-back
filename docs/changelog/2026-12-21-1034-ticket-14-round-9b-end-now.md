# Ticket 14, Plans and subscriptions: Round 9b (the release script ends subscriptions now)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 9b: the release script can end
subscriptions now.

## Branch

`feat/ticket-14-round-9b-end-now`, from `dev` (585f458: Round 9 and the
Round 8 frontend changelog merged, up to date with `origin/dev`).

## Status

Done, merged into dev. Full suite 2,271 passed, only the 2 known db-guard failures; 26 revert-and-fail mutations all caught; `npm run db:check-drift` passes.

## Brief

As given (2026-12-21), in short.

**Why.** Levy is moving everyone to Free at release, except organisations
on a current custom tier. On production only his own organisation has a
subscription; on dev there are many. He disables them in the Paystack
dashboard first, but disabling only stops a subscription at its period end,
and the script left running paid periods alone.

**The rule (decided by Levy, 21 Dec).**

- Organisations on a current custom tier are never touched: not by
  `--end-now` (even if named), not by the move to Free. The dry run lists
  them as "custom tier, unchanged".
- The internal organisation is never touched.
- Everyone else, Ndofire included, is treated the same. Ndofire's special
  case is removed.

**Build.**

1. `--end-now` on `prisma/release-ticket-14.ts`: a comma-separated list of
   organisation ids, or `all-subscribed` (every organisation with a
   subscription, minus the exclusions).
   - Each subscription ends at once on our side, through the existing
     end-now path, with no refund and no Paystack call.
   - The organisation is then settled on Free, and the seat-drop rule
     applies.
   - Each is audited as `RELEASE_SUBSCRIPTION_ENDED`, with the billing state
     before.
2. The dry run shows exactly what `--end-now` and the move to Free would
   do, organisation by organisation. Nothing changes without `--apply`.
   `--apply` still needs `--actor <super admin email>`, and still refuses if
   anyone would be paused unless `--allow-pause` is given.
3. Our records showing a subscription still active on Paystack, for an
   organisation being ended: a warning to disable it in the Paystack
   dashboard first. No Paystack call.
4. A named id that is excluded (custom tier or internal) is reported as
   skipped, with the reason, and is never an error.
5. `docs/release/ticket-14.md`: disable the subscriptions in Paystack; dry
   run; `--end-now` plus `--apply`.

Tests (revert-and-fail): dry run versus apply; one id versus
all-subscribed; a custom-tier organisation with a subscription left alone
by all-subscribed, by a named id and by `--apply`; the internal
organisation untouched; Ndofire treated like everyone else; the audit
entry; nobody paused without `--allow-pause`; a second run changes nothing.
Then the full suite and `db:check-drift`; commit and merge into dev.

## Audit summary

- **The existing end-now path** is the refund's (`payment-adjustment.service.ts`,
  a refunded or lost-chargeback subscription), all in one transaction:
  - `subscriptionRepository.endSubscriptionNow`: Free at once, period and
    markers cleared, `subscriptionNeedsSync` set so the sync disables it at
    Paystack if the post-commit disable fails;
  - `fulfilmentRequestService.cancelPlanHolds`: a plan subscribe or upgrade
    still PROCESSING is cancelled with its held SMS (Round 7b);
  - a `SUBSCRIPTION_TIER_CHANGED` ledger row with the reason.

  Once committed, it applies the seat rule and disables the subscription at
  Paystack.
- **What "has a subscription" means** is what Round 9 already left alone:
  a live one (`hasLiveSubscription`: a code, not cancelled, a paid tier), or
  a paid period or grace still running after a cancel. When Levy disables a
  subscription in the dashboard, Paystack's webhook sets
  `subscriptionCancelAtPeriodEnd`. So "still active on Paystack, as our
  records show" is `hasLiveSubscription`.
- **Round 9 moved custom-tier organisations to Free** underneath their
  custom tier (`customMover` in its tests). Under the new rule they are
  left alone.
- **The local (test) database** has no subscriptions and no custom tiers;
  the dry run there is below.

## Decisions

2026-12-21, Levy (the brief): the rule above. It replaces Round 9's
decisions 4 to 6 (`2026-12-20-1150-ticket-14-round-9-release.md`) where they
differ:

- a current custom tier is no longer moved to Free beneath it;
- Ndofire has no special case, and isn't reported against Spark;
- the pause gate no longer counts Ndofire.

2026-12-21, my choices, within the brief:

1. **The end-now path is shared, not copied.**
   `src/modules/subscription/end-subscription-now.ts`
   (`endSubscriptionNowWithinTransaction`) holds the three in-transaction
   steps above. The refund now calls it, unchanged in effect. The release
   calls it with the reason `RELEASE_ENDED`.
   - What each caller does after commit stays its own. The refund disables
     the subscription at Paystack and applies the seat rule.
   - The release does neither inside the shared path. It then runs
     `settleOnFree` (the codes and email token cleared, the customer code
     and saved card kept) and clears `subscriptionNeedsSync`, so the sync
     has nothing to disable. Levy disables it in the dashboard.
2. **What `all-subscribed` ends:** every organisation the script would
   otherwise leave with its subscription, live or a paid period still
   running, but the exclusions.
   - A Free organisation holding a refunded subscription's code is already
     on Free, so it has nothing to end.
   - A named id with no subscription is reported as skipped with "no
     subscription to end" (and "(it moves to Free anyway)" when it does).
     It is never an error.
3. **An id no organisation has is refused** before anything is read or
   changed, so a typo can't make a run do less than it says. An excluded or
   unsubscribed id is only skipped, as the brief says.
4. **The warning** is printed under the organisation and again in the
   summary, in the dry run and with `--apply`.
   - It doesn't block `--apply`: the brief says to warn.
   - The audit entry records `paystackStillActive`, `refunded: false` and
     `paystackCalled: false`.
5. **Custom-tier organisations are never paused by the script.** One over
   its custom tier's seats is reported as "over its seats, but this script
   leaves it alone". It doesn't count towards the `--allow-pause` gate.
   The hourly seat job still applies the rule to it as it always has.
   - Round 9 counted every organisation; the internal one was already
     exempt.
6. **The seat rule after a change runs only with `--allow-pause`.** It then
   covers each organisation ended, moved or predicted over its seats.
   - Without `--allow-pause`, the gate has already shown nobody would be
     paused.
   - Anything that changed between the report and the write is left to
     the hourly job, never paused without consent.
7. **Each change locks the tenant row** (`lockTenant`) and reads it again
   in its transaction. One that changed since the report (a checkout
   completed, a custom tier just assigned) is left alone. Round 9's move
   read it again without the lock; it now takes it too.
8. **The ledger row** for an ended subscription is the same
   `SUBSCRIPTION_TIER_CHANGED` the refund writes (amount 0, reason
   `RELEASE_ENDED`). The organisation's billing history shows "Plan
   changed: … → Free" like any other plan change.
9. **The release doc** replaces the Ndofire step in section 5 with "custom
   tiers first": any organisation that should keep more than Free needs a
   current custom tier before `--apply`.

## Changes

- `src/modules/subscription/end-subscription-now.ts` (new): the shared
  end-now path (decision 1).
- `src/modules/payment-adjustment/payment-adjustment.service.ts`: the
  refund uses it; same steps, same order of effect.
- `src/modules/admin-audit/admin-audit.types.ts`:
  `RELEASE_SUBSCRIPTION_ENDED`.
- `prisma/release-ticket-14-steps.ts`:
  - `parseEndNow`;
  - `releaseActionOf(tenant, now, endNow)` with `CUSTOM_TIER` and
    `END_SUBSCRIPTION_NOW`, Ndofire's `REPORT_ONLY` removed;
  - the report's `paystackStillActive`, `endNowSkipped` and `overSeats`;
  - the summary line now reads: subscriptions ended now, moves to Free,
    custom tiers unchanged, pauses;
  - `runRelease` returns `ended`, and each change goes through one locked
    transaction (`applyChange`).
- `prisma/release-ticket-14.ts`: `--end-now`; header updated.
- `docs/release/ticket-14.md`: section 5 (custom tiers first, no Ndofire
  step), section 6 (disable in Paystack; dry run; `--end-now` plus
  `--apply`; the warning), rollback (the new audit action).
- No migration. No frontend change: the audit log shows the new action by
  its code.

## Tests

`tests/plans/ticket-14-release.test.ts`: Round 9's five script tests are
replaced by nine. The fixture has:

- a hand-set Celebrate organisation;
- a Free one;
- a live Elevate subscriber with 3 members;
- a subscription disabled at Paystack (cancelled, period running);
- a live subscriber on a current custom tier;
- a hand-set Elevate organisation on a current custom tier;
- Ndofire with a live subscription;
- where needed, an internal organisation with a live subscription, its
  flag cleared again in `finally`.

The nine tests:

- `parseEndNow`: ids (trimmed, deduplicated) or `all-subscribed`. No value,
  an empty list or another flag is refused.
- **Dry run without `--end-now`:** subscriptions stay, both custom tiers
  "custom tier, unchanged", nothing about Ndofire, no row or audit changed.
- **Dry run with `--end-now all-subscribed`** (and an `--actor`, still a
  dry run):
  - the three subscriptions end to Free;
  - warnings for the two live ones only;
  - the custom-tier subscriber is unchanged;
  - no row, audit, ledger or Paystack call.
- **`--apply --end-now <one id>`:**
  - only that one ends: Free, codes and token cleared, customer code kept,
    not flagged for the sync;
  - its PROCESSING plan hold is cancelled;
  - no Paystack call;
  - every other row is unchanged but the hand-set move;
  - the audit is `RELEASE_SUBSCRIPTION_ENDED` by the actor, with the
    before state and the flags, and no code or token;
  - one `SUBSCRIPTION_TIER_CHANGED` ledger row, reason `RELEASE_ENDED`;
  - a second run skips the id, "no subscription to end", and changes no
    row, audit or ledger.
- **`--apply --end-now all-subscribed`:**
  - ends the live one, the disabled one and Ndofire's;
  - both custom-tier organisations, the internal one and the Free one are
    unchanged in every column, with no audit;
  - a second run changes nothing.
- **Named exclusions:**
  - custom tier (both), internal, Free and the hand-set one are each
    skipped with their reason, in the report and its text;
  - `--apply` changes none of them (the hand-set one moves, as the move to
    Free does anyway);
  - an unknown id is refused and nothing changes.
- **Pauses:**
  - ending the 3-member subscriber onto Free's 1 seat refuses without
    `--allow-pause`, and nothing changes;
  - with it, the subscriber ends and 3 members are paused (audit
    `RELEASE_SUBSCRIPTION_ENDED`, `TEAM_LOCKED_SEAT_DROP`);
  - a custom-tier organisation over its own seats is reported and never
    paused or changed.
- **Ndofire like everyone:** a hand-set Ndofire moves to Free. It is
  refused while it would be paused, then paused with `--allow-pause`,
  audited.
- **`--apply` needs a super admin as `--actor`** (with `--end-now`).

`tests/payments/subscription-payments.test.ts`: the full-refund test also
checks the refund's `SUBSCRIPTION_TIER_CHANGED` row (reason `REFUNDED`). No
test checked it before, and the shared path now writes it.

**Revert-and-fail:** 26 mutations, all caught.

- In the script:
  - custom tier not excluded;
  - a named custom tier ended;
  - internal not excluded;
  - `--end-now` ending nothing;
  - ids ending everyone;
  - `all-subscribed` ending nothing;
  - the dry run applying when an actor is given;
  - no pause gate;
  - the end audited as a move;
  - the end not audited;
  - the before state left out;
  - Paystack called;
  - not settled on Free;
  - left flagged for the sync;
  - no warning;
  - an unknown id accepted;
  - a named exclusion not reported;
  - the Ndofire special case put back;
  - a custom tier over its seats paused;
  - `--allow-pause` pausing nobody;
  - an ended organisation predicted on its old plan;
  - an empty `--end-now` accepted.
- The shared path's plan-hold cancel removed: caught by the release test
  and by `ticket-14-sms-fulfilment.test.ts` (the refund).
- Its ledger row dropped for the release, or for the refund: caught by the
  release test and the new refund assertion.

**Full suite** (on mains power, PC and screen kept awake, no sleep events 42/506/507 between 10:35 and 10:47): 215 files (212 passed, 1 failed, 2 skipped); 2,271 tests passed, 10 skipped, 2 failed, the 2 known db-guard tests only.

**`npm run db:check-drift`:** no drift (no migration this round).

**Dry run on the local (test) database**
(`NODE_ENV=test PRISMA_TEST_ADAPTER=pg npx tsx prisma/release-ticket-14.ts --end-now all-subscribed`):
5 organisations, no subscription or custom tier there.

- The internal one (stored Elevate) is "internal organisation, unchanged".
- Two test tenants stored as Elevate with no subscription move to Free.
- Two Free ones are unchanged.
- 0 subscriptions ended, nobody paused.

`--end-now evelope_internal` reports it as skipped ("internal
organisation, unchanged"), exit 0. `--end-now nope` is refused, exit 1.

## Open items / next

- Levy, at release:
  1. assign custom tiers to any organisation that should keep more than
     Free (Ndofire too, if it should);
  2. disable the subscriptions in the Paystack dashboard;
  3. the dry run with `--end-now all-subscribed`: no WARNING line;
  4. `--end-now all-subscribed --apply --actor <email>`.
- An ended subscription isn't refunded. Any part-period credit is Levy's
  call, outside the script.
