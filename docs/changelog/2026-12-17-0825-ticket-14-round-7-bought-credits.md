# Ticket 14, Plans and subscriptions: Round 7 (buying extra credits)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 7: Part E, buying extra credits
(SMS, email, reminder rounds, announcement packs), plus removing "Max
guests / event" (`maxGuestsPerEvent`) from the API.

## Branch

`feat/ticket-14-round-7-bought-credits`, from `dev` (1244cdd, Round 6 and
its frontend changelog merged, up to date with `origin/dev`). Not
committed.

## Status

Done, not committed. Full suite: 2 failed (the 2 known db-guard
environment failures), 2,189 passed, 10 skipped; 25 of 25 mutations caught; no
schema drift.

## Brief

As given (2026-12-16), in short.

The rules:

- SMS: R1.50 each; R1.00 each for every SMS in an order of 1,000 or more.
  Minimum 25. One credit is one SMS part.
- Email: R0.20 each. Minimum 50.
- Reminder round: R0.10 per guest it reaches. Minimum R10.
- Announcement pack (5 announcements): R0.05 per guest per announcement.
  Minimum R15.
- Whole purchase: minimum R20.
- Every price and minimum is a super admin setting (audited), not code.
- Bought credits roll over, survive plan changes, and are used after plan
  credits.
- The backend recalculates the price; the frontend's preview is never
  trusted.

Audit first: which Paystack one-time flow to reuse; a guest-count cap for
bought rounds and packs; whether `credit-period.util` refills yearly plans
monthly; where `maxGuestsPerEvent` is still returned or accepted. Then:

- the price settings, with audit, and a public cached GET;
- a quote and a purchase (recalculated, minimums refused, Paystack
  checkout, an idempotent webhook adding bought credits and billing
  history);
- refunds and lost chargebacks removing only unused credits;
- only tenant admins and the creator can buy;
- `maxGuestsPerEvent` neither returned nor accepted (the column stays);
- fixing the yearly refill if needed.

Tests by revert-and-fail, the full suite, and `npm run db:check-drift`.

## Audit summary

### 1. The Paystack one-time flows

| Flow | Code | Scope | Grants |
|---|---|---|---|
| Event Pass | `event-pass.service.ts` `purchasePass` | one event | the pass (tier, dates) |
| SMS top-up (pass bundle) | `event-pass.service.ts` `purchaseSmsBundle` | one event, needs an active pass | `EventSmsBundle` rows |

Both use the same pieces: a row per checkout with a `cred_`-style
reference, `lockPaymentScope` (one pending checkout per scope, the same
order reused for 30 minutes, otherwise 409 `PAYMENT_ALREADY_PENDING`), the
ledger's INITIATED / SUCCEEDED / FAILED rows, the webhook confirming under
the row lock (only `PENDING` or `FAILED`), the amount check
(`UNDER_REVIEW` and the mismatch alert), reconcile from the callback page,
the hourly stale sweep, and refunds and disputes through
`payment-adjustment.service.ts`.

**Reused: the SMS top-up's pattern** (a quantity purchase, with its rule
for a FAILED checkout replaced by a newer PAID one), but scoped to the
organisation (`credits:<tenantId>`) in its own table, `CreditPurchase`. The
pass bundle itself is per event and needs an active pass, so it couldn't
be reused as is.

### 2. A guest-count cap for bought rounds and packs

There wasn't one. The ledger's bought balance was a single count (bought
minus every BOUGHT use), so neither a cap per purchase nor "a refund
removes only what is unused" could be told apart. Bought credits are now
**lots** (`MessageCreditLot`, one per line of a paid purchase), and every
BOUGHT use names its lot (`MessageCreditUse.lotId`). A round's or pack's
lot carries the guest count it was bought for (`guestCap`).

### 3. Yearly plans

