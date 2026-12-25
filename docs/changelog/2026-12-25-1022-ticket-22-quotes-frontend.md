# Ticket 22, custom plan quotes: Round 2 (frontend)

## Ticket and round

Ticket 22: custom plan quotes and monthly invoices. Round 2, frontend: the
request's ticks, the super admin's price list, quote builder, quotes list
and quote page, the customer's quote page and its payment callback, on the
backend's Round 1 (`2026-12-24-2101-ticket-22-quotes.md`, merged into
backend `dev` as 4e75ede).

## Branch

`feat/ticket-22-quotes-frontend`, from `dev` (a1a9cbb, up to date with
`origin/dev`), in the worktree `eventgenie-front/tmp/t22`.

## Status

Approved by Levy (2026-12-25), decisions confirmed, with two changes: "Valid
until" in local time everywhere, and the screenshots kept in
`eventgenie-front/tmp/t22-shots` (see the follow-up below). Then committed
and merged into `dev`.

## Brief

As given (2026-12-25), in short.

**Read first:** the Round 1 changelog on backend dev (routes, decisions,
notes for the frontend). Audit the custom plan request form, the super
admin's custom tier requests and tiers screens, billing history and the
once-off payment callback pages for reuse. Stop and report if anything
doesn't fit.

**Build:**
1. Request form: a tick list from `GET /api/custom-tier-requests/options`,
   features and limits; limits are number fields with the current plan's
   value as a hint; the description as today; old requests still show.
2. Super admin price list under Plans: a price per feature (monthly) and per
   unit of each limit, with the unit shown ("per 100 SMS", "per 1 GB");
   clearing a price removes it; shown in rands, sent in cents.
3. Super admin quote builder, from a request (prefilled with its ticks) or
   for any organisation: the calculator's line items, unpriced items flagged
   as R0, the subtotal and an editable final price; a reason required when
   the final price differs; valid until defaulting to 14 days; Send. A
   quotes list with state filters; a quote's view with its history and
   payments; Withdraw asks first.
4. Customer (tenant admins only): their quotes under Subscription; the quote
   page `/billing/custom-plan/quotes/:id` (number, items, monthly price,
   valid until, "Accept and pay", "Decline" asking first); expired or
   withdrawn quotes show their state without buttons; the
   renewing-subscription refusal shows its message with a link to
   Subscription.
5. Callback `/billing/custom-plan/callback`: reconcile, then success (with
   the plan's end date), still processing, or failed with "Try again"; the
   Paystack back button never leaves the page stuck (the EG-77 pattern).
6. Billing history shows "Custom plan paid: quote EVL-Q-…".
7. Prices as "R1,500.00 a month", no VAT anywhere. Event admins and vendor
   admins see no quote screens.

**Rules:** existing components, the tier editor patterns and the shared
wording; 44px tap targets on touch, visible focus; 360, 390 and 1280px with
no sideways scrolling and no console errors.

**Tests:** revert-and-fail for each item and role; the full suite with 0
failures on mains power, kept awake; the build and spec typecheck clean; a
real run against a local backend on dev's code with a test `.env` (no real
keys, Paystack mocked, never live): request, price, quote, email link,
accept, mocked payment, the custom tier applied, billing history; plus
withdraw, decline, expired and the renewing refusal. Then the backend docs
sync. Don't commit.

**Levy's answers (2026-12-25, at the first stop):** wait for Round 1 on
backend dev (it was uncommitted then); drop "a vendor business ticks only
vendor features" (anyone ticks anything; vendor-only plans are Round 3); the
refusal code is `CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING`; the backend adds
`customTierEndsAt` to the reconcile answer and the paid quote, shown on the
callback's success and on a paid quote. The reuse list stood.

## Audit summary

First pass (stopped): Round 1 existed only as uncommitted work in the
backend checkout, so nothing was built until Levy confirmed the merge. On
4e75ede the Round 1 changelog was read again; its routes and notes matched
what had been planned, with `customTierEndsAt` now in both answers.

**Reused, as planned:**
- `custom-plan-request-modal.ts`: the request form (shared `field`/`check`
  forms library, `FieldError`, `SubmitButton`); the ticks and limits are new
  fieldsets in it.
- Admin `custom-tier-requests`: each request now shows what it ticked and
  asked, and links to "Price this" and its quotes.
- The tier editors' units: sizes typed in GB (Memory Hub) and MB (documents),
  as the tier editors do; the backend's labels say "(bytes)", so the
  frontend relabels them.
- The once-off callback (`once-off-callback`, `PaymentCallbackView`,
  `PaymentPoller`, `payment-callback-store.ts`, `checkout-return.ts`):
  the new callback is the same component pattern with its own storage kind
  (`customPlan`); the quote page has the once-off page's
  `CheckoutPendingNote`, `onPageRestored` (EG-77) and `PaymentRefusal`.
