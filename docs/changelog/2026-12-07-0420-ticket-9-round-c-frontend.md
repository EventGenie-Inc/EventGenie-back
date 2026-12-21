# Ticket 9, Round C (frontend): tickets on the guest list, the payout restriction, the public commission rates

## Ticket and round

Ticket 9 (ticket sales), Round C, frontend: show the three Round C backend
additions (`2026-12-06-2115-ticket-9-round-c.md`, "Open items / next").

## Branch

`feat/ticket-sales-round-c-frontend`, from `dev` (0847d86, which has the
ticket-sales frontend merge, PR #82). Worked in a git worktree at
`eventgenie-front/tmp/rc` (ignored by the repo, node_modules junctioned in), because other sessions
share the main checkout; the main checkout was left on `dev`, clean.

## Status

Done, not committed (2026-12-07)

## Brief

As given (2026-12-07), summarised:

- First: copy STEERING.md and docs/changelog/ from the backend (dev with
  Round C merged, or `feat/ticket-sales-round-c`), check every file with
  cmp and SHA-256, read the Round C changelog (its frontend items are the
  brief), start this changelog and its index line.
- 1. Organiser's guest list (`GET /api/events/:eventId/guests` returns each
  guest's tickets): buyer-guests show their ticket labels ("Thandi Nkosi ·
  Ticket 1 of 2") with type and status, a compact line or chip on the row and
  the full list where the guest's details open; voided or cancelled tickets
  clearly different from valid ones (label, not colour alone); nothing shows
  when ticketing is disabled, by the same check as the other ticket-sales
  screens.
- 2. Payout page (`GET /api/payments/subaccount`): `restricted` → a notice
  that payout changes are restricted by e-velope, contact support, and the
  edit disabled rather than refused after saving; `pendingChangeHeld` → a
  notice that the waiting change (with `pendingChange.effectiveAt` in plain
  words) is on hold until the restriction is lifted.
- 3. Pricing page: replace the hard-coded 2% with
  `GET /api/config/ticket-commission`; each plan's and pass's rate; while
  loading or on failure, no guessed number: leave the commission line out.
- 4. Plain words, no raw codes; 360px, 390px and laptop width; no change to
  free-event screens.
- 5. Specs for each; revert-and-fail on: labels shown, held notice shown, no
  rate shown on failure; then the full frontend suite.
- 6. Report; changelog kept as I go; don't commit.

## Copy check

`STEERING.md` and the six files of `docs/changelog/` copied from
`EventGenie-back` (`feat/ticket-sales-round-c`, 952b3ce, clean; the same
commit is in `origin/dev`) at the start: each `cmp` clean and its SHA-256
equal on both sides. STEERING.md changed by one line (the Round C index
line); the other five were already identical; the Round C file is new.

| File | SHA-256 |
|---|---|
| STEERING.md | 1b9820f873c37cd5d2df9c47b2948c61d3dfbfde5be8f1e6c8e5dea5420baa70 |
| 2026-12-06-1100-ticket-9-round-a.md | c31af8cfdb98cf1a1c0f7349df310a6a5e6a6bf738ddaba859d057fa5c7abd7e |
| 2026-12-06-1340-chore-test-tier-settings-cleanup.md | d7b6294eb51a81d1bac92a0305a9791c719fa991325477b68ce11743cec1c4bf |
| 2026-12-06-1443-ticket-9-round-a2.md | ce61f0f8699dca0da7899731cbd85efeff5245587f1a26ecf9ba76c48fac438f |
| 2026-12-06-1529-ticket-9-round-b.md | a568fe67a276f3c9559c81565e811a37857491db605b95762472661d285d0165 |
| 2026-12-06-1850-ticket-9-frontend.md | 3ca124af58df42bc5709c84d02c3ef75b31837bfc163c1ff741ff5e82282656b |
| 2026-12-06-2115-ticket-9-round-c.md | 69e453002adcd00b9b13ac7f5b6b97f3549f7016d2eec129b15160f4ed005f45 |

## Audit summary

- Guest list: the organiser's list (`control-center/guest-table`) is built
  from the invite list (`inviteToRow`); `GET /api/events/:eventId/guests`
  is already read beside it by the private control center (named plus-ones,
  `plusOneNamesByHost`) but not by the public one. Buyer-guests have an
  invite, so their tickets join the row by guest id. The guest details are
  `control-center/guest-detail-modal`. The other ticket-sales screens' check
  is `features.isVisible('ticketing')` (manage-event's Tickets tab).
- Payout page (`payouts/payout-settings`): `PAYOUT_ACCOUNT_RESTRICTED` is
  only met after a save (Round B frontend: a banner with the backend's
  words); the model has neither `restricted` nor `pendingChangeHeld`.
- Pricing page: **it shows no 2% today.** The ticket-sales paragraph
  ("Guests pay a 2% commission…") was removed on 2026-12-01 with launch
  pricing (d20ba91: "Ticket sales and the vendor marketplace are left off
  until they launch"). Only the unused constant
  `core/models/ticket-commission.config.ts` (`PLATFORM_COMMISSION_PERCENT`)
  remains; its spec named in the comment doesn't exist.

## Decisions

- 2026-12-07 (Claude, within the brief; flagged) C-F1: the brief's item 3
  meets the 2026-12-01 launch-pricing decision to leave ticket sales off the
  Pricing page until they launch. Both are kept: the rates come back, from
  the endpoint, inside the paid section and only while `ticketing` is
  visible (the same check as the other ticket-sales screens), so tenants
  see no change while ticketing is off and a super admin sees them marked
  "Hidden from organisations". The constant is removed.
- 2026-12-07 (Claude, within the brief) C-F2: the guest list row shows a
  short count under the status badge ("2 tickets, 1 cancelled"; "3 tickets,
  2 no longer valid" for mixed reasons), with every ticket's line on hover;
  the full list is in the guest's details (View): each ticket's name, type,
  code and status as a word ("Valid", "Cancelled", "Refunded", "Payment
  reversed"; "Not valid" for a status this screen doesn't know). A ticket
  that is no longer valid is also struck through, dashed and greyed, but
  the word carries the meaning. Hidden commas keep a screen reader's
  reading apart.
- 2026-12-07 (Claude, within the brief) C-F3: tickets show only while
  `features.isVisible('ticketing')` (manage-event's Tickets tab check),
  checked when the rows are built, so the table and details never see them
  with it off. The private list already reads the guests list (named
  plus-ones), so it keeps the tickets from that same answer; the public list
  now reads it too, but only while ticketing is shown (enrichment only:
  a failure leaves the list as it was).
- 2026-12-07 (Claude, within the brief) C-F4: payout restriction. With
  `restricted`, a notice (our words, with the support address as a link)
  and "Set up payouts" / "Change account" disabled. Cancelling a waiting
  change stays on: the backend refuses only set-up and change (`submit`),
  not cancel. A 403 `PAYOUT_ACCOUNT_RESTRICTED` after the page loaded still
  shows the backend's words (Round B) and now also turns the edit off.
  With `pendingChangeHeld`, the waiting change's line says it was due on
  `pendingChange.effectiveAt` (South African time, as the page's other
  dates), that it's on hold until e-velope lifts the restriction and takes
  effect after that, instead of "takes effect on". Both fields are optional
  in the model (an older backend sends neither: no notice, edit on).
- 2026-12-07 (Claude, within the brief) C-F5: Pricing. Each plan card and
  pass card carries its own line, "2.5% commission on ticket sales", from
  `GET /api/config/ticket-commission`, matched by tier; a plan the answer
  leaves out gets no line. Under the passes, one note without a number:
  buyers pay the commission and card fee on top, and an event uses the
  lowest rate of the plans that apply (STEERING's `resolveEventPlan` rule).
  While loading or after a failure, no rate line at all (the note has no
  number). The rates are asked for only once the section is shown.
- 2026-12-07 (Claude) C-F6: `marketing-pages.spec.ts`'s test "shows no
  ticket sales, commission or vendor marketplace, even with ticketing and
  vendors on, even to a super admin" pinned the 2026-12-01 rule that C-F1
  changes. Replaced by: with ticketing off (launch), no ticket sales or
  commission and no rate asked for; the vendor marketplace never shows. The
  file's `render` gains the HTTP providers the page now needs.
- 2026-12-07 (Levy) C-F7: a new project rule, added to STEERING.md in both
  repos: frontend rounds sync their changelog to the backend themselves (a
  `docs/<changelog-name>` branch from `dev` on a clean backend tree, the file
  and its index line, checked with `cmp` and SHA-256; only STEERING.md and
  docs/changelog/ touched in the backend; nothing committed). This round's
  sync: backend branch `docs/ticket-9-round-c-frontend-changelog`.

## Changes

All paths under `eventgenie-front/src/app/`.

Guest list (item 1):

- `core/models/guest.model.ts`: `Guest.source`, `Guest.tickets`,
  `GuestTicket`, `GuestTicketStatus`.
- `features/events/control-center/guest-tickets.util.ts` (new): status
  words, `ticketsByGuest`, `ticketCountLine`, `ticketLine`.
- `features/events/control-center/guest-row.model.ts`: `GuestTableRow.tickets`;
  `inviteToRow(invite, plusOnes, tickets)`;
  `archivedGuestRows`/`archivedGuestToRow(guest, withTickets)`.
- `features/events/control-center/guest-table/guest-table.{html,ts,css}`:
  the count under the status badge (`.eg-guest-table__tickets`), its
  hover list; the status cell stacks badge and count (wraps on phones).
- `features/events/control-center/guest-detail-modal/guest-detail-modal.{html,ts,css}`:
  the "Tickets" list.
- `features/events/control-center/private-control-center/private-control-center.ts`:
  `ticketsByGuest` from the guests list it already loads; `showTickets`.
- `features/events/control-center/public-control-center/public-control-center.ts`:
  loads the guests list for tickets while `showTickets` (and again with
  each list reload); `showTickets`.

Payouts (item 2):

- `core/models/payout-account.model.ts`: `restricted?`, `pendingChangeHeld?`.
- `features/payouts/payout-settings/payout-settings.{ts,html,css}`:
  `accountRestricted`, `changeHeld`; the notice, the disabled buttons,
  the held line; a 403 restriction also sets `restricted`.

Pricing (item 3):

- `core/services/public-ticket-commission.service.ts` (new):
  `PublicTicketCommissionService.get()`, `PublicTicketCommission`.
- `features/public/pricing-page/pricing-page.{ts,html,css}`:
  `showTicketSales`, `commission`, `planTicketRate`, `passTicketRate`,
  `TICKET_SALES_NOTE`, `ticketRateLine`; the rate lines and the note.
- `core/models/ticket-commission.config.ts`: deleted
  (`PLATFORM_COMMISSION_PERCENT`, unused since 2026-12-01; the spec its
  comment named never existed).

Docs: `STEERING.md` (this file's index line; otherwise byte-identical to
the backend's copy), `docs/changelog/2026-12-06-2115-ticket-9-round-c.md`
(copied), this file.

No free-event screen changed: the guest list's additions show only for
guests with tickets while ticketing is shown; payouts and Pricing' ticket
lines are ticket-sales only.

## Tests

New specs:

- `features/events/control-center/guest-tickets.spec.ts` (9): the words
  (counts, statuses, by guest); for the public and the private list, with
  the real control centre over mocked HTTP: the row count and its hover
  list, the details list ("Thandi Nkosi · Ticket 1 of 2, General · TK-001,
  Valid" / "…, Cancelled", the cancelled one styled apart, no raw codes),
  and with ticketing off nothing shows (the public list doesn't ask for the
  guests at all).
- `features/payouts/payout-settings/payout-settings.restriction.spec.ts` (7):
  the notice and disabled edit (with and without an account), none when not
  restricted or from an older backend, the held line with its date and
  Cancel still on, the usual line when not held, a 403 after load turning
  the edit off.
- `features/public/pricing-page/pricing-page.ticket-commission.spec.ts` (6):
  each plan's and pass's rate, nothing (no "%" at all) while loading or on
  failure, no line for a plan left out, super admin marked, nothing and no
  request with ticketing or payments off.
- `features/public/marketing/marketing-pages.spec.ts`: one test replaced
  (C-F6).

Revert-and-fail (each applied alone, its spec run, the file restored;
`git status` clean of them afterwards):

| # | Revert | Result |
|---|---|---|
| R1 | rows get no tickets (labels not shown) | 4 failed, 5 passed: row count and details list, public and private |
| R2 | private list skips the ticketing check | 1 failed: tickets shown with ticketing off |
| R3 | `pendingChangeHeld` ignored | 1 failed: the held notice |
| R4 | `restricted` ignored | 4 failed: notice, disabled edit (both states), held case, 403 after load |
| R5 | a guessed 2% on failure | 1 failed: "no rate on failure" |
| R6 | a guessed 2% while loading | 1 failed: "no rate while loading" |

Layout: a temporary harness (the real guest table and details, payout page
and Pricing page over mocked responses) in headless Chrome at 360, 390 and
1280px: no sideways scroll, every count, ticket, rate line and notice
inside its cell, card or page, in all 15 views. One fix came from it: the
ticket code no longer breaks inside "TK-…" at 360px. Harness, its
angular.json entry and build output removed afterwards.

`tsc --noEmit` clean for `tsconfig.app.json` and `tsconfig.spec.json`.

Full suite (`ng test --watch=false`, 04:43:45 to 04:45:08 SAST): 272
files, 268 passed, 4 failed; 2,886 tests, 2,875 passed, 11 failed, none in
a file this round touches:

- `check-in.spec.ts` (4), `check-in.stats.spec.ts` (4),
  `online-days.organiser.spec.ts` (2): 5 s/10 s timeouts under load; all
  pass run alone.
- `privacy-policy.spec.ts` (1), "Data Sharing providers": fails on `dev`
  itself (clean main checkout, 0847d86): the spec expects "Twilio:", the
  page says "SMSPortal:". Pre-existing, not touched here.

## Open items / next

- Backend: copy this file into `EventGenie-back/docs/changelog/` and add
  its index line there (STEERING project rule), then re-check both repos'
  `STEERING.md` and `docs/changelog/` with `cmp` and SHA-256.
- `privacy-policy.spec.ts` still expects "Twilio:" on both `dev` and `main`
  (733945d's message says the spec was changed to SMSPortal, but the file
  wasn't): a one-line spec fix, out of this round's scope.
- When the backend later sends `restricted` with a reason for the
  organisation's admins, the notice could show it; today the reason goes
  by email only (backend C2).
- Still a release blocker (backend): the lawyer's Ticketing Terms wording.
