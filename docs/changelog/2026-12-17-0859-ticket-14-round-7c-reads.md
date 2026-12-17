# Ticket 14, Plans and subscriptions: Round 7c (three reads for the Round 7 frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 7c: three small read additions
the Round 7 frontend (the buy-credits page and the plan pages) needs.

## Branch

`feat/ticket-14-round-7c-reads`, a worktree under `.claude/worktrees/`,
from `dev` (68b99b0, Round 7 merged, up to date with `origin/dev`). Round 7b
was being built in the main checkout at the same time and was not touched.
Committed and merged into dev (merge commit `Merge ticket 14 round 7c into dev`).

## Status

Done; committed and merged into dev (17 Dec, at Levy's request). Full suite: 2 failed (the 2 known db-guard
environment failures), 2,198 passed, 10 skipped; 18 of 18 mutations
caught. No migration.

## Brief

As given (2026-12-17), in short:

1. `GET /api/config/plans`: each plan gains `maxSmsPerMonth`,
   `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod`,
   `maxSeats` and `maxEvents` (the `PLAN_LIMIT_KEYS` names), null meaning
   unlimited. Same 300 s cache. Nothing private, no custom tiers.
2. `GET /api/credits` gains `canBuyCredits`: true for tenant admins and the
   organisation's creator (`resolveCreatorUserId`, the purchase route's
   rule), false otherwise, through one shared check so the two can never
   disagree.
3. `GET /api/credits` gains `largestPendingGuests` (the most invited guests
   who haven't responded on any one of the organisation's active events)
   and `largestEventGuests` (the most guests on any one active event).
   Active as Round 3 counts it; 0 with none. Counting queries, not lists.

Tests revert-and-fail; the full suite on mains power, kept awake. No
migration. Don't commit.

## Audit summary

- `GET /api/config/plans` (`subscription-plans-public.ts`) read nothing from
  the database: prices from `SUBSCRIPTION_PRICES_CENTS`, offers from
  `isPlanOffered`. The plan settings live in `SubscriptionTierConfig`, and
  `resolveStandardPlan(tier)` already resolves a standard tier's values
  exactly as enforcement reads them (a missing row is unlimited), the way
  `/api/config/ticket-commission` uses it.
- The purchase routes' rule was private to `credit-purchase.service.ts`
  (`assertBuyer`): no tenant, 400; `TENANT_ADMIN`, allowed; the creator by
  `resolveCreatorUserId`, allowed; anyone else, 403
  `CREDITS_PURCHASE_FORBIDDEN`.
- `GET /api/credits` is `requireEventAdmin` (super admin, tenant admin,
  event admin), so a vendor never reads it (403).
- "Active" (Round 3, `eventRepository.countActive`): published, not
  archived, not finished (the derived COMPLETED: last live day ended);
  drafts and cancelled events never. `countActive` also leaves out events
  that have ever held an Event Pass, and granted events, because those
  don't use the plan's event limit.
- Credits are always the organisation's, whatever the event's plan
  (`planForEvent` in `message-credit.service.ts`): an Event Pass event's or
  a granted event's reminders and announcements use the organisation's
  rounds and announcements.

## Decisions

- 2026-12-17 (Claude, for Levy to confirm): the guest counts use Round 3's
  definition of an active event (published, not archived, not finished) but
  **include** Event Pass and granted events. Round 3 leaves those out of
  the event *limit*, not out of being active, and their sends use the
  organisation's credits, which is what these counts are for (sizing a
  purchase). Excluding them is a one-line change
  (`eventRepository.findActiveIds`).
- 2026-12-17 (Levy): every choice above and below confirmed as built:
  Event Pass and granted events count; guests counted as described; a
  super admin gets `canBuyCredits: false`; the vendor-creator gap (Open
  items) stays.
- 2026-12-17 (Claude): who counts as a guest. Both counts are of guests an
  organiser's message can be for: live (not archived), not a plus-one
  (covered by their host, never contacted), not a registration awaiting
  approval (nothing reaches them until approved). Ticket holders count as
  guests. "Pending" adds: a live invitation that reached them
  (`deliveredAt` set) and is still `PENDING`, and places that don't come
  from a ticket (`PLACES_FROM_RSVP`: a ticket holder counts as accepted),
  the same guests a reminder is for.
- 2026-12-17 (Claude): `canBuyCredits` is the caller's own answer. A super
  admin reading an organisation's credits with `?tenantId=` gets `false`,
  matching the purchase route's 400 (no organisation of their own).
- 2026-12-17 (Claude): the plan limits are flat fields on each plan, as the
  brief lists them, not a nested object.

## Changes

- `src/modules/credit-purchase/credit-buyer.util.ts` (new):
  `canBuyCredits(user)`, the one rule (no tenant: false; tenant admin:
  true; otherwise the creator by `resolveCreatorUserId`).
- `credit-purchase.service.ts`: `assertBuyer` refuses with
  `canBuyCredits` (still 400 with no organisation, 403
  `CREDITS_PURCHASE_FORBIDDEN` otherwise).
