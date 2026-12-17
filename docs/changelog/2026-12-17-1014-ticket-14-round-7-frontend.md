# Ticket 14, Plans and subscriptions: Round 7 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 7 frontend: buying credits
(Part E) and each plan's credits on its card (Part F). The frontend half
of:

- `2026-12-17-0825-ticket-14-round-7-bought-credits.md`;
- `2026-12-17-0859-ticket-14-round-7c-reads.md` (the plan numbers,
  `canBuyCredits` and the guest counts), built against the contract Levy
  gave on 17 Dec and checked against backend dev once merged.

Read against backend dev at 68b99b0 (Round 7 merged); the contract checked
against backend dev at c0288e1 (Round 7c merged).

## Branch

`feat/ticket-14-round-7-frontend` (evelope-front), from `origin/dev` at
c1878cc (up to date), worked in the worktree `eventgenie-front/tmp/r7`.
Nothing committed.

## Status

Done, not committed. The Round 7c contract matches backend dev. 58 new
tests; 25 revert-and-fail
mutations, all caught; the production build and the spec typecheck are
clean; the browser check at 360px, 390px and 1280px is done. Full suite
on mains power, with the PC and screen kept awake: 3,354 passed, 0 failed (329 files).

## Brief

As given (2026-12-17). Work only in `evelope-front`, apart from the
backend docs sync at the end. Read the backend Round 7 changelog and Parts
E and F of ticket 14 first. Audit Subscriptions, the "Buy more credits"
links (Rounds 5 and 6), billing history, the public pricing page and the
super admin. Stop and report if anything doesn't fit.

1. **Calculator.** One screen, reached from Subscriptions and every "Buy
   more credits".
   - Lines: SMS, email, reminder rounds (how many, and the guests each
     reaches) and announcement packs of 5 (how many, and the guests per
     announcement), in any mix.
   - Pre-fill: reminder guests from the largest number invited but not
     yet responded; announcement guests from the largest active event's
     guest count. Both editable.
   - A live preview from `GET /api/config/credit-prices`.
   - The server's numbers from `POST /api/credits/purchase/quote`
     (debounced) are the real ones: each line's total, the volume price
     note (1,000 or more), unmet minimums in the server's words, the
     order total with a note under R20, and "After this purchase you'll
     have" per type.
   - Buy: `POST /api/credits/purchase`, then Paystack. Handle 409
     `PAYMENT_ALREADY_PENDING` (offer to continue) and the 422 codes.
   - Callback page `/billing/credits/callback`: reconcile, then show the
     result and the new balance.
2. **Pre-fills.** Every refusal's "Buy more credits" pre-fills what is
   missing. A shortage carrying guests (`reach`, `largestBought`,
   `moreNeeded`) pre-fills guests = `reach`.
3. **Who can buy.** Tenant admins and the creator can buy; anyone else
   sees the balance but no Buy.
4. **Plan cards (Part F).** A smaller card inside each plan card with its
   credits (SMS, email, reminder rounds, announcements, each a month),
   with "Add more credits" under it, opening the calculator. The balance
   shows bought rounds and packs by guest size (`boughtByGuests`).
5. **Billing history** labels the new `CREDITS` product.
6. **Super admin credit prices** (`GET`/`PUT /api/admin/credit-prices`):
   every price, the SMS volume price and threshold, and the minimums, with
   the existing editor patterns.
7. **Pricing page.** The hard-coded credit lines replaced with numbers
   from `GET /api/config/plans` (SMS, email, reminder rounds,
   announcements a month, plus seats and active events; "Unlimited" when
   empty). Credits refill monthly on every plan, yearly ones included.
   Check the terms' SMS line.

Rules: existing components and shared wording; 44px tap targets and a
visible focus ring; works at 360px, 390px and 1280px with no sideways
scroll and no console errors. Tests: revert-and-fail for each item; the
full suite with 0 failures on mains power with the PC and screen kept
awake; the build and the spec typecheck clean.

## Audit summary

Stopped and reported before building. Three things didn't fit:

1. **`GET /api/config/plans` had no per-plan numbers.** The plan cards'
   credits card and the pricing page need each plan's SMS, email, rounds,
   announcements, seats and active events; the answer only had prices
   and features.
