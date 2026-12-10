# Ticket 14, Plans and subscriptions: Rounds 1 and 2 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions, frontend: the screens for backend
Round 1 (`2026-12-09-1709-ticket-14-round-1.md`) and Round 2
(`2026-12-09-1821-ticket-14-round-2.md`), from their "Frontend" open items.
Ships together with the backend branch `feat/ticket-14-round-2-free-plan`.

## Branch

`feat/ticket-14-rounds-1-2-frontend`, from `dev` (1b1ae6b). Worked in a git
worktree at `eventgenie-front/tmp/t14` (ignored by the repo, node_modules
junctioned in), because a backend session was open on this machine; the main
checkout was left on `dev`, clean. Not committed.

## Status

Done: built and tested, full suite green. Not committed. Synced to the
backend branch `feat/ticket-14-round-2-free-plan` (this file and its index line).

Follow-up 1 (prices from the backend, 10 Dec, after the backend's Round 2b was
committed as f401924): done, see "Follow-ups" at the end. Every plan price now
comes from the public `GET /api/config/plans`; the frontend keeps none.

## Brief

As given (2026-12-10), in short:

- First: copy STEERING.md and docs/changelog/ from the backend branch
  `feat/ticket-14-round-2-free-plan`, check with cmp and SHA-256, read the
  Round 1 and Round 2 changelogs (their frontend items are the brief), start
  this changelog and its index line.
- Round 1:
  1. Super admin, standard tier and custom tier forms: four number fields,
     Seats, Email credits / period, Reminder rounds / period, Announcements /
     period. Empty means unlimited and 0 means none, said in plain words.
     Saved through the existing tier endpoints.
  2. Super admin, tenant view: the account's creator, read-only.
  3. The four new `/me` `planSettings` keys in the frontend models; nothing
     needs to show them to organisers yet.
- Round 2:
  4. `SubscriptionTierName` gains FREE. Every 'SPARK' that means the free plan
     becomes FREE, including the subscription page, its status banner and the
     ranks (FREE 0, SPARK 1, CELEBRATE 2, ELEVATE 3). "The free Spark plan"
     becomes "the Free plan".
  5. Prices and labels: FREE at R0, named "Free". Spark's prices from the
     plans endpoint; Spark shown as a paid plan only when the endpoint's
     `offered` map says it's for sale.
  6. Pricing page: a Free card with Spark's current content, and a Spark card
     only when Spark is offered.
  7. Grant modal: tiers FREE, CELEBRATE, ELEVATE.
  8. Super admin tier screen: both the FREE and SPARK rows, editable like the
     others.
- Tests and rules:
  9. The ~48 spec files that mean the free plan on FREE, nothing weakened. New
     specs, each reverted to see it fail: the four super admin fields (empty,
     0, a number); the creator, read-only; Free at R0; Spark hidden when not
     offered and shown when offered; ranks; grant modal tiers; both rows in the
     super admin.
  10. Plain words; 360px, 390px and laptop width; no change to Celebrate or
      Elevate behaviour.
  11. Full frontend suite, 0 failures expected.
- Sync to the backend by the STEERING rule, onto
  `feat/ticket-14-round-2-free-plan` itself (not a docs branch, since both
  ship together): this file and its index line, then cmp and SHA-256 on
  STEERING.md and every changelog file. Only STEERING.md and docs/changelog/
  touched in the backend; nothing committed in either repo.

## Audit summary

- **Synced docs**: STEERING.md and all 13 changelog files copied from the
  backend's `feat/ticket-14-round-2-free-plan` (1928712, clean tree); 3 were
  new to the frontend (the Ticket 14 audit, Round 1, Round 2). Every file
  `cmp` identical; STEERING.md SHA-256 `246200b3…a07b28fe` in both. Both
  copies have LF line endings.
- **Prices** were a hand-kept copy of the backend's constants
  (`subscription-plans.config.ts`); nothing called `GET /api/subscriptions/plans`.
