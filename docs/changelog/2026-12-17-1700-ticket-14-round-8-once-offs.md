# Ticket 14, Plans and subscriptions: Round 8 (once-offs replace Event Passes, Part D)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 8, Part D: once-off subscriptions
replace Event Passes.

## Branch

`feat/ticket-14-round-8-once-offs`, from `dev` (b79a762: Rounds 7, 7b and
7c merged, up to date with `origin/dev`). Merged into `dev`.

## Status

Done, merged into dev. The defaults in the brief are built as written; every
choice below was confirmed by Levy (20 Dec). Full suite 2,249 passed, only the 2 known db-guard failures;
26 revert-and-fail mutations all caught; `npm run db:check-drift` passes.

## Brief

As given (2026-12-17), in short.

**The rule.** A once-off is bought on the Subscriptions page as a one-time
Paystack payment, matched to a tier: Spark R299, Celebrate R599, Elevate
R1,099. It gives that tier's full limits (seats, active events, invitation
credits, commission) for 30 days from the day of purchase. Prices live in
code next to the subscription prices (decision 14). The Event Pass purchase
and payment flow is reused, moved to the organisation (no event). A new
Event Pass is refused with `EVENT_PASS_RETIRED`; active passes keep working
until their event ends; the Event Pass settings table stays, unused. When a
once-off ends, the organisation drops back to its plan and Round 4 applies
(`applySeatDrop`); the hourly job catches the end. A purchase creates a
fulfilment request (Round 7b) with its plan SMS held until Levy marks it
replenished, like a subscribe.

**Defaults to confirm or change:**

- While a once-off is active, the plan is the higher of the subscription and
  the once-off.
- One once-off at a time. The same tier again extends it by 30 days from its
  current end. A higher tier replaces it from now: the unused days aren't
  refunded, and the screen says so. A lower tier than the active one, or one
  not higher than the paid subscription, is refused
  (`ONCE_OFF_NOT_AN_UPGRADE`).
- Credits: a once-off's credit period runs from its purchase date; when it
  ends, the plan's own anchor takes over again.
- Whenever `applySeatDrop` pauses anyone and nobody triggered it (a once-off
  or paid period ending, a custom tier expiring), the creator is emailed
  once: the plan they're now on, how many were paused, and a link to Team >
  Users to reinstate up to the limit. An account email; no credits used.

**Build:** an additive migration; purchase routes and a quote; an idempotent
webhook creating the fulfilment request; the effective plan and credit
period; the end through the hourly job, plus the creator email;
`EVENT_PASS_RETIRED`; `GET /api/config/plans` with each tier's once-off
price. Tests by revert-and-fail, the full suite, `npm run db:check-drift`.

## Audit summary

### 1. The Event Pass flow, and what moves to the organisation

`event-pass.service.ts` sells a pass (and SMS bundles) per event:
`lockPaymentScope` plus a 30-minute pending reuse (else 409
`PAYMENT_ALREADY_PENDING`); an `*_INITIATED` ledger row with the purchase;
Paystack called after that transaction; confirmation only inside a payment
transaction (webhook, reconcile, stale sweep) under the purchase's row lock,
only from `PENDING` or `FAILED`; a wrong amount goes `UNDER_REVIEW`
(`recordAmountMismatch`), a late abandoned checkout is a duplicate
(`recordDuplicatePayment`); the hourly stale sweep; refunds and lost
chargebacks through `payment-adjustment`'s `findOriginal` and `takeBack`.

`EventPassPurchase.eventId` is required, so the pass tables can't hold an
organisation-wide purchase. Round 7's `credit-purchase.service.ts` is that
same flow already moved to the organisation (`credits:<tenantId>` scope, the
`canBuyCredits` buyer rule), so it is the template: a new
`OnceOffPurchase` table and `src/modules/once-off/`, built on it line for
line.

### 2. Combining a subscription, a custom tier and a once-off