2. **The frontend couldn't tell who the creator is.** `currentRole` gives
   TENANT_ADMIN, but the creator flag is only on Team ▸ Users rows, so
   "the creator can buy" couldn't be decided without asking for the whole
   team list on every page with a Buy.
3. **No guest counts for the pre-fills.** Nothing gave the largest
   invited-but-not-responded count or the largest active event's guest
   count without asking every event.

Also found, and fixed in this round:

- **Event Passes (super admin)** still showed a Guests row from
  `guestCap`, which backend Round 7 dropped from the pass settings. The
  row, its field and the fixtures are gone; the intro no longer mentions
  guests.

Found, and left as is (Levy: terms of service unchanged, he is handling
the wording with his lawyer):

- The terms say SMS credits run per calendar month and "can't be carried
  over"; bought credits carry over and the plan's refill on the billing
  date, not the calendar month.
- Nothing in the terms on buying credits or on refunds for them.
- Section 4 still has the Event Pass guest line, which Round 6 removed.

Everything else matched: the Round 5 and 6 "Buy more credits" links all
go through `BuyCredits`, the payment callback store and poller take a new
product without change, and billing history already shows the backend's
description.

## Decisions

Levy, 17 Dec (recorded as given): the backend adds all three in Round 7c,
running at the time; build against this contract and check it against
backend dev once 7c is merged.

1. `GET /api/config/plans`: each plan gains `maxSmsPerMonth`,
   `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod`,
   `maxSeats` and `maxEvents` (null = unlimited). Used for the plan cards'
   credits card and the pricing page.
2. `GET /api/credits` gains `canBuyCredits` (boolean). Every "Buy more
   credits" button and the calculator's Buy use it. No role checks of
   the frontend's own.
3. `GET /api/credits` gains `largestPendingGuests` and
   `largestEventGuests` (0 when there are no active events). Used for the
   calculator's pre-fills; no per-event probe.
4. Terms of service: left as is.

My choices:

- **Anyone who can't buy** (`canBuyCredits` false) sees the balance and
  "Ask your account admin to buy more credits", the shared wording; no
  form, and no quote is asked for (the backend refuses it). The routes
  `/credits` and `/billing/credits/callback` have no role gate: the page
  decides from `canBuyCredits`, as decision 2 says.
- **A missing 7c field reads as no or none:** `canBuyCredits` missing →
  no Buy; the guest counts missing → the guest boxes start empty; a plan
  without the numbers → no credits card and no numeric pricing lines.
  Nothing breaks before 7c ships, and nothing is guessed.