- `billing-history.ts`: reads `product`; `CUSTOM_PLAN` gets its label, the
  description is the backend's.
- `ConfirmModal` (caution) for Withdraw and Decline; `Badge`, `Skeleton`,
  `Button`; the toasts' shared wording.

**What didn't fit and how it was handled (no stop needed):**
- The options endpoint is tenant admins only (a super admin gets 403), so the
  builder's tick list comes from the admin price list, which lists every
  feature and limit.
- The price list's unit size is the backend's (not editable in Round 1's
  API), so it is shown, not edited.

## Decisions

1. **Where quotes live for the customer:** under Subscription's "Custom
   plan" section ("Your quotes", newest first; nothing shown when there are
   none). Each opens its page; an open one says "View and accept".
2. **Routes and roles:** the quote page (`customTiers`) and the callback
   (`payments`) carry `featureGuard` then `roleGuard`, tenant admins only
   (`TENANT_ADMIN_ONLY`, as Subscription), so event and vendor admins are
   sent to the dashboard (vendor admins on to their portal) before any quote
   call. The admin screens sit under the console's super admin guard.
3. **Size limits** are shown and typed in GB or MB (1024-based), as the tier
   editors; "(bytes)" labels are rewritten. The request form doesn't offer
   "unlimited"; the builder accepts "unlimited" in a limit (sent as `null`),
   and a blank limit is kept from the current plan (the calculator's
   `limitsFromCurrentPlan`, shown as "Kept from <plan>, not priced: …").
4. **Final price:** follows the subtotal until typed, with "Use the
   subtotal"; a reason is required only while it differs. "They'll see:
   R… a month" under it.