- `src/modules/subscription/subscription-plans-public.ts`:
  `PUBLIC_PLAN_LIMIT_KEYS` (the six names, typed against `PlanLimitKey`);
  `getPublicPlans` is async and adds each standard plan's six values from
  `resolveStandardPlan`. No custom tier is read.
- `feature-config.router.ts`: `/plans` awaits it, same
  `Cache-Control: public, max-age=300`, errors to `next`.
- `event.repository.ts`: the active-event rule is one helper
  (`activeEventIds`); `countActive` uses it with the pass and grant
  exclusions as before; `findActiveIds(tenantId)` uses it without them.
- `message-credit.repository.ts`: `largestGuestCounts(eventIds)`, two
  `groupBy` counts per event ordered by count, `take: 1`, so only the
  largest count comes back (no guest rows); 0 with no events.
- `message-credit.service.ts`: `getOverview(tenantId, viewer)`, the
  balance plus `canBuyCredits` and the two counts.
- `message-credit.types.ts`: `CreditOverview extends CreditBalance`.
- `message-credit.router.ts`: `GET /api/credits` returns the overview.

No migration, no schema change.

## Tests

`tests/plans/ticket-14-round-7c-reads.test.ts` (9 tests, new):

- plans: all six on every plan by their `PLAN_LIMIT_KEYS` names, values
  from the tier rows (0 kept as 0, unlimited as null; Elevate all null),
  the 300 s cache; only the four standard plans, no other key, the same
  answer signed in on a custom tier and none of its values present.
- `canBuyCredits`: a tenant admin (not the creator), the creator (an event
  admin), an event admin, each matching the purchase quote's 200 or 403 and
  the shared check; a vendor can't read `/api/credits` (403), and the
  shared check and the purchase route both say no; an event admin made
  creator flips to true; a super admin with `?tenantId=` false (purchase
  400).
- counts: two active events where the largest pending and largest total
  are on different events; finished, cancelled, draft and archived events
  (10 guests each) and another organisation's (20) not counted; the same
  for an event admin and a super admin; which guests count (accepted,
  declined, undelivered, ticket holder, archived invite: guests, not
  pending; archived guest, plus-one, awaiting approval: neither); an Event
  Pass event counts; 0 for both with no active event.

`tests/plans/ticket-14-public-plans.test.ts`: the exact-shape checks now
expect the six limit keys too (prices and offers unchanged).

Revert-and-fail, each mutation alone, the new file run: 18 of 18 caught.

| # | Mutation | Failed |
|---|---|---|
| M1 | creator rule dropped from `canBuyCredits` | 2 |
| M2 | `GET /api/credits` uses the role only | 2 |
| M3 | `maxEvents` left out of the plans | 2 |
| M4 | unlimited returned as 0 | 1 |
| M5 | finished events counted | 2 |
| M6 | any status counted (draft, cancelled) | 2 |
| M7 | archived events counted | 2 |
| M8 | Event Pass and granted events left out | 1 |
| M9 | undelivered invitations counted as pending | 1 |
| M10 | any reply counted as pending | 2 |
| M11 | ticket holders counted as pending | 1 |
| M12 | archived invitations counted | 1 |
| M13 | plus-ones counted | 1 |
| M14 | registrations awaiting approval counted | 1 |
| M15 | archived guests counted | 1 |
| M16 | the smallest event instead of the largest | 2 |
| M17 | every organisation's events | 4 |
| M18 | the purchase route back to its own role check | 2 |

Full suite: run in `evelope_test_r7c`, a scratch database beside
`evelope_test` (the other session's suite was running on `evelope_test`,
and these tests rewrite the four standard tier rows). It has dev's
migrations plus Round 7b's additive SQL, applied by hand (not recorded in
`_prisma_migrations`), because the shared `node_modules` Prisma client is
generated from 7b's schema.

The first full run (on mains power, kept awake, no sleep events) failed 3:
the 2 known db-guard environment failures and
`ticket-14-credits.test.ts`'s exact-shape check of `GET /api/credits`,
which this round broke by adding three fields; it now expects them
(`canBuyCredits: true`, `largestPendingGuests: 0`,
`largestEventGuests: 3`). The second full run: 2 failed (the 2 known
db-guard failures), 2,198 passed, 10 skipped; 210 of 212 files run, 2
skipped; no sleep events (System 506/507/42), on AC throughout.

## Open items / next

- ~~Levy to confirm the Event Pass and granted events decision above.~~
  Confirmed (Levy, 17 Dec).
- A vendor who is the organisation's creator could buy credits (the
  purchase route allows the creator whatever their role) but can't read
  `GET /api/credits`, which is event admins and up. Stays as is (Levy, 17 Dec).
- `evelope_test_r7c` can be dropped once this is merged.
- Frontend round: read `canBuyCredits` to show or hide "Buy credits", and
  use `largestPendingGuests` / `largestEventGuests` as the guest counts the
  calculator suggests for reminder rounds and announcement packs.