`resolvePlanIdentity` (`effective-plan.util.ts`) is the one place the plan
is decided: a current custom tier first, else the standard tier billing
gives (`resolveEffectiveTier`). The once-off joins at the standard step
only: `resolveStandardTier` (new, `once-off-state.util.ts`) takes the higher
of billing and an active once-off, a tie going to billing. Custom tiers
still come first. The current once-off is three columns on `Tenant`, so
resolution stays pure and every existing caller of the plan (seats, events,
credits, capabilities, commission, the Event Pass floor in
`resolveEventEntitlement`) sees it without a second query. Commission
follows the tier in force.

### 3. Credit periods switching to a once-off and back

Plan usage is counted per `MessageCreditUse.periodStart`; bought credits are
lots, independent of periods. While a once-off is the plan in force, its
periods are 30-day blocks from `onceOffStartsAt` (cut at its end): a new
`periodStart`, so a fresh allowance, never mixed with the plan period's
usage. When it ends, `resolveCreditPeriod` falls back to the plan's own
anchor (`resolveCreditPeriodAnchor` ignores the once-off), so that period
resumes with the usage it already had: nothing refills twice. Lots are never
touched, so no bought credit is lost. The plan SMS hold works per
`periodStart`, so a once-off's hold is its own.

### 4. Where Event Passes are sold or shown to organisers (evelope-front)

- `events/event-pass/*`: `pass-purchase`, `event-pass-panel`,
  `sms-bundle-purchase`, `pass-callback`, `sms-bundle-callback`.
- The shared `event-pass-gate`, used in `manage-event.html` (line 177) and
  `event-wizard.html` (line 342).
- `guests-tab.html` line 56 (`app-event-pass-panel`).
- `tenant-shell.routes`: `billing/event-pass/callback` and
  `billing/event-pass/sms-bundle/callback`; `events.routes`:
  `PassPurchase`.
- `pricing-page.ts`: the pass tiers and their commission (from
  `GET /api/config/ticket-commission`, `eventPasses`).
- `tier-gate.service`, `event-pass.service` and its models.
- The terms-of-service content.
- `admin/event-passes` (super admin).

Team > Users is `/user-management`; Subscriptions is `/subscription`.

## Decisions

### The brief's defaults, built as written (17 Dec)

- The plan is the higher of the subscription and the once-off; a tie is the
  subscription's (so a once-off of the same tier as the subscription changes
  nothing and isn't "in force").
