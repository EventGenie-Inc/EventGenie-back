# Ticket 9, Ticket sales: frontend for Rounds A, A2 and B

## Ticket and round

Ticket 9, "Ticket sales". Frontend: wire the existing ticket-sales screens
to the backend's Rounds A, A2 and B. Additions to existing screens, plus
three new pages.

## Branch

`feat/ticket-sales-frontend-updates`, from `dev` (59e9736). Worked in a git
worktree at `eventgenie-front/tmp/ts` (ignored by the repo), because a
backend session shares the main checkout.

## Status

Done, not committed (2026-12-06)

## Brief

As given (2026-12-06), summarised:

- First: copy STEERING.md and docs/changelog/ from the backend, check every
  file with cmp and SHA-256, read the Round A, A2 and B changelogs (their
  "Frontend items" sections are the brief), start this changelog and add it
  to the index.
- 0. Audit each frontend item: does the screen exist, what is missing; report
  anything needing a new page (expected: Ticketing Terms, the refund policy
  page, super admin Event Passes).
- 1. Buyer: guest portal tickets, reply form hidden when `canReply` is false,
  `RSVP_TICKET_HOLDER`; public page and checkout: seller, refund policy,
  "fees non-refundable", paused, cart totals from `POST /quote` (debounced),
  `TICKET_ORDER_TYPE_UNAVAILABLE`, `TICKET_ORDER_SALES_SUSPENDED`; order page:
  seller, policy, all-in price per item, ticket names; new
  `/tickets/refund-policy?ref=…`.
- 2. Organiser: the five requirements, hosting checkbox, refund policy editor
  (30–2,000), commission rate before switching on, platform controls state,
  their error codes; new Ticketing Terms page (Tenant Admin only, four
  declarations); cancel dialog REFUNDED (amount, date, method), refunds list
  and .xlsx export; door list and scans: ticket names, buyers as tickets;
  guests: `GUEST_HOLDS_TICKETS`, ticket labels; payout settings:
  `PAYOUT_ACCOUNT_RESTRICTED`.
