# EG-63, ticket sales: Round 2 (frontend), who pays the fees, buyer prices, the payout statement and the terms

## Ticket and round

EG-63: who pays the ticket fees. Round 2, frontend, on the backend's Round 1
(`2026-12-29-1406-eg-63-who-pays-fees.md`, merged on backend `dev` at
8b6a4ac) and the terms version (`2026-12-29-1530-eg-63-terms-version.md`,
merged on backend `dev` at 9484a1d).

## Branch

`feat/eg-63-who-pays-fees-frontend`, from `dev` at 5a07bff (up to date with
`origin/dev`), in the worktree `eventgenie-front/tmp/eg63`. Built uncommitted
for Levy's review; after his approval, the fix below was added, then the
branch was committed and merged into `dev`.

## Status

Done. Approved by Levy (decisions confirmed), with one fix before committing
(Manage event follows the event id, below); committed and merged into `dev`.

## Brief

As given by Levy (2026-12-29), in short.

1. **"Who pays the fees"**, per event: "Guests pay: the booking fee is added
   at checkout. You receive the full ticket price." or "You pay: guests pay
   exactly your ticket price. The fees come out of your payout." A preview per
   ticket type from `price-preview` ("Guests pay R212.24, you receive
   R200.00" / "Guests pay R200.00, you receive about R188.18"). A change
   applies only to new orders. `TICKET_SALES_PRICE_BELOW_FEES` names the types
   to fix. Saved in place, only for those who can edit ticketing.
2. **Buyer prices**: the event page, the website event page and checkout show
   the guest's total. When the organiser pays: no "incl. fees", no booking fee
   line, no "fees are non-refundable". The order's `checkoutNotice` above Pay,
   with its refund policy link, and nothing when it is null. The order page
   follows the same rules.
3. **The payout statement** (`GET …/statement`): per order the date, buyer,
   tickets, sales, fees deducted and who paid them, and the net; totals;
   refunded and charged-back orders with no net and outside the totals;
   "Export CSV". Gross revenue labelled "Ticket sales (gross)".
4. **Ticketing Terms**: the text, `declarationsIntro`, the four declarations
   and a small version line. Organisations that accepted the placeholder see
   "Our Ticketing Terms have been updated. Please review and accept them to
   switch on ticket sales for another event." Events already selling carry
   on. The hosting confirmation shows its intro and text.
5. **Terms of Service**: the "Buying tickets" paragraph word for word from the
   backend's `docs/legal/ticketing-terms-2026-12-29-draft.md`, held by a spec;
   the version raised, and the prompt says what changed ("We've added terms
   for buying tickets.").
6. Duplicated events start with Guests pay (a check only).

**Rules:** existing components and shared wording; amounts as "R1,500.00";
44px tap targets; visible focus; keyboard usable; 360, 390 and 1280px with no
sideways scrolling and no console errors.

**Tests:** revert-and-fail for each item; the full suite with 0 failures on
mains power, kept awake, lid open; the build, both typechecks and
`npm run check:keyframes` clean; a real run against a local backend on dev's
code with a test `.env` (no real keys, Paystack mocked).

## Audit summary and decisions

The audit stopped on two points, and Levy decided both:
- **The Terms of Service version lives in the backend** (`TERMS_VERSION`).
  Levy chose to raise it to `2026-12-29` as its own backend step first
  (`feat/eg-63-terms-version`, merged on backend `dev` at 9484a1d). The
  frontend shows the paragraph and the prompt's line.
- **The website event page's API (`/public/v1`) has no price.** Dropped from
  this round: the page shows no price, and "Get tickets" opens the event page,
  which does show the guest's total (open item below).

Approved calls:
- The setting and its preview sit only in Manage event › Tickets (between the
  sales switch and the refund policy). Everyone who can open that tab is an
  event admin, which is the backend's rule for changing it, so no extra role
  check.
- Reworded: the event wizard's ticketing hint, the sales switch's explainer,
  the ticket type price hint (under You pay: "What guests pay for each ticket.
  The fees come out of your payout."), the Payouts intro, and the income card,
  now "Ticket sales (gross)" with "Buyers pay the fees on top." only while
  guests pay.
- `checkoutNotice` above Pay on the review step, and in step 1 once a quote
  is in. Where an order or a quote has a notice, it replaces the seller-terms
  lines ("Sold by …" and "fees are non-refundable"); its "[View the refund
  policy]" opens the policy shown below it and moves focus there.
- The refund policy page's fee line works for both settings: "A booking fee,
  if you paid one, isn't refundable unless the law requires it."
- `declarationsIntro`, `hostingConfirmation.intro` and `buyerNotices` added
  to the models.
- Duplicated events: checked in the real run, no code needed.

## What changed

Models and services:
- `core/models/ticket-sales.model.ts`: `TicketFeePayer`, the price preview,
  the statement (rows, totals), `feePayer` on the sales view and on order
  amounts, `checkoutNotice` on the quote and order views, the new error codes
  and `everyPriceCoversFees`.
- `core/models/ticketing-terms.model.ts`: `declarationsIntro`,
  `hostingConfirmation`, `buyerNotices`.
- `core/models/ticket-money.util.ts`: a type with no fees shows its plain
  price ("R200.00", never "incl. fees").
- `features/events/services/event-tickets.service.ts`: `setFeePayer`,
  `pricePreview`, `statement`, `exportStatement`.

Organiser screens (`features/events/manage-event/tickets-tab/`):
- New `fee-payer-setting/`: the two choices as a radio group (disabled while
  saving, "Saving…" read out), the note "A change applies only to new orders.
  Orders already placed keep what the guest paid.", one preview line per
  distinct price, the refusal naming the types ("'Kids' costs too little to
  cover the fees when you pay them. Raise its price, or let your guests pay
  the fees."), and a toast on success.
- New `payout-statement/`: the totals (sales, fees deducted, net), the
  taken-back note, the table (date, buyer, tickets, sales, fees deducted with
  "Paid by the guest (R12.24 booking fee)" or "Paid by you", net or "None"),
  "about" for an estimated fee, pages of 50 and Export CSV. On phones each
  order is a card.
- `tickets-tab`: the setting after the sales switch, and the statement after
  the sales panel (once selling or sold); `feePayer` passed down.
- `sales-panel`: "Ticket sales (gross)" with its hint per setting.
- `ticket-type-editor`: the price hint per setting, and
  `TICKET_SALES_PRICE_BELOW_FEES` on the price field.
- `ticket-sales-switch`: the explainer, the hosting confirmation's intro, the
  `everyPriceCoversFees` line, and the commission line under You pay.
- `event-wizard.html`, `payouts/payout-settings.html`: the reworded hints.

Buyer screens (`features/public/tickets/`):
- `seller-terms`: the `notice` input, its link to the policy (44px, visible
  focus), the old lines only without a notice.
- `ticket-panel`: no fees box, fee note or "non-refundable" while guests pay
  no fee; the quote's and the order's notice; nothing above Pay when the
  order's notice is null.
- `order-page`: no "each with fees", no fees row and no "non-refundable" when
  the guest paid no fee; the order's notice.
- `refund-policy-page`: the booking fee line.

Terms:
- `ticketing-terms/`: the updated-terms notice, the small version line and
  the declarations intro.
- `terms-accept/`: `TERMS_CHANGES`, the line saying what changed for
  `2026-12-29`.
- `public/terms-of-service/`: a new section "9. Tickets" with the Buying
  tickets paragraph (sections 9–16 are now 10–17), "Last updated: 29 December
  2026", and a spec holding the paragraph against a copy that names its
  source file.

**The fix after approval: Manage event follows the event id.** Manage event
read its event id once (`manage-event.ts`), and Angular reuses a route's
components when only a parameter changes, so Back, Forward or a link from
one event's manage page to another's kept showing the first event: an
organiser could edit the wrong one. Levy asked for it to follow the address.
- New `manage-event/manage-event-scope.ts`: `EventIdRouteReuseStrategy` (the
  default reuse, except that a route whose data has `RELOAD_ON_ID_CHANGE` is
  never reused for another `:id`), provided in `app.config.ts`
  (`provideManageEventFollowsId()`). The `:id/manage` route
  (`events.routes.ts`) has the flag, so the page and every tab are built
  afresh for the new event: no state of the old one is kept, and changing
  tab on the same event still keeps the page.
- `manageEventRequestsInterceptor` (outermost in `app.config.ts`) and
  `ManageEventRequests`: when an event's Manage page goes, its reads still in
  flight (`GET /api/events/<id>…` and `GET /api/analytics/events/<id>`) are
  cancelled, retries included. Writes are left to finish: aborting a save
  would lose its answer while the server may still apply it. Reads that don't
  carry the event id (`/api/guests/:id`, `/api/invites/:id`) aren't
  cancelled; their components are gone, so their answers land nowhere.
- New `manage-event.follows-id.spec.ts` (5): a link from A to B shows B with
  the page and tab built afresh and only B's reads; Back and Forward between
  two events; the same event's tab change keeps the page; A's read in flight
  is cancelled on leaving and its write is not; the interceptor's matching.

New specs: `fee-payer-setting.spec.ts` (7), `payout-statement.spec.ts` (4),
`ticket-panel.fee-payer.spec.ts` (8), `order-page.fee-payer.spec.ts` (3), and
new tests in the ticket money, sales panel, type editor, sales switch,
Tickets tab, refund policy, Ticketing Terms, terms prompt and Terms of
Service specs.

## Tests

- Focused run of the touched specs: 210 passed; the Tickets tab spec after
  its two new tests: 6 passed.
- Typechecks (`tsc -p tsconfig.app.json`, `tsc -p tsconfig.spec.json`): clean.
- `ng build` (production) and `npm run check:keyframes`: clean (every
  animation of the website's cards has its keyframes).
- Revert-and-fail: 18 mutations, each caught by its spec (the setting's
  refusal and note; the plain price with no fees; the review's fee line; the
  notice above Pay, absent when null, and its link opening the policy and
  moving focus; the order page's fee row and notice; the statement's "None"
  and totals; "Ticket sales (gross)"; the updated-terms notice; the
  declarations intro; the hosting intro; the Buying tickets paragraph; the
  prompt's line). Removing only `box.open = true` changes nothing (the
  `[open]` binding opens it too); removing both ways of opening is caught.
- The fix: 4 more mutations, each caught by `manage-event.follows-id.spec.ts`
  (without the route flag; with the strategy reusing any id; without the
  page's leave; cancelling writes too). Related specs (Manage event and its
  tabs, Memory Hub, the events routes, duplicating, the app config): 36
  files, 322 tests passed. Typechecks, the production build and
  `npm run check:keyframes` clean again.
- Full suite (mains power, kept awake, lid open), before the fix: 459 files,
  4941 tests passed, 0 failed; with the fix: 460 files, 4946 tests passed, 0 failed (mains power, kept awake, lid open).

Real run (production build served as https://www.e-velope.co.za, backend
`dev` at 9484a1d on a scratch database, a test `.env` with no real keys,
Paystack and Resend mocked inside the backend, a stand-in Paystack checkout
page; no outside host was reached):
- Terms of Service: an account that accepted `2026-12-01` is sent to the
  prompt, which says "We've added terms for buying tickets." and the version;
  accepting records `2026-12-29` beside the old acceptance.
- Ticketing Terms: with only the placeholder accepted, Jazz Night (already
  selling) carries on, and the terms page shows the updated notice, the small
  version, the intro and four declarations; accepted by keyboard (Tab, Space,
  Enter), the placeholder acceptance kept. The sales switch's line links
  there.
- The setting on Winter Dinner: the choices, the note, the preview ("Standard:
  Guests pay R317.76, you receive R300.00"; under You pay "Guests pay R300.00,
  you receive about R282.84"); the hosting confirmation's intro and text; the
  commission line; sales switched on with You pay.
- Checkout, You pay: R300.00 on the event page (no "incl. fees"), in the
  quote (no fee note), on review (no fee line, "Pay R300.00 with Paystack"),
  at Paystack and on the order page (no fee row); the notice ("…You pay the
  ticket price only; there's no booking fee…") above Pay and on the order
  page; its link opens the policy and moves focus (Enter).
- Checkout, Guests pay: "R212.24 incl. fees", the note "R200.00 for the
  tickets and R12.24 in booking and card fees.", the notice naming the
  R12.24 booking fee, R212.24 at Paystack, the fee row on the order page.
- Switching mid-sale: Jazz Night moved to You pay while selling; the next
  order was R200.00, the earlier order kept Guests pay and R212.24 (database
  and its order page).
- The refusal: with a type at R1.00 (put in the database: the app refuses
  prices under R10.00, and R10.00 covers the fees), You pay is refused
  naming 'Kids', the choice goes back to Guests pay and nothing is saved.
- The statement: rows "Paid by the guest (R12.24 booking fee)" and "Paid by
  you", a refunded order (its Paystack refund stood in for by its status)
  with no net and outside the totals, the totals equal to the API's, the CSV
  downloaded with one row per order.
- The website event page shows no price; "Get tickets" opens the event page
  with the guest's total. A duplicate of a You pay event starts with Guests
  pay. The Terms page has the Buying tickets paragraph.
- 360, 390 and 1280px: no sideways scrolling on any of these screens, the
  new controls 44px, no console errors.
- The fix, on the production build against the local backend: from Jazz
  Night's Tickets tab to Winter Dinner's by the address, then the browser's
  Back and Forward: each time the name, the fee setting (Guests pay / You
  pay), the ticket types and the preview were the event in the address; the
  Guests tab likewise; no console errors. Before the fix, the same move kept
  the first event on screen.

## Open items / next

- **Website price**: "From R x" on the website event page needs a backend
  field on `/public/v1` events.
- **The prompt's line** shows for any account whose prompt is for
  `2026-12-29`, including one that never accepted any version.
- **`TICKET_SALES_PRICE_BELOW_FEES` can't be reached today**: the backend
  refuses prices under R10.00, and at today's fees R2.00 already covers them.
  The refusal is a backstop for higher commissions or fixed fees; the UI
  handles it.
- **Writes in flight** for an event whose Manage page has gone are left to
  finish (by design, above); their success handlers run on a page no longer
  shown.