- One at a time: same tier extends 30 days from its current end (its start
  kept, so its credit blocks run on); a higher tier replaces it from now
  (the old purchase marked `supersededAt`; the quote's `notice` says the
  unused days aren't refunded); a lower tier than the active one, or one not
  above the paid subscription, is 409 `ONCE_OFF_NOT_AN_UPGRADE`.
- Credits: 30-day blocks from the purchase; the plan's own anchor after.
- The creator email, once per drop, when nobody triggered it.

### Built this way (confirmed by Levy, 20 Dec)

- **A custom tier refuses a once-off:** 409 `ONCE_OFF_ON_CUSTOM_TIER`
  (decision 13: no once-offs on custom tiers). A once-off bought before a
  custom tier was assigned stays recorded and applies again if the custom
  tier ends first.
- **Who buys:** tenant admins and the creator (`canBuyCredits`, the
  credits rule), 403 `ONCE_OFF_PURCHASE_FORBIDDEN` otherwise; 400 for a
  super admin. Event admins can read `GET /api/once-offs`.
- **Spark's once-off is sold whether or not Spark's Paystack plan codes are
  set** (a one-time payment needs no plan code).
- **The rule is decided again at payment**, under the organisation's row
  lock. NEW starts at the confirmation. A checkout that can no longer be had
  when it is paid (a higher once-off or subscription by then, or a custom
  tier) grants nothing: `UNDER_REVIEW`, a `NOT_GRANTED` mismatch, a
  `PAYMENT_AMOUNT_MISMATCH` ledger row with `reason: NOT_GRANTED` (billing
  history shows "Payment under review: once-off plan"), and a payment alert
  asking Levy to refund it.
- **A late abandoned checkout** of the same tier paid after a newer one was
  paid is a duplicate (`PAYMENT_DUPLICATE`), as for credits.
- **SMS bundles are retired too:** 410 `SMS_BUNDLE_RETIRED` (decision 15:
  SMS bundles close with Event Passes; organisations buy SMS credits).
  Passes and bundles already bought, and checkouts started before, still
  confirm, reconcile, sweep and refund as before.
- **Refund or lost chargeback** of a once-off: its days still to come are
  taken away (the end moves back by them; later extensions keep their own
  days, moved earlier); none left, it ends now. Its fulfilment request is
  cancelled if still `PROCESSING`. The seat drop applies after the commit
  with **no creator email** (the refund triggered it). A replaced once-off
  is not restored when its replacement is refunded. Effects:
  `ONCE_OFF_ENDED`, `ONCE_OFF_SHORTENED`, `ONCE_OFF_NOT_CURRENT`.
- **A replaced once-off's request** still `PROCESSING` is left as it is
  (Levy can still mark it, or not).
- **Which drops email the creator:** the once-off end (hourly), a paid
  period settled on Free (hourly settle, the sync and the
  `subscription.disable` webhook), and the hourly seat sweep (which catches a
  custom tier expiring and anything an inline call missed). Not a subscribe
  (the customer's own choice), a refund, or a super admin's change (their
  audit entry is the record).
- **Active Event Passes** keep their existing rule: they apply until 30 days
  after the event's last day (the grace that was already there).

## Changes

### Migration

`20261217170000_ticket_14_round_8_once_offs`, additive: `LedgerEntryType`
gains `ONCE_OFF_PURCHASE_INITIATED`, `_SUCCEEDED`, `_FAILED`;
`FulfilmentRequestKind` gains `ONCE_OFF`; a new enum `OnceOffPurchaseKind`
(`NEW`, `EXTEND`, `REPLACE`) and table `OnceOffPurchase` (tenant key, cascade
like the other purchase tables); `Tenant` gains nullable `onceOffTier`,
`onceOffStartsAt`, `onceOffEndsAt`; `FulfilmentRequest` gains a nullable,
unique `onceOffPurchaseId`. Nothing is dropped, retyped or written. Applied to
the local `evelope_test`.

### Backend

New:

- `src/modules/once-off/`: `once-off.repository.ts`, `once-off.service.ts`
  (the rule `planOnceOff`, quote, checkout, confirm, fail, reconcile, take
  back, the hourly end, the stale sweep), `once-off.router.ts` at
  `/api/once-offs`.
- `src/modules/subscription/once-off-state.util.ts`: `isOnceOffActive`,
  `resolveStandardTier`, `currentOnceOffOf`.
- `src/modules/user/seat-drop-email.util.ts`: the creator email.

Changed:

- `effective-plan.util.ts`: `PlanIdentity` STANDARD gains `onceOff`; the
  tenant state gains the once-off columns.
- `credit-period.util.ts`: once-off periods; `withoutOnceOff`; the plan's
  anchor ignores the once-off.
- `event-entitlement.util.ts`: the pass floor includes the once-off.
- `seat-lockout.service.ts`: `notifyCreator`; the hourly sweep passes it.
- `subscription.service.ts`: settling on Free and the disable webhook pass
  `notifyCreator`; a subscribe's fulfilment request uses the subscription's
  own period; `GET /api/subscriptions` adds `onceOff`.
- `subscription-plans.config.ts`: `ONCE_OFF_PRICES_CENTS`, `ONCE_OFF_DAYS`.
- `subscription-plans-public.ts`, `feature-config.router.ts`:
  `onceOffPriceCents` per plan, `onceOffDays`.
- `tenant.service.ts`, `.types.ts`: `onceOff` on the tenant detail.
- `event-pass.service.ts`: `eventPassRetirement.assertOpen`, 410 for new
  passes and bundles.
- `fulfilment-request.*`: kind `ONCE_OFF`, `createForOnceOff`,
  `cancelForOnceOffPurchase`; the plan SMS hold includes once-offs.
- `payment-webhook.service.ts`: `charge.success` and `charge.failed` route
  to once-offs.
- `payment-adjustment.*`: once-offs found and taken back; three effects.
- `payment-maintenance.service.ts`: the stale sweep and the hourly end.
- `payment-mismatch.util.ts`, `payment-reconciliation.types.ts`:
  `recordUngrantedPayment`, mismatch kind `NOT_GRANTED`, product `ONCE_OFF`.
- `payment-ledger.repository.ts`, `billing-history-presenter.util.ts`:
  once-off rows in billing history ("Once-off plan purchased: Celebrate",
  "extended" for an extension).
- `payment-errors.util.ts`: pending details for a once-off.
- The narrow tenant selects that feed the plan (admin console, payment
  account, vendor, subscription) read the once-off columns.
- `app.ts`: the router.

### Unchanged

Subscriptions, custom tiers, Round 4's drop rule itself, Round 7's credits,
Round 7b's requests for credits and plans, the Event Pass tables and their
payments, `EventPassTierConfig`.

## Tests

`tests/plans/ticket-14-once-offs.test.ts`, 29 tests:

- the migration is additive; `GET /api/config/plans` prices;
- buying gives the tier's limits for 30 days and Free after (plan,
  `/api/tenants/me`, `/api/subscriptions`, `/api/once-offs`, ledger, billing
  history); only admins and the creator buy; an unknown tier is 422;
- extend, replace (with the notice), lower refused, not above the
  subscription refused, custom tier refused; decided again at payment (not
  granted, flagged); `planOnceOff` itself;
- higher-of with the subscription (tie to billing); custom tiers win; the
  event floor; credit periods from the purchase and back to the plan's
  anchor; bought credits untouched;
- the end: the hourly once-off step pauses the team and emails the creator
  once; a settled paid period and an expired custom tier email once; a
  super admin's drop emails nobody; the end is cleared only if unchanged;
- the webhook twice, plus a direct confirm and a reconcile, make one
  once-off, one request, one success row; the confirmation waits for the
  organisation's lock and decides from what is committed after it (the
  lock held in the test); a second tier while pending is 409;