- 3. Super admin: commission field on plans and custom tiers (custom may be
  blank: the base plan's rate); new Event Passes page; ticketing controls
  (pause, block, restrict) with reason and undo in the tenant view; labels
  for the new audit actions.
- 4. No change to free-event screens; plain words, no raw codes; 360px,
  390px and laptop width.
- 5. Specs per changed screen; revert-and-fail on: reply form hidden, quote
  total shown, requirements block the switch, refund-policy page; then the
  full frontend suite.
- 6. Report; changelog kept as I go; don't commit.

Follow-up, as given (2026-12-06), before commit:

- 1. Cancel dialog: open with no reason selected; the organiser must choose.
  Keep the refund fields under "I've refunded the buyer". Update the spec
  (revert-and-fail).
- 2. Every new organiser and buyer element (Ticketing Terms menu entry and
  page, refund policy editor, commission hint, refunds list, refund-policy
  page) hidden or unreachable with `ticketing` off, by the same check as the
  existing ticket-sales screens; a spec that the Ticketing Terms menu entry
  doesn't show with it off. Super admin screens may stay visible.
- 3. A one-line project rule: the backend is the source of truth for
  STEERING.md and docs/changelog/; frontend changelog files are copied into
  the backend with their index line, then both re-checked with cmp and
  SHA-256. List the files and index line for the backend.
- Rerun the affected specs and the full suite; update this changelog; report;
  don't commit.

## Copy check

`STEERING.md` and the four files of `docs/changelog/` copied from
`EventGenie-back` (dev, 3c547a8) at the start: each `cmp` clean and its
SHA-256 equal on both sides:

| File | SHA-256 |
|---|---|
| STEERING.md | a7a67d00054dca0ab004402dcc894a2be52a7f2157102c6ae569132f1e37d364 |
| 2026-12-06-1100-ticket-9-round-a.md | c31af8cfdb98cf1a1c0f7349df310a6a5e6a6bf738ddaba859d057fa5c7abd7e |
| 2026-12-06-1340-chore-test-tier-settings-cleanup.md | d7b6294eb51a81d1bac92a0305a9791c719fa991325477b68ce11743cec1c4bf |
| 2026-12-06-1443-ticket-9-round-a2.md | ce61f0f8699dca0da7899731cbd85efeff5245587f1a26ecf9ba76c48fac438f |
| 2026-12-06-1529-ticket-9-round-b.md | a568fe67a276f3c9559c81565e811a37857491db605b95762472661d285d0165 |

## Audit summary

Done 2026-12-06, before any code, against the backend's source on `dev`
(3c547a8), not only the changelogs.

**Round B's changelog has no "Frontend items" section.** Its last line says
"see the report's frontend list (also below once final)", and none was
added. Round B's items below are taken from its Changes section and the
backend code. Round A's are under its "Open items / next" → "Frontend";
Round A2's under "Frontend items".

| # | Item (round) | Screen | Exists | Missing |
|---|---|---|---|---|
| 1 | Guest page: the buyer's tickets, each named, QR, the CANCELLED message (A) | `public/rsvp/guest-rsvp-page` | yes | everything: the model has no `canReply`, `replyLock`, `tickets` |
| 2 | Reply form hidden when `canReply` false; `RSVP_TICKET_HOLDER` (A) | `public/rsvp/rsvp-form-tab` | yes | both; a refused submit shows the server text in the generic banner |
| 3 | Order page: `holderName`, `name` per ticket (A) | `public/tickets/order-page`, `ticket-cards` | yes | the name (cards show "Ticket 2 of 3" only) |
| 4 | Organiser order list: ticket `name` (A) | `tickets-tab/sales-panel` | yes | the name |
| 5 | Door list: buyer-guests as tickets, not guest rows; ticket rows' `name` (A) | `events/check-in` | yes | `name` (the backend already leaves buyer-guests out of guest rows; the page already lists tickets as rows) |
| 6 | Scan: `person.ticketName` (A) | `check-in/scanner` | yes | `ticketName` |
| 7 | `requirements.withinGuestCeiling`, `everyTypeHasQuantity`, `TICKET_SALES_TYPE_QUANTITY_REQUIRED` (A) | `tickets-tab/ticket-sales-switch` | yes | both lines; the refusals show the backend's words already |
| 8 | `TICKET_QUANTITY_OVER_CEILING` on a type save (A) | `ticket-type-editor` | yes | placed under the quantity (shows as a banner today) |
| 9 | Checkout: a type with no quantity is `TICKET_ORDER_TYPE_UNAVAILABLE` (A) | `ticket-panel` | yes | nothing: already worded |
| 10 | Plans: "Ticket commission" per standard tier, % shown, bps sent, `TICKET_COMMISSION_OUT_OF_RANGE` (A2) | `admin/subscription-tiers` | yes | the field |
| 11 | Custom tiers: the same, blank = base plan's rate (A2) | `admin/custom-tiers` | yes | the field |
| 12 | Event Passes page, `/api/admin/event-pass-tiers` (A2) | none | **no: new page** | all |
| 13 | Audit: `TICKET_COMMISSION_CHANGED` label and "Celebrate 2% → 2.5%" (A2) | `admin/audit-log` | yes | the label and the summary |
| 14 | Organiser: `ticketCommissionBps` before switching on (A2) | `ticket-sales-switch` | yes | the line |
| 15 | Order view `amounts.commissionBps` (A2, optional) | order page | yes | left out on purpose: the receipt shows fees in rand |
| 16 | Ticketing Terms: read and accept, four declarations, Tenant Admin only (B) | none | **no: new page** | all |
| 17 | `hasAcceptedTicketingTerms`, `hasRefundPolicy`, `hasHostingConfirmation` (B) | `ticket-sales-switch` | yes | the three lines |
| 18 | Hosting confirmation tick box, `POST …/hosting-confirmation` (B) | `ticket-sales-switch` | yes | all |
| 19 | Refund policy editor, `PUT …/refund-policy`, 30–2,000 (B) | Tickets tab | yes | all |
| 20 | `platformControls` (paused/blocked by e-velope), `TICKET_SALES_BLOCKED`, `TICKET_SALES_SUSPENDED` (B) | `ticket-sales-switch` | yes | the state; the refusals show backend words already |
| 21 | Public page: `sellerName`, `refundPolicy`, `feesRefundable`, paused (B) | `ticket-panel` (in `register-page`) | yes | all but paused |
| 22 | Cart totals from `POST /api/ticket-orders/quote`, debounced (B6) | `ticket-panel` | yes | all: the panel shows an estimate ("… or less") from per-ticket prices |
| 23 | `TICKET_ORDER_SALES_SUSPENDED` (B) | `ticket-order-refusals` | yes | wording (falls to the neutral fallback today) |
| 24 | Order view: `seller`, `refundPolicy`, `feesRefundable`, per item `allInUnitPriceCents` (B) | order page | yes | all |
| 25 | `/tickets/refund-policy?ref=…`, `GET /api/ticket-orders/refund-policy` (B7) | none | **no: new page** | all (the email and PDF already link there) |
| 26 | Cancel with `reasonCode: REFUNDED`, amount, date, method (B8) | `cancel-tickets-dialog` | yes | all |
| 27 | Refunds list and .xlsx export (B8) | `sales-panel` | yes | all |
| 28 | Super admin pause / block / restrict, reason, undo, shown on the tenant view (B9) | `admin/tenant-detail` | yes | the panel (new component on the existing page) |
| 29 | `GUEST_HOLDS_TICKETS` on removing a guest (D10) | `control-center/guest-archive-flow` | yes | works already (toast with the backend's words, which say "remove" where the button says "archive"); worded our way |
| 30 | Ticket labels for buyer-guests (D12) | guest export (backend file) and the admin console guest list | console yes | console: the labels. The organiser's guest list API has no tickets (see backend gaps) |
| 31 | `PAYOUT_ACCOUNT_RESTRICTED` (B) | `payouts/payout-settings` | yes | specific state; shows the backend's words as a banner today |
| 32 | Audit labels: `TICKETING_TERMS_ACCEPTED`, `EVENT_HOSTING_CONFIRMED`, `TICKET_REFUND_POLICY_CHANGED`, `TICKETING_CONTROL_CHANGED` (B) | `admin/audit-log` | yes | the labels |

**New pages needed: exactly the three expected** (Ticketing Terms, the
refund policy page, super admin Event Passes). Everything else is an
addition to an existing screen.

**Free events**: none of the screens above changes for a free event: the
switch's checklist only shows while sales are off, the guest page adds
nothing when `tickets` is null and `canReply` true, and the panel and order
page exist only on paid events.

## Decisions

- 2026-12-06 (Claude, within the brief) F1 — The changelog index lives in
  STEERING.md, which must stay byte-identical with the backend's. The index
  line for this file is added to the frontend copy only (the brief asks for
  it; I can only work in evelope-front), so **the two copies now differ by
  that one line**: the backend's copy needs the same line before they match
  again. Flagged in the report.
- 2026-12-06 (Claude, within the brief) F2 — Organiser and super admin
  refusals keep the app's pattern: the backend's own message (already plain
  words), placed by its code. Buyer refusals keep the ticket pages' pattern:
  our own words by code, never the server's text.
- 2026-12-06 (Claude, within the brief) F3 — The quote replaces the
  estimate: while a quote is on its way, or after it fails, the panel says
  so instead of showing a guessed total.

- 2026-12-06 (Claude, within the brief) F4 — `GUEST_HOLDS_TICKETS` (item
  29): kept the backend's words (F2) rather than our own, since they are
  already plain and say where to go ("Cancel their tickets first (from the
  event's ticket sales), then remove them."). The audit row planned our own
  wording; this replaces that.
- 2026-12-06 (Claude, within the brief) F5 — The cancel dialog opens on
  "I've refunded the buyer" (version 1 has no money moving, and the dialog
  already tells the organiser to refund first). With it the reason is
  optional (the backend supplies "Refunded by the organiser"); amount, date
  and method are all optional, as the backend has them. "Another reason"
  keeps the required reason.
- 2026-12-06 (Claude, within the brief) F6 — The commission hint on plans
  says it applies to orders placed after a change: Round A2 snapshots the
  rate at checkout, so events already selling pick up a change on their
  next order.
- 2026-12-06 (Claude, within the brief) F7 — New numbers in words use
  `groupThousands` ("5,000") instead of `toLocaleString('en-ZA')`, whose
  grouping differs between browsers and test environments.
- 2026-12-06 (Levy) F8 — Replaces F5: the cancel dialog opens with neither
  reason chosen, and Cancel tickets is refused ("Choose why you're
  cancelling", beside the choice) until the organiser picks one. The reason
  box appears once a choice is made. "I've refunded the buyer" still holds
  the amount, date and method (all optional, the reason optional too);
  "Another reason" still requires the reason.
- 2026-12-06 (Levy, how by Claude) F9 — `ticketing` off hides every new
  organiser and buyer element by the existing checks: the Ticketing Terms
  nav entry (`feature: 'ticketing'`) and route (`featureGuard`, as Payouts);
  the refund policy editor, commission line, refunds list and cancel dialog
  live only in the Tickets tab (route `featureGuard`, tab hidden); the
  refund-policy page works like the order and callback pages (no frontend
  guard, the paths are fixed by the backend's emails and PDFs; the backend's
  `/api/ticket-orders` is behind `requireFeature('ticketing')`, so the page
  says "We couldn't find that policy"). The guest page's tickets block now
  also checks `isVisible('ticketing')`, as the public page's ticket panel
  does, rather than trusting the backend alone. Super admin screens are
  unchanged.
- 2026-12-06 (Levy) F10 — Project rule in STEERING.md: the backend is the
  source of truth for STEERING.md and docs/changelog/; a frontend changelog
  is copied into the backend with its index line, then both are re-checked
  with cmp and SHA-256. Until that's done, the two STEERING.md copies differ
  (F1).

## Changes

Paths are under `eventgenie-front/src/app/`.

**Models and services**
- `core/models/ticket-sales.model.ts`: the Round A/A2/B fields (requirements,
  commission, refund policy, hosting confirmation, platform controls, cancel
  request with `reasonCode`/`refund`, refund records, quote, refund-policy
  page, seller/policy on orders and the public page, ticket `name`) and codes.
- New `core/models/ticket-commission.util.ts` (bps ↔ %, the 0–10% rule),
  `core/models/ticketing-terms.model.ts`, `core/models/ticketing-admin.model.ts`,
  `core/services/ticketing-terms.service.ts`,
  `features/admin/services/ticketing-admin.service.ts`.
- `core/models/rsvp.model.ts` (`canReply`, `replyLock`, `tickets`),
  `check-in.model.ts` (ticket row `name`), `check-in-pass.model.ts`
  (`ticketName`), `payout-account.model.ts` (`RESTRICTED`),
  `subscription-tier.model.ts` and `custom-tier.model.ts` (commission, audit
  labels, `commissionChangeLine`), `admin-console.model.ts` (guest `source`,
  `tickets`, `consoleTicketLine`), `ticket-money.util.ts` (`groupThousands`).
- `features/events/services/event-tickets.service.ts`: `cancel(…, request)`,
  `confirmHosting`, `setRefundPolicy`, `refunds`, `exportRefunds`.
- `features/public/tickets/ticket-order-api.service.ts`: `quote`, `refundPolicy`.

**Buyer**
- `public/tickets/ticket-panel/*`: the estimate is gone; the total comes
  from `POST /quote`, debounced 400 ms, with "Working out your total…", an
  error with "Work out the total again", and `SALES_SUSPENDED` /
  `TYPE_UNAVAILABLE` worded. The seller block before paying and on review.
- New `public/tickets/seller-terms/seller-terms.ts` (seller, policy, fees not
  refundable), used by the panel and the order page.
- `public/tickets/order-page/*`: seller block, "R… each with fees" per item.
- `public/tickets/ticket-cards/*`: tickets by their own name.
- `public/tickets/ticket-order-refusals.ts`: `SALES_SUSPENDED`, and
  `refundPolicyRefusal`.
- New `public/tickets/refund-policy-page/refund-policy-page.ts`, route
  `tickets/refund-policy` (noindex) in `app.routes.ts`.
- `public/rsvp/rsvp-form-tab/*`: a "locked" state instead of the form when
  `canReply` is false or a reply is refused with `RSVP_TICKET_HOLDER`.
- New `public/rsvp/guest-tickets/guest-tickets.ts`, shown on
  `guest-rsvp-page` with the buyer's tickets; follow-up (F9): only while
  `ticketing` is visible.

**Docs**
- `STEERING.md`: the index line for this file (F1) and the project rule (F10).

**Organiser**
- `tickets-tab/ticket-sales-switch/*`: the five new requirement lines in the
  backend's order (left out when not sent), Ticketing Terms link (Tenant
  Admin) or "ask an admin", "Write it", the hosting tick box, the commission
  line before switching on, "Paused by e-velope" / blocked notices, no
  Resume under e-velope's pause; long fix text now wraps at 360 px.
- New `tickets-tab/refund-policy-editor/refund-policy-editor.ts`, wired into
  `tickets-tab.html/.ts` (the checklist's "Write it" focuses it).
- `tickets-tab/cancel-tickets-dialog/cancel-tickets-dialog.ts`: "I've
  refunded the buyer" with amount (rand), date (not in the future) and
  method; "Another reason" as before. Follow-up (F8): opens with no choice;
  `CANCEL_WHY_FIELD` check "Choose why you're cancelling" on the radio
  group (`aria-describedby` to its error); the reason box shows once chosen;
  `reasonCode` sent only when chosen.
- New `tickets-tab/refunds-list/refunds-list.ts` in `sales-panel`: the
  refunds recorded, totals, "Export refunds (.xlsx)". The order detail shows
  ticket names and "Cancelled, refunded by you".
- `ticket-type-editor.ts`: `TICKET_QUANTITY_OVER_CEILING` under the quantity.
- `check-in/check-in-row`, `check-in/scanner`: tickets by name.
- `payouts/payout-settings/*`: `PAYOUT_ACCOUNT_RESTRICTED` back on the
  account view with the backend's words.
- New `ticketing-terms/ticketing-terms-page.*`, route
  `settings/ticketing-terms` (`ticketing`, Tenant Admin only), nav entry
  beside Payouts.

**Super admin**
- `admin/subscription-tiers/*`: "Ticket commission (%)" shown and edited
  (sent only when changed).
- `admin/custom-tiers/*`: the same; blank = the standard plan's rate (null).
- New `admin/event-passes/event-passes.ts`, route `admin/event-passes`, nav
  under Plans.
- New `admin/tenant-detail/tenant-ticketing-controls.ts` on the
  organisation's page: pause / block / restrict and undo, each with a reason;
  refreshes the page's audit log.
- `admin/audit-log/audit-log-list.html`: the five new labels, a commission
  change as one line ("Celebrate plan: 2% → 2.5%").
- `admin/console/console-event.*`: a buyer-guest's tickets.

## Tests

New specs: `refund-policy-page`, `rsvp-form-tab.ticket-holder`,
`guest-tickets`, `ticketing-terms-page`, `refund-policy-editor`,
`event-passes`, `tenant-ticketing-controls`,
`core/models/ticket-9-admin-words`. Extended: `ticket-panel` (quote replaces
the estimate test), `order-page`, `ticket-sales-switch`,
`cancel-tickets-dialog`, `sales-panel`, `ticket-type-editor`,
`check-in.tickets`, `check-in-scanner`, `guest-archive-flow`,
`payout-settings`.

**Revert-and-fail** (one source edit, spec run, file restored):

| Behaviour | Edit | Result |
|---|---|---|
| Reply form hidden | `canReply === false` check removed | 3 of 4 fail |
| Quote total shown | total shows the subtotal | 2 fail |
| Requirements block the switch | refund policy line always met | 2 fail |
| Requirements block the switch | Start never disabled | 2 fail |
| Refund-policy page | the policy text swapped for the event name | 1 fails |
| Refund-policy page | the server's message shown instead of ours | 1 fails |
| Cancel dialog opens with no choice (F8) | opens on "I've refunded the buyer" | 2 fail |
| Cancel dialog: the organiser must choose (F8) | "Choose why…" check always passes | 1 fails |
| Ticketing off: Ticketing Terms nav (F9) | `feature: 'ticketing'` removed from the entry | 1 fails |
| Ticketing off: guest tickets (F9) | the `isVisible('ticketing')` check removed | 1 fails |

Follow-up specs: `cancel-tickets-dialog` (opens with no choice, must
choose, refund fields only under "I've refunded the buyer"; four refund
tests now choose it first), 14 pass. `ticketing-off` (Ticketing Terms nav
entry gone, its route guarded, a buyer's tickets on the guest page gone),
11 pass.

**Full suite**: 2,858 of 2,859 pass. The one failure is
`privacy-policy.spec` ("names the same kinds of provider…"), which this
branch doesn't touch; it fails on dev as well. `ng build` is clean, no
warnings.

**Layout**: a temporary harness (since deleted) mounted the buy panel, the
switch with the editor and sales, the cancel dialog, the refund-policy page,
Ticketing Terms, Event Passes, the controls panel and the guest's tickets
with mocked answers; headless Chrome checked 360, 390 and 1280 px for
sideways scroll and anything past the edge. One problem found and fixed (the
checklist's fix text at 360 px); then all 24 clear.

## Open items / next

Backend gaps:
- Round B's changelog has no "Frontend items" section (worked from its
  Changes and the code).
- The organiser's guest list API carries no tickets, so ticket labels on the
  organiser's guest list (D12) can't be shown; only the admin console has them.
- `GET /api/payout-account` doesn't say the organisation is restricted, so
  the payout page only learns it when a save is refused.
- STEERING.md's index line for this file and the F10 rule exist only in the
  frontend copy; the backend needs both, plus this file, then cmp and
  SHA-256 on both sides (F10).
- The public Pricing page's 2% (`core/models/ticket-commission.config.ts`)
  is still a mirrored constant; with per-plan rates (A2) there is no public
  endpoint for it.

Frontend:
- `estimatedTotalCents` in `ticket-money.util.ts` is now unused by the app
  (its own unit test remains); remove it in a later tidy-up.
- Not committed (the brief says so).