- **The live preview** works the prices out in the browser (the same sums
  as the backend's pricing), though `money.util` says the frontend does no
  arithmetic on money. The brief asks for a live preview; it is shown as
  "About R…" and replaced by the server's numbers as soon as the quote
  arrives, and Buy waits for a current quote that is `ok`.
- **The quote** is asked 400ms after the typing stops, only for an order
  that differs from the last one quoted; an answer for an older order is
  dropped.
- **What a refusal is missing** travels with the quote lines (`needs`)
  from the one place refusals are read (`credits.model`), so every "Buy
  more credits" pre-fills the same way: SMS and email by the number
  missing, rounds by the rounds missing, announcements as packs of 5
  rounded up, and guests from the shortage's `reach`.
- **Plan numbers** are written "1,000" (`groupThousands`), as the rest of
  the pricing page; the calculator's numbers use the app's `en-ZA`
  wording, as the Round 5 and 6 credit screens do.
- **Billing history** labels every row by its product ("Credits",
  "Subscription", "Event Pass", "SMS for an event") before the backend's
  description, so the new product reads the same as the others.
- **The credit prices editor** sends only the settings that changed, money
  in cents (typed in rands), with "Undo changes", and shows a 422 as the
  backend wrote it. "Never changed" means Part E's starting prices.
- **The refill note** ("Credits refill every month, on yearly plans too.
  Bought credits carry over.") sits under the plans on the pricing page
  and on Subscriptions.

## Round 7c contract check

Against backend dev at c0288e1 (`Merge ticket 14 round 7c into dev`),
read from the code, not only its changelog:

- `GET /api/config/plans` (`feature-config.router.ts`,
  `subscription-plans-public.ts`): each plan has `maxSmsPerMonth`,
  `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod`,
  `maxSeats` and `maxEvents` beside `tier`, `pricesCents` and `offered`,
  null for unlimited. Matches `PublicPlanAllowances`.
- `GET /api/credits` (`messageCreditService.getOverview`): the balance
  with `canBuyCredits`, `largestPendingGuests` and `largestEventGuests` at
  its top level. Matches `CreditBalance`.
- The purchase routes refuse with the same rule (`canBuyCredits` in
  `credit-buyer.util.ts`), so the button and the server can't disagree.

Nothing to change.

## Changes

Paths under `eventgenie-front/src/app/`.

New:

- `core/models/credit-purchase.model.ts`: the order, quote, prices and
  purchase types; the error codes; the preview; the pre-fill from a
  refusal's needs, to and from the URL; the words for a pending purchase,
  bought-by-guests rows and the new balance.
- `core/models/credit-purchase.testing.ts`: Part E's prices and quote
  builders for specs.
- `core/models/plan-allowances.util.ts`: a plan's credits rows and
  allowance lines from `/api/config/plans`, and the refill note.
- `core/services/credit-purchase.service.ts`: prices, quote, purchase,
  reconcile, and the admin prices.
- `features/tenant-shell/buy-credits/` (page, template, styles): the
  calculator.
- `features/tenant-shell/credits-callback/credits-callback.ts`: the
  callback page.
- `features/admin/credit-prices/credit-prices.ts`: the super admin editor.

Changed:

- `core/models/credits.model.ts`: `boughtByGuests`, `canBuyCredits`,
  `largestPendingGuests`, `largestEventGuests`, the shortage's `guests`;
  the needs read from a refusal and carried on the quote lines.
- `core/models/credits.testing.ts`: the new balance fields;
  `answerCreditBalance` for specs.
- `core/services/credits.service.ts`: `ensureBalance()` asks once when no
  balance is loaded or on its way.
- `core/models/payment.model.ts`, `payment-callback-store.ts`: the
  `CREDITS` product, its pending lines in words, the saved purchase id.
- `core/models/subscription.model.ts`, `subscription-pricing.testing.ts`:
  the plan numbers.
- `core/models/billing-history.model.ts`, `billing-history` (ts, html,
  css): the product label.
- `core/models/ticketing-admin.model.ts`, `features/admin/event-passes/`:
  `guestCap` gone.
- `shared/components/credits/buy-credits.ts`: follows `canBuyCredits`
  and opens the calculator with what is missing;
  `credit-quote-note.ts`, `credit-refusal-actions.ts`,
  `send-blocked-modal`, `scheduled-reminders`: pass the needs on.
- `features/tenant-shell/subscription/` (ts, html, css): "Buy credits",
  bought by guest size, each plan's credits card with "Add more credits",
  the refill note.
- `features/public/pricing-page/` (ts, html): the plan numbers from the
  API; the hard-coded event and SMS lines gone; the refill note.
- `features/tenant-shell/tenant-shell.routes.ts`: `/credits` and
  `/billing/credits/callback`.
- `features/admin/admin.routes.ts`, `admin-nav.config.ts`: Credit Prices,
  under Plans.
- `eventgenie-front/firebase.json`: noindex for `/credits` on prod.

## Tests

58 new tests: 53 in seven new spec files, the rest added to existing
specs, whose fixtures and wording were brought up to date.

New spec files:

- `core/models/credit-purchase.model.spec.ts` (10): the preview and its
  volume price, the pre-fill from needs (packs rounded up, guests from
  `reach`), the URL round trip, the words.
- `shared/components/credits/buy-credits.round-7.spec.ts` (8): Buy only
  with `canBuyCredits`, "ask your admin" without it, nothing while
  unknown, the pre-fill for each refusal type.
- `features/tenant-shell/buy-credits/buy-credits-page.spec.ts` (16): the
  lines, the pre-fills from the URL and from the balance, the debounced
  quote, the server's numbers over the preview, the volume note, the
  minimums, the total and its note, "After this purchase you'll have",
  Buy, 409 and 422, the page for someone who can't buy, the routes.
- `features/tenant-shell/credits-callback/credits-callback.spec.ts` (4):
  the saved purchase reconciled, never "added" while pending; paid with
  the new balance; cancelled (reconciled once, Try again); not back from
  Paystack (no reconcile).
- `features/tenant-shell/subscription/subscription.round-7.spec.ts` (7):
  each plan's credits card, "Add more credits" and "Buy credits" only with
  `canBuyCredits`, bought by guest size, the refill note.
- `features/tenant-shell/billing-history/billing-history.round-7.spec.ts`
  (2): the Credits label.
- `features/admin/credit-prices/credit-prices.spec.ts` (6): every setting,
  only the changes sent as cents, nothing sent when nothing changed,
  invalid values refused, the 422, the nav and the route.

Added to or updated: `payment.model.spec.ts`,
`private-control-center.credits.spec.ts`,
`private-control-center.reminders.spec.ts`, `marketing-pages.spec.ts`,
`pricing-page.ticket-14.spec.ts`, `event-passes.spec.ts`.

### Revert and fail

25 mutations, one at a time: each applied, its specs run, the file
restored and its SHA-256 checked (and the whole diff's hash after the run).
All caught.

| Item | Reverted | Failed |
| --- | --- | --- |
| 1 | round guests pre-filled from `largestEventGuests` | 2 |
| 1 | announcement guests not pre-filled | 1 |
| 1 | the quote not debounced | 1 |
| 1 | the preview shown in place of the server's line totals | 1 |
| 1 | the preview shown in place of the server's order total | 1 |
| 1 | the volume price note never shown | 1 |
| 1 | line minimums (the server's words) not shown | 2 |
| 1 | the order minimum note not shown | 1 |
| 1 | 409: the earlier checkout not opened | 1 |
| 1 | the callback without the new balance | 1 |
| 2 | refusal guests from `largestBought`, not `reach` | 2 |
| 2 | the refusal pre-fill dropping the guests | 2 |
| 2 | announcement packs not rounded up from what is missing | 2 |
| 3 | "Buy more credits" ignoring `canBuyCredits` | 2 |
| 3 | the calculator's Buy ignoring `canBuyCredits` | 1 |
| 3 | Subscriptions' "Buy credits" ignoring `canBuyCredits` | 1 |
| 4 | the plan card's credits card empty | 5 |
| 4 | "Add more credits" shown without `canBuyCredits` | 1 |
| 4 | bought by guest size not shown | 1 |
| 4 | the refill note gone from Subscriptions | 1 |
| 5 | `CREDITS` not labelled | 1 |
| 6 | the editor sending unchanged settings | 2 |
| 6 | the editor sending rands, not cents | 2 |
| 7 | the plan numbers from the API dropped | 4 |
| 7 | the refill note gone from pricing | 1 |

Four first stopped the build (a narrowed comparison or `if (false)`) and so
proved nothing: "Buy more credits" ignoring `canBuyCredits`, announcement
guests, the volume note and the 409. Each was rerun with one that
compiles, and caught.

### Build and typecheck

`ng build` (production): no errors or warnings. `tsc -p tsconfig.app.json
--noEmit` and `tsc -p tsconfig.spec.json --noEmit`: clean.

### Browser check

A temporary harness in a scratch worktree (removed): mocked responses,
headless Chrome at 360px, 390px and 1280px, tabbing through each page
with the keyboard. Pages: the calculator (empty, filled with every line
and the volume price, under the minimums, and for someone who can't buy),
the callback (paid), Subscriptions in the app shell, billing history,
the super admin credit prices and the pricing page.

- No sideways scroll and no console errors on any page at any width.
- Every keyboard stop has a visible focus ring.
- Tap targets: everything this round adds is 44px or more. Below 44px,
  and not from this round: the skip link (41px), the public header's
  links, and the event link in a billing row.
- Fixed: at 360px the "After this purchase" and balance labels broke
  inside a word ("Announce/ments") and the guest-size lines wrapped
  badly; the label now wraps only between words and takes the space the
  value leaves.
- Seen, not from this round: at 1280px the top bar's role badge touches
  the credits pill when the email is long.

### Full suite

On mains power, with the PC and screen kept awake (SetThreadExecutionState)
for the run: 3,354 passed, 0 failed (329 files), 10:11 to 10:12 SAST.
An earlier run the same morning also passed (3,354, 0 failed) but its
keep-awake call had failed, so it was run again.

## Open items / next

- Terms of service: bought credits (carry-over, buying, refunds), the
  calendar-month SMS wording and the pass guest line, with Levy's lawyer.
- Nothing else open for this round.