- the fulfilment request: SMS `PROCESSING` with the plan SMS held, released
  when marked replenished; no SMS `AUTO_APPROVED`;
- new passes and bundles 410, an active pass still active;
- a refund ends it, cancels the request, pauses without the creator email;
  a refunded extension takes only its own days.

Revert-and-fail, 26 mutations, each run against the file and restored; all
caught: the once-off ignored in the plan; a tie to the once-off; once-off
before the custom tier; extend from now; the subscription's tier allowed;
lower tier allowed; custom tier allowed; replace keeping the old; no
re-decision at payment; credit periods ignoring the once-off; the end, the
settle and the sweep each without the creator email; the email despite an
actor; confirm not idempotent; confirm without the tenant lock (first
survived through the webhook, whose earlier handlers wait on the row; the
test now drives the confirmation directly); the request never `PROCESSING`;
the once-off SMS not held; passes or bundles still sold; the refund keeping
the request or the days; the refund not routed; the end clearing unguarded;
no public price; the event floor ignoring the once-off.

Existing tests updated: the suites that start Event Pass or SMS bundle
checkouts to test their payments reopen sales for the test
(`tests/helpers/event-pass-sales.ts`, a spy on `eventPassRetirement`):
`payments-off-routes`, `ticketing-off-payments`, `event-pass-payments`,
`payments-followups`, `sms-bundle-payments`, `subscription-state`,
`webhook-and-reconciliation`, and the SMS range check in
`frontend-rule-parity`. Shapes: `custom-tier-plan` (`onceOff: false`),
`ticket-14-public-plans` and `ticket-14-round-7c-reads` (the new keys),
`credit-period` and `ticket-14-settings` (hand-built tenants gain the
once-off fields).