`credit-period.util.ts` already refills monthly from the anchor, annual
plans included (its header says so, and `resolveCreditPeriod` counts
calendar months). No fix was needed; a test now proves twelve monthly
periods for an annual plan.

### 4. Where `maxGuestsPerEvent` was still returned or accepted

- `PLAN_LIMIT_KEYS` (`effective-plan.util.ts`), and so the custom tier
  input parsing and every resolved plan's `values`;
- `TIER_LIMIT_LABELS` ("Max guests / event", the tier editor's 422);
- the tier config DTOs and repository (create, update, and every row
  returned);
- custom tier rows;
- `PlanSettings`: `/api/tenants/me` `planSettings`, and an event's
  `plan.settings` (set to `guestLimit.limit` there);
- `GuestLimitInfo.tenantLimit`;
- the Event Pass settings: `GET /api/admin/event-pass-tiers` returned
  `guestCap` (`EVENT_PASS_GUEST_CAP`).

`/api/config/plans` never returned it.

## Decisions

### Built this way

- **Lots.** A paid purchase creates one lot per line (`quantity` = the
  credits: SMS and emails as bought, a round per round, five per pack).
  Lots never expire and aren't tied to a plan or period, so they roll over
  and survive plan changes.
- **Plan first, then bought** (unchanged `allocateCredits`). Among bought
  credits, the old Event Pass bundle pool (rows with no lot) first, as
  before, then lots, oldest first.
- **The guest cap.** A bought round or announcement covers a send reaching
  up to its lot's `guestCap`. The send uses the smallest cap that covers
  it, then the oldest, so larger lots stay for larger sends. If bought ones
  exist but none is big enough, the refusal is `CREDITS_INSUFFICIENT` and
  its shortage carries `guests: { reach, largestBought, moreNeeded }`
  ("your bought announcements cover up to 2 guests, so 1 more guests are
  needed"). The cap only applies to bought rounds and announcements, never
  the plan's.
- **The order names one guest count per type** (`reminderRounds: {
  quantity, guests }`, `announcementPacks: { quantity, guests }`), at most
  5,000 (the guest ceiling). Lines are limited to 100,000 credits, 1,000
  rounds or packs.
- **Prices** are one row, `CreditPriceSettings` (id `default`), with Part
  E's numbers as the defaults until the super admin saves others. Changes
  are audited (`CREDIT_PRICES_CHANGED`, `{ changed, before, after }`, only
  when something changed). Whole cents, 0 to 10,000,000; the SMS volume
  threshold and the SMS and email minimums at least 1.
- **The quote charges nothing** and isn't behind `payments`; the purchase
  and the reconcile are.
- **Who buys.** Tenant admins, and the organisation's creator whatever their
  role. Anyone else is 403 `CREDITS_PURCHASE_FORBIDDEN`; a super admin is
  400 (no organisation). Everyone who can read `GET /api/credits` still can.
- **A line for a switched-off feature** (SMS, announcements) can't be
  bought (422 `CREDIT_ORDER_NOT_OFFERED`).
- **Refunds and lost chargebacks.** Only a full refund or a lost chargeback
  takes back (a partial refund is recorded only, as for every product).
  Under the organisation's credit lock, each live lot of the purchase is
  closed: `removedQuantity` = what was unused, `usedAtRemoval` = what was
  used. Used credits stay used, so nothing goes below zero. If any had been
  used, Levy gets a payment alert ("Refunded credits had already been
  used"). The ledger's refund row records `effect: 'CREDITS_REMOVED'` with
  `{ removed, alreadyUsed }` per type. A purchase already taken back is left
  as it is (`ALREADY_TAKEN_BACK`).
- **`maxGuestsPerEvent`** is dropped from every response and silently
  ignored when sent (not 422), so editors that still send it keep
  working. The columns on `SubscriptionTierConfig` and `CustomTier` stay
  until after go-live. The Event Pass settings view loses `guestCap`.

## Changes

### Migration

`20261216213000_ticket_14_round_7_bought_credits`, additive:

- `LedgerEntryType` gains `CREDIT_PURCHASE_INITIATED`,
  `CREDIT_PURCHASE_SUCCEEDED` and `CREDIT_PURCHASE_FAILED`;
- `MessageCreditUse.lotId` (nullable, `ON DELETE SET NULL`), indexed;
- new tables `CreditPriceSettings`, `CreditPurchase` and
  `MessageCreditLot`, with their indexes and keys (cascading from the
  tenant).

Nothing is dropped, retyped or written.

### Backend

New, `src/modules/credit-purchase/`:

- `credit-pricing.util.ts`: the prices, parsing an order (quantities and
  guest counts only; anything else in the body is ignored), pricing it,
  the minimums and their messages.
- `credit-price-settings.service.ts` and `.router.ts`: read, validate,
  update and audit; `GET` and `PUT /api/admin/credit-prices` (super admin).
- `credit-purchase.repository.ts`, `.service.ts` and `.router.ts`: the
  quote, the checkout, the webhook's confirm and fail, reconcile, the take
  back, and the stale sweep's queries; `/api/credits/purchase`.

Changed:

- `message-credit.repository.ts`, `.service.ts`, `.types.ts`: lots, the cap,
  `lotId` on BOUGHT uses (copied by refunds), `boughtByGuests` on the round
  and announcement balances, `shortage.guests`, the reach passed through
  `check` and `reserve`.
- `email-send.service.ts`, `invite-dispatch.service.ts`,
  `announcement.service.ts`: pass how many guests a round or announcement
  reaches.
- Payments: `payment-webhook.service.ts` (confirm and fail),
  `payment-adjustment.*` (product `CREDITS`, effect `CREDITS_REMOVED`),
  `payment-ledger.repository.ts` and `billing-history-presenter.util.ts`
  (billing history: "Credits purchased: 30 SMS, 100 emails"),
  `payment-maintenance.service.ts` (the stale sweep),
  `payment-mismatch.util.ts`, `payment-errors.util.ts` (409 product
  `CREDITS`).
- `feature-config.router.ts`: `GET /api/config/credit-prices` (public,
  `Cache-Control: public, max-age=300`).
- `admin-audit.types.ts`: `CREDIT_PRICES_CHANGED`.
- `app.ts`: the two routers.
- `maxGuestsPerEvent`: `effective-plan.util.ts`,
  `guest-tier-enforcement.util.ts`, `plan-settings.util.ts`,
  `event-plan-view.util.ts`, `tier-limit-validation.util.ts`,
  `subscription-tier-config.type.ts` and `.repository.ts`,
  `custom-tier.types.ts` and `.repository.ts`,
  `event-pass-tier-config.service.ts`.

### Unchanged

The plan's credits and periods, the Event Pass SMS bundle, the order of
plan then bought, every other product's payment flow, and the 5,000 guest
ceiling.

## Tests

New: `tests/plans/ticket-14-bought-credits.test.ts` (29):

- **the migration** is additive;
- **prices:** every line's price, SMS at 999 (R1.50 each) and 1,000 (R1.00
  each), every minimum and the R20 total, a malformed order 422, the quote
  with its lines, problems and "after this purchase";
- **the purchase:** a price in the body ignored (Paystack asked for the
  settings' total); a minimum not met refused before anything is saved; the
  webhook sent twice, and redelivered with other bytes, grants once (one
  lot per line, one success row, billing history); a wrong amount grants
  nothing; one checkout at a time (the same order reused, another 409);
  reconcile confirms once, another organisation's 404;
- **using bought credits:** after the plan's, each naming its lot;
  surviving a plan change; oldest lot first;
- **the cap:** a round for 2 guests refused on 3 (with how many more) and
  used on 2; the smallest fitting round used; the same for announcement
  packs; a round bought through the real checkout;
- **refunds:** a full refund removes only the unused, records the used,
  alerts Levy, leaves a later purchase alone, and a lost chargeback after
  it takes nothing more; nothing used means all removed and no alert; a
  partial refund removes nothing; a lost chargeback removes the unused;
- **roles:** tenant admins and the creator buy; event admins read the
  balance but can't buy; a super admin 400; a vendor 403;
- **the price settings:** public and cached, the defaults until saved,
  super admin only, invalid values 422, every change audited, quotes and
  purchases use the saved prices;
- **`maxGuestsPerEvent` gone** from tier settings and custom tiers (and
  ignored when sent, the column untouched), `/api/config/plans`, the Event
  Pass settings (no `guestCap`), `/api/tenants/me` and an event's plan;
- **yearly plans refill monthly:** an annual plan's twelve periods, each a
  month, usage counted per month.

Changed to match:

- `custom-tier-plan.test.ts`, `event-detail-plan.test.ts`,
  `tenant-me-plan-settings.test.ts`, `ticket-14-free-plan.test.ts`: no
  `maxGuestsPerEvent` or `tenantLimit` expected (and checked absent where
  the test reads a response);
- `frontend-rule-parity.test.ts`: three tier limits, not four; a
  `maxGuestsPerEvent` sent is ignored, not 422;
- `ticket-14-credits.test.ts`: `credit-purchase.service.ts` added to the
  files that may use the credit service; rounds and announcements carry
  `boughtByGuests`;
- `ticket-14-reminders-announcements.test.ts`: `boughtByGuests` on rounds
  and announcements, and the Round 6 migration check now splits lines on
  CRLF too. It failed on a Windows checkout of that file before this round.

### Revert and fail

Each mutation was applied alone, the new suite run, and the file restored
(hash checked):

| # | Mutation | Failed |
|---|---|---|
| 1 | SMS volume price from 1,001, not 1,000 | 1 |
| 2 | SMS minimum dropped | 3 |
| 3 | email minimum dropped | 1 |
| 4 | reminder round minimum dropped | 1 |
| 5 | announcement pack minimum dropped | 1 |
| 6 | R20 order minimum dropped | 2 |
| 7 | a pack priced per guest, not per guest per announcement | 2 |
| 8 | a round priced per round, not per guest | 5 |
| 9 | the purchase ignores unmet minimums | 1 |
| 10 | the price sent by the client is used | 1 |
| 11 | the webhook confirms a purchase already paid | 1 |
| 12 | event admins can buy | 1 |
| 13 | the creator (not a tenant admin) can't buy | 1 |
| 14 | a refund removes used credits too | 2 |
| 15 | a purchase already taken back is taken back again | 1 |
| 16 | no alert when refunded credits had been used | 1 |
| 17 | price changes not audited | 1 |
| 18 | prices from code, not the setting | 1 |
| 19 | a bought use names no lot | 9 |
| 20 | bought used before plan | 1 |
| 21 | the guest cap ignored | 2 |
| 22 | best fit removed (oldest lot only) | 1 |
| 23 | `maxGuestsPerEvent` returned by tier settings | 1 |
| 24 | `maxGuestsPerEvent` returned by custom tiers | 1 |
| 25 | annual plans refill yearly | 1 |

Mutation 15 first survived: a redelivered refund is stopped by the webhook
dedupe before the guard. A lost chargeback after the full refund was added
to the refund test, and it is now caught.

### Drift

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly).

### Full suite

Run from PowerShell on mains power with the PC and screen kept awake
(17 Dec, 08:25 to 08:38, 749 s; no sleep or wake events in the System
log during the run; no vitest left running before it):

- Test files: 1 failed, 208 passed, 2 skipped (211; one more than the
  Round 6 run, the new `ticket-14-bought-credits.test.ts`).
- Tests: 2 failed, 2,189 passed, 10 skipped (2,201).
- The 2 failures are the known db-guard environment ones
  (`tests/auth/db-guard.test.ts`, "refuses to run when DATABASE_URL_TEST
  equals DATABASE_URL" and "... equals DATABASE_URL_DEV": `Invalid URL`
  from the local env), unrelated to this round.

An earlier run of the related suites (16 Dec) was interrupted overnight
by the PC sleeping; one Round 5 test timed out there and passed on the
rerun.

## Open items / next

- **Levy:** check the prices in the super admin (Part E's numbers are the
  defaults until saved).
- **After go-live:** drop the `maxGuestsPerEvent` columns.
- **Frontend round:** the buy-credits page, its callback, the super admin
  prices editor, and the cap wording (below).

### Notes for the frontend

- **Prices:** `GET /api/config/credit-prices` (public, cached 5 minutes)
  returns `{ smsUnitCents, smsVolumeUnitCents, smsVolumeMinQuantity,
  smsMinQuantity, emailUnitCents, emailMinQuantity, reminderRoundGuestCents,
  reminderRoundMinCents, announcementGuestCents, announcementPackMinCents,
  orderMinCents, currency, announcementPackSize, updatedAt }` (cents; an
  `updatedAt` of null means never saved). Use it for the preview only.
- **Quote:** `POST /api/credits/purchase/quote` with `{ sms?, email?,
  reminderRounds?: { quantity, guests }, announcementPacks?: { quantity,
  guests } }` returns `{ currency, lines, totalCents, orderMinimumCents,
  problems, ok, after }`. Each line has `{ type, creditType, quantity,
  guests, credits, unitCents, volumePrice, totalCents, minimum,
  meetsMinimum }`. `problems` are `{ code: 'LINE_BELOW_MINIMUM' |
  'ORDER_BELOW_MINIMUM', type, message }` with the message ready to show.
  `after` has `email`, `sms`, `reminderRounds` and `announcements`, each
  `{ adding, guests, unlimited, boughtNow, boughtAfter, availableNow,
  availableAfter }`. Show the server's total, never the preview's.
- **Buy:** `POST /api/credits/purchase` with the same body returns `{
  authorizationUrl, purchaseId, reused, amountCents }`. It is refused with
  422 `CREDIT_ORDER_BELOW_MINIMUM` (`details: { problems, totalCents }`),
  422 `CREDIT_ORDER_INVALID`, 422 `CREDIT_ORDER_NOT_OFFERED`, or 409
  `PAYMENT_ALREADY_PENDING` (`details.product: 'CREDITS'`, `details.credits`
  the pending lines). Paystack returns to `/billing/credits/callback`; call
  `POST /api/credits/purchase/:purchaseId/reconcile` there, which returns `{
  status }`.
- **Who:** show "Buy credits" to tenant admins and the creator only.
  Others get 403 `CREDITS_PURCHASE_FORBIDDEN`. Event admins still see the
  balance.
- **Balance:** `reminderRounds` and `announcements` in `GET /api/credits`
  gain `boughtByGuests: [{ guests, remaining }]`, largest first: what's
  bought, by the guest count it covers.
- **Refusals:** a round or announcement shortage may carry `guests: {
  reach, largestBought, moreNeeded }` when the bought ones cover fewer
  guests than the send reaches. The message already says so. Offer to buy
  for at least `reach` guests.
- **Billing history:** a new product `CREDITS` ("Credits purchased: 30 SMS,
  100 emails", "Credits purchase failed").
- **Super admin:** `GET` and `PUT /api/admin/credit-prices` (any subset of
  the fields; 422 `CREDIT_PRICES_INVALID` with the field's label).
- **Gone:** `maxGuestsPerEvent` from tier settings, custom tiers,
  `/api/tenants/me` `planSettings`, an event's `plan.settings` and the
  resolved plan; `tenantLimit` from `guestLimit`; `guestCap` from `GET
  /api/admin/event-pass-tiers`. Sending `maxGuestsPerEvent` is ignored.