- **The plans endpoint is tenant-admin only** (`requireTenantAdmin` in the
  backend's `subscription.router.ts`). The subscription page (tenant admins)
  can read it. The public Pricing page can't: its visitors are mostly signed
  out, and a signed-out call is a 401, which this app reads as a session
  ending. No public endpoint gives Spark's price. The public
  `GET /api/config/ticket-commission` lists SPARK only while it's offered,
  but has no price.
- **`offered` is per period**: Spark may be sold monthly, yearly or both
  (`isPlanOffered(tier, period)`); Celebrate and Elevate are always true.
- **The super admin tier screen** lists whatever rows `GET` returns, so FREE
  and SPARK both show and are editable already; each card's heading is the raw
  tier code.
- **The creator** comes back as `creatorUserId` only (an id, or null). The
  tenant view already loads the organisation's users (archived ones left
  out), so the id can be shown as the person.
- **"Spark" meaning the free plan, outside the brief's list**: the custom tier
  panel on the tenant view ("then Spark"), the landing page FAQ, the features
  page, the Pricing page's intro line and the Terms of Service (section 3,
  twice). `custom-tier.model.ts`, `subscription.model.ts`,
  `subscription.service.ts`, `event-pass-plans.config.ts`,
  `ticket-sales-switch.ts` and the status banner have it in comments.

## Decisions

Made in this round (Claude, 2026-12-10), for Levy to confirm:

- **F-pricing-source. The public Pricing page asks the plans endpoint only
  while a tenant admin is signed in.** `GET /api/subscriptions/plans` is
  tenant-admin only, and a signed-out 401 would read as a session ending, so
  signed-out visitors (most of them) never see a Spark card, even once Spark
  is for sale. That is right today (Spark isn't offered) but not once it's
  priced: see Open items (the public price endpoint).
- **Spark's price is never in frontend code.** Free, Celebrate and Elevate
  keep their hand-kept constants (unchanged); Spark's price is only ever the
  endpoint's. Celebrate and Elevate don't read `offered` at all (always sold,
  as before), so the endpoint failing changes nothing for them.
- **Spark per period.** Spark shows on the subscription page's grid for the
  period on view only while that period is offered (or while it's the plan
  being paid for in that period); it can't be chosen for a period that isn't
  sold. The Pricing page's Spark card shows the monthly price with the year
  as a second line, or the year alone; "2 months free" only where the year
  costs exactly 10 months.
- **Spark's Pricing card says little**: "A paid plan between Free and
  Celebrate." and "Everything in Free". Its settings start as a copy of
  Free's (backend Round 2), so there is nothing more to list yet.
- **The four allowances** are shown on both super admin forms as one group,
  "Allowances", with one hint: "Leave a box blank for no limit. Enter 0 to
  allow none. These are saved now and not applied to organisations yet."
  On the cards: "Unlimited", "None" or the number. Whole numbers from 0 to
  2,147,483,647 (the backend's integer range), checked before sending.
- **The new `/me` keys are optional in the model** (`maxSeats`,
  `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod`), so
  a backend from before Round 1 still type-checks. Nothing reads them yet.
- **The creator** is shown as "Created by: name (email)", matched by id
  against the users list the tenant view already loads; "Not recorded" when
  null; "Someone no longer in the users list" when the id isn't in the list
  (archived users are left out of it); no line at all from an older backend.
- **The super admin tier screen** keeps the raw codes as headings (FREE,
  SPARK, …), sorts the rows by rank (Free, Spark, Celebrate, Elevate) and
  adds one line under FREE ("The free plan. New organisations start on it.")
  and SPARK ("A paid plan. It is for sale only once its price and Paystack
  plans are set.").
- **The Terms of Service wording** says "a Free plan and paid plans" and
  "moves to the Free plan" (it said "Spark (free)" and "moves to Spark",
  which would be wrong after the rename). The terms version was not changed:
  that is the backend's (`TERMS_VERSION`), and whether organisers must accept
  again is Levy's call.
- **Marketing copy**: the landing page FAQ ("The Free plan costs nothing…"),
  the features page ("Start on the Free plan…") and the Pricing intro ("Every
  account starts on the Free plan. Move to a paid plan from your dashboard…")
  say Free where they meant the free plan.

## Changes

All in `eventgenie-front/src/app/`.

### Models and services

- `core/models/tenant.model.ts`: `SubscriptionTierName` is `'FREE' | 'SPARK'
  | 'CELEBRATE' | 'ELEVATE'`; `PlanSettings` has the four new keys
  (optional); `Tenant.creatorUserId` (super admin's tenant view only).
- `core/models/subscription.model.ts`: `PaidSubscriptionTier` gains SPARK;
  `SubscriptionPricing` (the plans endpoint: `prices`, null where unpriced,
  and `offered` per paid plan and period).
- `core/models/subscription-plans.config.ts`: `SUBSCRIPTION_PRICES_CENTS` has
  FREE at 0, Celebrate and Elevate as before, and no Spark; `PAID_TIERS` with
  SPARK; `TIER_DISPLAY_NAME` with FREE "Free"; `TIER_RANK` (FREE 0, SPARK 1,
  CELEBRATE 2, ELEVATE 3, moved here from the subscription page);
  `planPriceCents` (Spark from the endpoint, the others from the constants);
  `isSparkOffered(period, pricing)` and `isSparkOfferedAtAll`.
- `core/models/subscription-tier.model.ts`: the four on
  `SubscriptionTierConfig` and its update payload; `ALLOWANCE_FIELDS` (keys
  and the backend's labels), `ALLOWANCE_MAX`, `ALLOWANCE_MESSAGE`,
  `ALLOWANCE_HINT`, `allowanceText`, `allowanceToText`, `allowanceFromText`.
- `core/models/custom-tier.model.ts`: the four on `CustomTierLimits`;
  comments (Free, Spark, Celebrate and Elevate; "After it, Free").
- `core/services/subscription.service.ts`: `getPlans()` (`GET
  /api/subscriptions/plans`); `lapsed` on FREE.
- `core/models/plan-settings.testing.ts`: the test tenant on FREE.
- Comments only: `event-pass-plans.config.ts`, `ticket-sales-switch.ts`,
  `subscription-status-banner.ts`.

### Organiser screens

- `features/tenant-shell/subscription/subscription.ts` and `.html`: reads the
  plans while payments are on; the grid is Free, Spark (only while offered
  for the period on view, or while it's the plan paid for in that period),
  Celebrate, Elevate; Spark's price from the endpoint; Spark can't be chosen
  for a period it isn't sold for; ranks from `TIER_RANK`; every SPARK meaning
  free is FREE (the "Free" badge, current plan, cancel target, downgrade and
  "Free Plan" buttons, pending checks, active subscription); "the free Spark
  plan" and "the Spark plan" are "the Free plan" (custom tier end, plan
  ending, downgrade and cancel messages, the scheduled switch and cancel
  toasts).
- `features/tenant-shell/subscription-status-banner/…html`: "the Free plan"
  (twice).

### Public pages

- `features/public/pricing-page/pricing-page.ts` and `.html`: `PLAN_COPY.FREE`
  is the free plan's lines (what Spark had); `PLAN_COPY.SPARK` new;
  Celebrate's "Everything in Free"; `PLAN_ORDER` FREE, SPARK, CELEBRATE,
  ELEVATE; `planCard(tier, pricing)` builds each card (null for Spark unless
  offered); `plans` is a computed; the plans endpoint read only while a tenant
  admin is signed in; the intro line says Free.
- `features/landing-page/…/landing-page.ts`, `features/public/features-page/
  features-page.html`, `features/public/terms-of-service/
  terms-of-service-content.html`: Free where they meant the free plan.

### Super admin

- `features/admin/subscription-tiers/subscription-tiers.ts`, `.html`, `.css`:
  the four on each card and in the edit form ("Allowances", one hint), checked
  as whole numbers 0 to 2,147,483,647, sent with the tier (blank as null);
  rows sorted by rank; the FREE and SPARK lines (`TIER_NOTE`).
- `features/admin/custom-tiers/custom-tiers.ts`, `.html`, `.css`: the four on
  each card and in the form, the same group, hint and check;
  `TierDraft`, `emptyDraft`, `tierToDraft`, `draftToPayload` carry them.
- `features/admin/tenant-detail/tenant-detail.ts`, `.html`, `.css`: "Created
  by" (`creatorLabel`), read-only; long values wrap.
- `features/admin/tenant-detail/tenant-custom-tier.html`, `.ts`: "then Free",
  "set back to Free".
- `features/admin/event-templates/grant-modal.ts`: `GRANT_STANDARD_TIERS`
  FREE, CELEBRATE, ELEVATE (exported).

### Unchanged

Celebrate and Elevate: prices, labels, the "2 months free" line, how they're
bought and switched. Nothing enforces or shows the four allowances to
organisers.

## Tests

### New (7 spec files, 46 tests, and a fixture)

- `features/admin/subscription-tiers/subscription-tiers.ticket-14.spec.ts`
  (7): the four on each card (Unlimited, None, a number); the form's fields,
  labels, values and hint; saving blank as null, 0 as 0 and a number as
  itself; -1, 1.5, words and 2,147,483,648 refused beside the field, nothing
  sent; FREE and SPARK rows shown, sorted, with their lines; SPARK and FREE
  each edited and saved to their own endpoint.
- `features/admin/custom-tiers/custom-tiers.ticket-14.spec.ts` (6): the same
  for custom tiers (cards, form, create, edit, refusals, draft helpers).
- `features/admin/tenant-detail/tenant-detail.creator.spec.ts` (6): "Created
  by" with name and email; read-only (no control in the line); "Not
  recorded"; an id not in the users list; the users failing to load; no line
  from an older backend.
- `features/admin/event-templates/grant-modal.tiers.spec.ts` (2): the
  standard tiers are Free, Celebrate, Elevate (no Spark); choosing Free sends
  `grantedTier: 'FREE'`.
- `core/models/subscription-plans.config.spec.ts` (6): Free at R0 and named
  "Free"; the ranks; Spark paid; no Spark price in code; Celebrate and Elevate
  prices never from the endpoint; when Spark counts as offered.
- `features/tenant-shell/subscription/subscription.ticket-14.spec.ts` (11):
  on Free ("Free", R0, no Spark while not offered); Spark offered (shown,
  priced from the endpoint, bought); monthly only (hidden on the annual view,
  can't be chosen there); annual price; the plans failing (no Spark,
  Celebrate as before); ranks (on Celebrate: Spark a downgrade, Elevate an
  upgrade, Free a cancel; on Spark: Celebrate an upgrade); on Spark once no
  longer offered; plan-ending wording; `lapsed` on FREE, not on SPARK.
- `features/public/pricing-page/pricing-page.ticket-14.spec.ts` (8): signed
  out (no plans call, no Spark); the Free card; tenant admin with Spark not
  offered, offered, and the call failing; super admin (no call); `planCard`
  per period, priced-but-not-offered, and Free, Celebrate, Elevate as before.
- `core/models/subscription-pricing.testing.ts`: the plans fixture.

### Updated: 46 spec files on FREE

`'SPARK'` meaning the free plan is `'FREE'` (tiers, statuses, grants, guest
limits, event plans, test ids and URLs); backend messages "The Spark plan …"
are "The Free plan …"; expected wording "Spark" meaning free is "Free" (the
Pricing card, Celebrate's "Everything in Free", the Terms, the billing
callback, the custom tier panel, the subscription page). `spark` helpers
renamed `free`. Nothing was loosened. Three checks were tightened:
`plan-summary.util.spec` also checks SPARK is named "Spark";
`event-wizard.plan-settings.spec` also refuses "Free" in the hint; the
payments-off checks in `landing-page.spec` and `marketing-pages.spec` also
refuse "Free plan". The two subscription specs answer the new plans request
(and `subscription.custom-tier.spec` checks it isn't made while payments are
off). `admin-feedback.spec`'s "Spark Events" is a company name and was left.

### Revert and fail

Each change below was made to the source, the Ticket 14 specs and
`marketing-pages.spec` run, and the file put back byte for byte (SHA-256
checked); git status was the same before and after. All 30 fail.

| # | Change broken | Fails |
|---|---|---|
| 1 | a blank allowance sent as 0 | tier and custom tier saves, draft helpers (4) |
| 2 | 0 shown as "Unlimited" | the cards (3) |
| 3 | tier save drops `emailCredits` | tier save |
| 4 | custom tier payload drops the four | create, edit, helpers (3) |
| 5 | tier allowance upper limit removed | tier refusals |
| 6 | custom tier allowance checks removed | custom tier refusals |
| 7 | tier rows not sorted | FREE and SPARK rows |
| 8 | SPARK row dropped | both rows; SPARK editable (2) |
| 9 | creator shown as its id | Created by |
| 10 | creator line made a button | read-only |
| 11 | "Not recorded" removed | no creator |
| 12 | Free not at R0 | config, subscription, Pricing (5) |
| 13 | Free named "Spark" | 16 tests |
| 14 | Spark ranked above Elevate | ranks, rows (4) |
| 15 | Spark always offered | config, subscription (4) |
| 16 | Spark offered without a price | config |
| 17 | a Spark price in code | config, subscription, Pricing (5) |
| 18 | subscription page never shows Spark | 3 |
| 19 | Spark sold whatever the period | monthly only |
| 20 | current plan on Free reads SPARK | 4 |
| 21 | active subscription test on SPARK | 3 |
| 22 | the "Free" badge on SPARK | on Free |
| 23 | "the free Spark plan" back on the page | plan ending |
| 24 | cancel message says "free Spark plan" | ranks |
| 25 | `lapsed` on SPARK | lapsed (2) |
| 26 | Pricing page without Spark | Spark offered |
| 27 | Pricing page asks the plans signed out | 3 |
| 28 | Pricing Spark card ignores `offered` | `planCard` (after a test was added) |
| 29 | Pricing intro says Spark | the Free card |
| 30 | grant modal offers SPARK | grant tiers |

Two needed a second look. 28 first failed only in an unrelated test
(`marketing-pages`' dark-mode logo, a one-off; it passed in every other run):
the fixtures never priced a Spark that wasn't offered, so a "priced but not
offered" case was added to the `planCard` test, and it fails now. 29's first
run gave no output (the test build stalled); run again, it fails.

### Layout (360px, 390px, 1280px)

A temporary harness (the real shells and pages, every API answered by
fixtures; deleted afterwards, `angular.json` restored) in headless Chrome:
the Pricing page signed out and as a tenant admin with Spark offered; the
subscription page on Free (monthly, annual, Spark not offered) and on
Celebrate; the tier screen and its edit form; the custom tiers list and form;
the tenant view with a long creator name and email. At every width: no
sideways scroll, nothing past the right edge, no console errors from these
screens. The tier edit form's inputs are 21px high and its "hidden from
tenants" markers 40×22, as before this change; the new fields match their
neighbours. (The harness's tenant view logged an error from the ticketing
controls panel, whose fixture the harness left empty; not from this change.)

### Full suite and checks

- `tsc -p tsconfig.app.json` and `tsc -p tsconfig.spec.json`: clean.
- `ng build` (production): exit 0, no warnings.
- `ng test --watch=false`, twice in a row (2026-12-10, the second ending 18:22): **282 files,
  2978 tests, 0 failures** both times (45 s and 39 s).

## Open items / next

- ~~Prices: the backend's Round 2b doesn't match this frontend~~ and ~~the
  public price endpoint~~: done in Follow-up 1. Every price now comes from
  `GET /api/config/plans`, and F-pricing-source no longer applies.
- **Levy:** confirm the decisions above (and Follow-up 1's), and whether the
  Terms wording change needs a new terms version (`TERMS_VERSION`, backend).
- **Ship together** with the backend's `feat/ticket-14-round-2-free-plan`:
  this frontend sends and expects FREE.
- **Later:** once Spark is given its own settings, its Pricing card lines and
  the upgrade wording ("Upgrade to Celebrate or Elevate") need Spark; the
  four allowances are shown to organisers when they're enforced (Round 3 on).

## Follow-ups

### Follow-up 1: prices from the backend (10 Dec)

**Brief.** After the backend's Round 2b was committed (f401924; decision D-R2b:
Spark R199 / R1,990, Celebrate R499 / R4,990, Elevate R999 / R9,990), copy
STEERING.md and docs/changelog/ again. Remove the frontend's own plan prices and
read every plan's prices and `offered` from the public `GET /api/config/plans`
on the Pricing page, the Subscription page and the Event Pass screens.
Signed-out visitors see Spark once it's offered. No price while loading or on
failure. Spark's card: "For one organiser running regular events." Fix the stale
R299 comment in pass-purchase.ts; the Event Pass gate's "from" price stays on
Celebrate (passes are replaced in Round 8). Free always shows its card on the
Pricing and Subscription pages, though the answer says `offered: false`;
`offered` only decides whether a paid plan can be bought.

**Sync in.** Round 2b's commit already carried this file and its index line.
Only `2026-12-09-1821-ticket-14-round-2.md` differed (its committed text); all
14 changelog files and STEERING.md were copied from the backend branch and
matched by cmp and SHA-256.

#### Decisions

- **FU1-a. One shared answer.** A new root `PublicPlansService` asks
  `GET /api/config/plans` once and shares the answer with every screen. It asks
  again after five minutes (the backend's own `max-age=300`) or after a failure.
  A failed refresh keeps the last answer. Supersedes F-pricing-source: the
  endpoint is public, so it's asked for signed in or out, and
  `/api/subscriptions/plans` is no longer called by the frontend
  (`SubscriptionService.getPlans` removed).
- **FU1-b. No price, never a guess.** While loading or after a failure, a paid
  card has no price, no "/month", no year line, and no "2 months free" anywhere.
  On the Subscription page its button is disabled and nothing paid can be
  chosen. A plan's price that isn't a whole number of 0 or more counts as no
  price. On failure, one line says so: on the Pricing page "We couldn't load the
  plan prices. Refresh the page to try again."; on the Subscription page "We
  couldn't load the plan prices, so a paid plan can't be chosen right now." with
  "Try again".
- **FU1-c. Free is R0 by definition.** Free's card shows "Free" (Pricing page)
  and R0.00 (Subscription page) even before the answer comes: it costs nothing,
  so that isn't a guess. It's never "offered", even if an answer said so;
  switching down to it ("Downgrade") never depends on the answer.
- **FU1-d. `offered` applies to every paid plan.** Spark's card shows only while
  offered (or while it's the plan being paid for). Celebrate's and Elevate's
  cards always show (the backend always offers them), but a period's price and
  its button show only while it's offered.
- **FU1-e. "2 months free" only where true.** The Pricing intro's "Pay yearly
  and get 2 months free." and the Subscription page's Annual badge show only
  while every paid plan sold yearly is priced at exactly 10 months; each
  Pricing card's year line says it per plan.
- **FU1-f. Event Pass screens.** The gate asks for the prices only once it
  opens with payments on (it sits closed on many pages). Its "Subscribe from
  …/month" stays on Celebrate's monthly price and is left out until the
  price is known. The purchase screen's repeat-buyer line ("Two passes cost
  more than a month of Celebrate (R499.00).") is shown only with the price
  known and only while it's true (two Small passes, R798, cost more than
  Celebrate's month). Pass prices themselves are unchanged constants.

#### Changes

- `core/models/subscription.model.ts`: `SubscriptionPricing` replaced by
  `PublicPlan` and `PublicPlans` (the endpoint's shape).
- `core/services/public-plans.service.ts` (new): `PublicPlansService`
  (`plans()`, `loading()`, `failed()`, `load()`).
- `core/models/subscription-plans.config.ts`: `SUBSCRIPTION_PRICES_CENTS`,
  `isSparkOffered` and `isSparkOfferedAtAll` removed. New `planPriceCents`,
  `isPlanOffered`, `isPlanOfferedAtAll`, `hasMonthsFree` and
  `yearlyMonthsFreeHolds`, all reading the answer.
- `core/services/subscription.service.ts`: `getPlans` removed.
- Pricing page (`pricing-page.ts`/`.html`): prices from the service for
  everyone; `planCard(tier, plans)` per FU1-c/d; `FREE_PLAN_LINE`; the failure
  line; the "2 months free" intro only when true; Spark's blurb "For one
  organiser running regular events."; the tenant-admin check and
  `AuthService`/`Role` use removed. A Spark card sold only by the year no
  longer shows Free's "Free for as long as you like" under its price (the
  template's old fallback).
- Subscription page (`subscription.ts`/`.html`/`.css`): prices and `forSale`
  from the service; a paid button disabled while it can't be bought; no
  "/ mo" without a price; the failure line with "Try again"; the Annual badge
  only when true.
- `shared/components/event-pass-gate/event-pass-gate.ts`/`.html`: per FU1-f.
- `features/events/event-pass/pass-purchase/pass-purchase.ts`: per FU1-f; the
  stale "R299" comment now says R499 and why the line is checked.
- `core/models/event-pass-plans.config.ts`: comment only.
- `core/models/subscription-pricing.testing.ts`: `PLANS_URL` is now
  `/api/config/plans`; `pricingFixture(sparkOffered)` answers as the backend
  does after Round 2b; `withPlan`, `SPARK_OFFERED`, `ok`.

#### Tests

- New: `public-plans.service.spec.ts` (4), `event-pass-gate.prices.spec.ts` (5),
  `pass-purchase.prices.spec.ts` (4).
- Rewritten for the endpoint: `subscription-plans.config.spec.ts` (9),
  `pricing-page.ticket-14.spec.ts` (12), `subscription.ticket-14.spec.ts` (16,
  5 more).
- Updated: `marketing-pages.spec.ts` (R499 / R4,990 on the page, no price
  constant kept), `pricing-page.ticket-commission.spec.ts` and
  `tier-gates.spec.ts` (answer the prices request),
  `subscription.payments.spec.ts` (the second visit reuses the answer),
  `pass-purchase.payments.spec.ts` and `organiser-forms.validation.spec.ts`
  (an HTTP test backend, or a stub, for the prices request).
- What the specs pin: Celebrate R499 / R4,990, Spark R199 / R1,990 and Elevate
  R999 / R9,990 from the endpoint, on both pages; Spark shown to signed-out
  visitors when offered and hidden when not; Free always shown at R0 ("Free" on
  the Pricing page); no price shown, and nothing paid can be chosen, while
  loading or on failure; the gate's and the purchase screen's Celebrate price
  from the endpoint.

**Revert and fail: 32 of 32 fail.** Each change was undone or broken one at a
time, the specs run, and the file restored byte for byte (SHA-256 checked); git
status was the same before and after.

| # | Mutation | Tests failing |
|---|---|---|
| 1 | Celebrate from a kept copy (R299 / R2,990) | 20 |
| 2 | Spark from a kept copy | 8 |
| 3 | Elevate's year shown at its month's price | 7 |
| 4 | A malformed price accepted | 1 |
| 5 | `offered` ignored (a priced plan is for sale) | 12 |
| 6 | Free offered when an answer says so | 1 |
| 7 | "Months free" always claimed | 3 |
| 8 | Service: no retry after a failure | 2 |
| 9 | Service: never asks again | 2 |
| 10 | Service: a failed refresh drops the last answer | 1 |
| 11 | Pricing: prices not asked for | 11 |
| 12 | Pricing: Spark never shown | 3 |
| 13 | Pricing: Spark shown when not offered | 4 |
| 14 | Pricing: Free hidden when not offered | 17 |
| 15 | Pricing: a guessed price while loading | 3 |
| 16 | Pricing: no failure line | 1 |
| 17 | Pricing: "2 months free" intro always | 3 |
| 18 | Pricing: Spark card's old wording | 1 |
| 19 | Subscription: Free hidden when not offered | 10 |
| 20 | Subscription: Free's price from the answer only | 2 |
| 21 | Subscription: a guessed price while loading | 2 |
| 22 | Subscription: paid plans for sale without an answer | 4 |
| 23 | Subscription: a not-offered plan still for sale | 2 |
| 24 | Subscription: Spark shown when not offered | 6 |
| 25 | Subscription: no failure line | 1 |
| 26 | Subscription: "Try again" does nothing | 1 |
| 27 | Subscription: "2 months free" badge always | 2 |
| 28 | Gate: Celebrate from a kept copy | 4 |
| 29 | Gate: a guessed price while loading | 2 |
| 30 | Gate: asks while closed | 1 |
| 31 | Pass purchase: Celebrate from a kept copy | 3 |
| 32 | Pass purchase: comparison not checked | 1 |

**Full suite and checks.**
- tsc (app and specs): clean. `ng build` (production): exit 0, no warnings.
- `ng test --watch=false`: the first run had 5 failures. Four were the new
  prices request left open or reaching the network in `tier-gates.spec.ts` and
  `organiser-forms.validation.spec.ts` (fixed above). The fifth was in
  `auth.team-invite.spec.ts`, which doesn't touch prices and passes on its own:
  the known flake under load. After the fixes, twice in a row (ending 19:16 and
  19:17): **285 files, 3003 tests, 0 failures**.
- Not re-run: the 360px / 390px / 1280px layout check. The new failure lines
  wrap (`flex-wrap`, the text at `flex: 1 1 220px`), and a card with no price
  keeps its layout; worth a look in the browser.

#### Open items

- **Levy:** confirm FU1-a to FU1-f. In particular FU1-c (Free shown at R0 before
  the answer) and FU1-d (Celebrate and Elevate cards stay when not offered,
  without a price or a button that works).
- The backend's `GET /api/subscriptions/plans` (tenant admins only) has no
  frontend caller now.