Full suite (20 Dec, on mains power, kept awake, no standby during the run): 214 files (211 passed, 1 failed, 2 skipped), 2,249 tests passed, 10 skipped, 2 failed: only the 2 known `tests/auth/db-guard.test.ts` failures (`DATABASE_URL` unset locally). 892 s.

## Open items / next

- **Frontend round** (below).
- The pass and bundle code paths for new sales stay in place behind the
  410 for now; removing them (and the Event Pass settings screens) is a
  later clean-up once no pass is active.

### Notes for the frontend

- **Prices:** `GET /api/config/plans` adds `onceOffDays` (30) and, per plan,
  `onceOffPriceCents` (null for Free).
- **The Subscriptions page:** `GET /api/once-offs` returns `{ days, canBuy,
  current, options, purchases }`. `current` is `{ tier, startsAt, endsAt,
  inForce }` or null (`inForce` false when the subscription is at least as
  high, or a custom tier is current). Each option is `{ tier, priceCents,
  allowed, quote, refusal }`: show it disabled with `refusal.message` when
  not allowed.
- **Quote:** `POST /api/once-offs/quote { tier }` gives `{ tier,
  amountCents, currency, days, outcome: NEW|EXTEND|REPLACE, startsAt,
  endsAt, replaces: { tier, endsAt, unusedDays } | null, notice }`. Show
  `notice` before a replacement ("Elevate replaces your Spark once-off from
  today. Its 12 unused days are not refunded.").
- **Buy:** `POST /api/once-offs/purchase { tier }` gives `{ authorizationUrl,
  purchaseId, reused, amountCents, quote }`; Paystack returns to
  `/billing/once-off/callback` (a new route), which calls `POST
  /api/once-offs/purchases/:purchaseId/reconcile` and reads `{ status }`.
  Errors: 409 `ONCE_OFF_NOT_AN_UPGRADE`, `ONCE_OFF_ON_CUSTOM_TIER`,
  `PAYMENT_ALREADY_PENDING` (`details.pending.product` `ONCE_OFF`,
  `onceOffTier`); 403 `ONCE_OFF_PURCHASE_FORBIDDEN`; 422
  `ONCE_OFF_TIER_UNKNOWN`.
- **Showing the plan:** `GET /api/subscriptions` and `GET /api/tenants/me`
  add `onceOff`. `tier` / `subscriptionTier` stay the subscription's own;
  when `onceOff.inForce`, the plan in force is `onceOff.tier` ("Elevate
  once-off until 16 Jan"), and `planSettings` already reflect it. Anything
  that gates on the tier name (`tier-gate.service`) should use
  `planSettings`, or `onceOff.tier` when in force.
- **Event Passes:** remove buying passes and SMS bundles everywhere listed
  in the audit (the pass panel, the gate's upsell, the guests tab panel, the
  pass and bundle purchase pages, the pricing page's pass tiers, the terms).
  `POST .../pass/purchase` is 410 `EVENT_PASS_RETIRED`, `POST
  .../pass/sms-bundle/purchase` 410 `SMS_BUNDLE_RETIRED`. Keep showing an
  active pass (`GET /api/events/:id/pass`) and the callbacks for checkouts
  already started.
- **Billing history:** "Once-off plan purchased: Celebrate" (or "extended"),
  "Once-off plan purchase failed"; a payment not granted shows "Payment
  under review: once-off plan".
- **Super admin:** fulfilment requests of kind `ONCE_OFF` (label "Once-off
  plan"; description "Elevate once-off (extension, 30 days to 2027-01-16),
  with 100 SMS a period"). Payment mismatches gain kind `NOT_GRANTED` ("Paid
  but not granted: refund"). Refund effects `ONCE_OFF_ENDED`,
  `ONCE_OFF_SHORTENED`, `ONCE_OFF_NOT_CURRENT`.
- **The creator email** links to `/user-management`.