5. **Valid until** is a date (default today + 14; the latest day offered is
   364 days ahead, because the end of day 365 is past the backend's "365
   days from now"). Changed at approval: it is shown in local time (SAST),
   as the plan's end date, and the builder sends the END of the chosen local
   day as an instant (`endOfLocalDayIso`, e.g. `2027-01-08T21:59:59.999Z`),
   so the day picked is the day shown, the email (which prints the UTC date)
   shows the same day, and the quote expires at local midnight. Before, it
   sent the bare date (stored as the end of that UTC day) and showed it in
   UTC (as the
   email). `customTierEndsAt` is a moment, shown in local time.
6. **Decline** asks to confirm, with no reason field (the API's reason is
   optional); **Withdraw** asks to confirm, with an optional reason for the
   records.
7. **New quote** starts from a request ("Price this") or an organisation's
   page ("New custom plan quote", not for the internal organisation); the
   quotes list has no organisation picker. A new quote for a request says it
   replaces that request's open quote.
8. **History "who":** System for webhook and expiry entries, Super admin for
   sent and withdrawn, the organisation's name for accepted, declined,
   payment started and paid (Round 1's history carries the user id only).
9. **Wording:** "R1,500.00 a month" (`formatMonthlyPrice`), no VAT anywhere
   (not even "No VAT"); state names: Sent, Accepted, not paid, Paid,
   Expired, Withdrawn, Declined.
10. **Limit names:** an input says the unit typed ("Memory Hub storage per
    event (GB)", `planLimitLabel`); wherever a value or price shows its own
    unit ("5 GB", "per 1 GB": the price list, line items, a request's and a
    quote's items, the kept line) the name has none (`planLimitName`), so
    they never disagree. `maxVendorSpaces` is "Max vendors" ("per 1
    vendor"), as the tier editors, whatever the backend's label.
11. **The calculator's `currentPlanName`** comes as a tier code for a base
    plan ("FREE"): shown as its name ("Free"), a custom tier by its own
    name.

## Changes

New:
- `core/models/custom-plan-quote.model.ts` (types, units, wording, dates,
  states, codes) and `custom-plan-quote.testing.ts` (spec fixtures).
- `core/services/custom-plan-quote.service.ts` (customer: list, get, accept,
  decline, reconcile); `features/admin/services/custom-plan-quotes.service.ts`
  (prices, calculate, send, list, get, withdraw).
- `features/tenant-shell/subscription/custom-plan-quotes-list.ts` (Your
  quotes).
- `features/tenant-shell/custom-plan-quote/` (the customer's quote page).
- `features/tenant-shell/custom-plan-callback/custom-plan-callback.ts`.
- `features/admin/custom-plan-prices/custom-plan-prices.ts` (price list).
- `features/admin/custom-plan-quotes/` (list, builder, view; one stylesheet).

Changed:
- `custom-plan-request-modal.*`: features and limits from `/options`
  (loading, error with Try again), hints from the current plan, sent with
  the request; `FEATURES_INVALID`/`LIMITS_INVALID` reload the options.
- `subscription.*`: Your quotes under the Custom plan intro; each request
  lists what it ticked and asked (labels from `/options`, asked only when a
  request has ticks).
- `custom-tier.model.ts`, `custom-tier-request.service.ts` (`options()`),
  `payment-callback-store.ts` (`customPlan`), `billing-history.model.ts`
  (`CUSTOM_PLAN`: "Custom plan").
- `tenant-shell.routes.ts` (two routes), `admin.routes.ts` (the price list,
  and `custom-plan-quotes` with the list, `new` and `:id` as children),
  `admin-nav.config.ts` (Plans ▸ Custom Plan Prices, Custom Plan Quotes,
  after Requests).
- Admin `custom-tier-requests.*` (ticks shown, Price this, Quotes) and
  `tenant-custom-tier.*` (New custom plan quote, Quotes).
- Specs: three existing ones answer the new requests (`/options`, the quotes
  list) or provide a router.

No firebase.json change: `/billing/**` is already `noindex` on production
(crawl-files spec passes).

## Tests

**Specs** (Vitest, HttpTestingController). New: `custom-plan-quote.model.spec.ts`
(units, wording, dates, labels), `custom-plan-request-modal.ticket-22.spec.ts`,
`subscription.ticket-22.spec.ts`, `custom-plan-quote-page.spec.ts`,
`custom-plan-callback.spec.ts`, `custom-plan-prices.spec.ts`,
`quote-builder.spec.ts`, `custom-plan-quotes.spec.ts` (list),
`quote-view.spec.ts`, `custom-tier-requests.ticket-22.spec.ts`, and
`ticket-22-quotes.spec.ts` (routes and roles through the real route table:
event and vendor admins sent away from the quote page and callback with no
quote call; the admin routes and menu; the organisation's quote links;
billing history's "Custom plan"). Three existing specs updated (above).

**Revert-and-fail:** 33 mutations, one per item and role, each run against
its specs and the file restored; all 33 caught. Items 1 (ticks, limits and
the current-plan hint not sent or shown; the quotes list gone from
Subscription), 2 (clearing doesn't remove; unit not shown; a typing unit in
a price label), 3 (reason not required; valid until not 14 days; unpriced
not flagged; the kept line's tier code; the state filter ignored; Withdraw
not asking; no history; Price this without its request; quote links for the
internal organisation), 4 (Decline not asking; a closed quote keeping its
buttons; the renewing refusal not shown; Accept not leaving for Paystack; a
paid quote without its end date; the Back button leaving the page busy), 5
(no end date; no Try again; reconciling without a return from Paystack), 6
(the billing history label), 7 ("a month"; VAT mentioned on the builder;
the vendor limit named by the backend; the old vendor unit noun),
and roles (the quote page and the callback open to every role; the admin
menu without quotes). One first run of "callback: no end date" didn't
compile (it proved nothing) and was re-run with an edit that compiles:
caught.

**Full suite** (on mains power, the PC and screen kept awake): 386 files,
3,957 tests passed, 0 failures. The first full run had 2 failures, both
from this round and fixed: the Ticket 16 rename check found "vendor space"
in the unit text (now "Max vendors", "per 1 vendor", as the tier editors),
and the admin menu check counted `custom-plan-quotes/new` as a page (the
list, builder and view are now one route with three children).

**Build and typecheck:** `ng build eventgenie-front --configuration
development` clean (only NG02801, the prerender's `withFetch` notice dev
prints too); `tsc -p tsconfig.spec.json --noEmit` clean.

**Real run** against a local backend on dev's code (4e75ede, a detached
backend worktree), a scratch database with dev's migrations, and a test
`.env` with no real keys (a random JWT secret, a throwaway Firebase key, the
auth emulator answered by a local stand-in). **Paystack and Resend were
mocked** in the backend process (a `fetch` preload): Paystack's initialize
and verify were answered locally, the checkout was a stand-in page (Pay,
Fail, Cancel) on 127.0.0.1, every email was written to a file, and any other
outside host was refused (the storage job's Cloudinary calls were). The
frontend was the app's real routes in a harness, signed in as a tenant
admin, an event admin, a vendor admin and a super admin. Headless Chrome,
202 checks:
- Request: ticked SMS and Vendor public page, Max events 20, Max SMS 500;
  stored as `wantedFeatures`/`wantedLimits`; shown on Subscription and to
  the super admin by label.
- Prices: units shown ("per 100 SMS", "per 1 GB"); saved in cents (R500 as
  50000); clearing Email removed its row.
- Quote: "Price this" opened the builder with the request's ticks; four
  lines, subtotal R2,300.00; valid until 2027-01-08; Send refused without a
  reason; final R1,500 with a reason; sent as EVL-Q-2026-0001.
- Email: "Your custom plan quote EVL-Q-2026-0001", linking to
  `http://localhost:4300/billing/custom-plan/quotes/<id>`; the page showed
  "R1,500.00 a month", valid until 8 January 2027, no VAT.
- Accept and pay left for the stand-in checkout; the browser's Back
  (restored from the back/forward cache) showed the quote "Accepted, not
  paid", not busy, with "Continue to payment"; Cancel on the checkout gave
  "Payment cancelled. Nothing was charged." with Try again back to the
  quote; paying gave "Custom plan paid. Your plan runs to 25 January 2027.
  Your SMS credits are being set up…".
- The custom tier applied: "Custom plan EVL-Q-2026-0001" with SMS, Vendor
  public page, 20 events, 500 SMS, ending 25 January 2027; Subscription
  shows it; billing history "Custom plan · Custom plan paid: quote
  EVL-Q-2026-0001"; the paid quote "Paid on 25 December 2026. Your plan runs
  to 25 January 2027." with no buttons; the admin view's history (Sent,
  Accepted, Payment started, Paid) and payment.
- Withdraw asked first (nothing changed until confirmed), then Withdrawn
  for both sides; the Withdrawn chip filtered the list to it. Decline asked
  first, then Declined. An expired quote (its valid-until moved into the
  past in the database, the run's one shortcut) showed Expired. With a
  renewing subscription set on the organisation, Accept showed "Your
  subscription renews automatically. Cancel its renewal first, then accept
  this quote." with Go to Subscription, still on the quote.
- Event and vendor admins on the quote page, the callback and Subscription
  were sent to the dashboard and their portal, with no quote call.
- Every page at 1280, 390 and 360: no sideways scrolling, no console errors;
  focus rings by real Tab presses on the request ticks, price fields,
  builder fields, list chips, the quotes link and Accept and pay. Tap
  targets: every element this round adds is 44px; the only small ones are
  dev's (Subscription's Monthly/Annual toggle at 33px, the SMS "Processing"
  icons at 18px, the organisation name link on a request card).

Found by the real run and fixed (each with a spec and a caught mutation):
the builder said "Kept from FREE" (the backend's tier code; now "Free", a
custom tier by its name); the price list said "Document storage per event
(MB)" above "per 1 GB" (a limit's name now carries no unit wherever its
value or price shows one; input labels keep the unit typed); the builder's
hint said "No VAT." (removed: VAT isn't mentioned at all). The pages they
touch were shot again at 1280 and 390, with the layout checks at 360 too.

Cleaned up: the backend and servers stopped, the scratch database dropped,
both scratch worktrees removed.

## Follow-up: valid until in local time, screenshots kept (approval)

Asked by Levy with the approval (2026-12-25):
1. "Valid until" in local time (SAST), like the plan's end date, everywhere
   in the frontend. A bare local reading would have shown the day AFTER the
   one picked (the backend kept a picked date as 23:59:59.999 UTC, 01:59 the
   next day in SAST) and disagreed with the email. So the builder now sends
   the end of the chosen day in local time as an instant (the backend's
   `parseClientDateTime` takes an ISO time with its offset as written), and
   every page reads it in local time: Subscription's Your quotes, the quote
   page, the admin list and the admin view. The email's UTC date is the same
   day. The builder's latest day is now 364 days ahead (the end of day 365
   was always refused by the backend's 365 days).
2. The screenshots, at 1280 and 390, are kept in
   `C:\Users\Levy\Desktop\evelope-front\eventgenie-front\tmp\t22-shots`
   (38 files; `tmp/` is ignored by git). They were taken in the real run,
   before this change: the run's quotes were sent as bare dates, and the
   pages then read them in UTC, so they show the same "8 January 2027".

**Tests:** specs for `formatQuoteDate` (the end of 8 January local reads 8
January; half past midnight on the 9th reads the 9th, where UTC would read
the 8th), `endOfLocalDayIso`, the builder's send (the end of the chosen
local day) and its latest day (365 refused here with nothing sent, 364
sent); the fixtures' valid-until is the end of 8 January in local time. 3
more mutations (shown in UTC; the bare date sent; the latest day back to
365), all caught: 36 in all, all caught. Related specs 24 files, 227 tests
passed; full suite (mains power, kept awake) 386 files, 3,958 tests passed,
0 failures; build and spec typecheck clean.

## Open items / next

- **Round 3** (backend first): monthly invoices; the Subscription custom
  tier card still says "Ends on … After that you're on the Free plan", as
  the backend's 7-day email does, and reads the end date in UTC (a day off
  late in the evening for a quote's plan, which ends at the payment's
  moment). Worth changing with Round 3's renewals.
- Billing history has no product label for once-offs (`ONCE_OFF` isn't in
  `BillingHistoryProduct`); unrelated to this ticket, noted only.
- Billing history formats amounts with `formatCents` (en-ZA, "R 1 500,00"),
  not the quotes' "R1,500.00"; left as it is app-wide.
