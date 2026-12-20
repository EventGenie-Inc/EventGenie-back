# Ticket 14, Plans and subscriptions: Round 7b (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 7b frontend: SMS "Processing"
for customers, and the super admin's credit and plan (fulfilment)
requests. The frontend half of
`2026-12-17-0911-ticket-14-round-7b-sms-fulfilment.md`.

Read against backend dev at b79a762 (Round 7b and the Round 7 frontend
changelog merged).

## Branch

`feat/ticket-14-round-7b-frontend` (evelope-front), from `dev` at 24449a3
(Round 7 frontend merged; up to date with `origin/dev`), worked in the
worktree `eventgenie-front/tmp/r7b`. Nothing committed. Started 17 Dec,
16:55 SAST; finished 20 Dec.

## Status

Done, not committed. 43 new tests; 36 revert-and-fail mutations, all
caught; the production build and the spec typecheck are clean; the
browser check at 360px, 390px and 1280px is done. Full suite on mains
power, with the PC and screen kept awake: 336 files, 3397 tests, 0 failures.

## Brief

As given (2026-12-17). Work only in `evelope-front`, apart from the
backend docs sync at the end. Read the backend Round 7b changelog first,
especially its frontend notes. Audit the balance displays, the credit
refusal handling, the super admin organisation page (`/admin/tenants/:id`)
and the dashboard. Stop and report if anything doesn't fit.

1. **Customers.** Wherever the SMS balance shows (Subscriptions, the
   credits indicator, the calculator's "after this purchase"): processing
   SMS as "Processing" in a yellow status; with `planOnHold`, the plan's
   SMS as Processing too. Never mention that SMS is bought by hand or
   approved by anyone; at most "Your SMS credits are being set up. This
   usually takes a few hours." A shortage with `processing: true` shows the
   server's message as it is.
2. **Super admin, organisation page.** A "Credit and plan requests"
   section from `GET /api/admin/tenants/:tenantId/fulfilment-requests`:
   newest first, filterable by status. Processing (yellow), Fulfilled
   (green), Auto-approved (neutral), Cancelled (muted). Each shows what was
   bought or the plan, its SMS, the amount, the payment reference, the
   dates, and who fulfilled it with their note. Processing ones get "Mark
   as replenished": confirmed first, with an optional note, then `POST
   .../mark-replenished`. `alreadyFulfilled` refreshes quietly; a 409
   refreshes with the server's message.
3. **Super admin, dashboard.** A badge from `GET /api/admin/stats`
   (`fulfilment.processing`), only above 0, linking to a new list of every
   Processing request across organisations (`GET
   /api/admin/fulfilment-requests/processing`). Each row links to its
   organisation and has the same action.
4. **The 1280px top bar.** The role badge must not touch the credits pill
   when the email is long (cut the email short, its full value available).

Rules, tests and backend sync as in the Round 7 frontend: revert-and-fail
for each item; the full suite with 0 failures on mains power with the PC
and screen kept awake; the build and the spec typecheck clean; 360, 390
and 1280px; the `docs/ticket-14-round-7b-frontend` sync with cmp and
SHA-256. Report; don't commit.

## Audit summary

Nothing stopped the round. Read from backend dev's code as well as its
changelog (`message-credit.service.ts` `typeState` and `describe`,
`credit-purchase.service.ts` `afterOf`, `fulfilment-request.service.ts`,
`.router.ts`, `.types.ts`).

- **Balance displays of SMS:** the top bar's credits indicator,
  Subscriptions' SMS credits card, the calculator's "Your credits" and
  "After this purchase you'll have", and the payment callback's "You now
  have …" sentence. None read `processing` or `planOnHold`.
- **Refusal handling:** one reader (`creditRefusal`, `credits.model.ts`);
  shown under the server's message by `CreditRefusalActions` (announcement
  compose, scheduled reminders, skipped registration emails) and by
  `SendBlockedModal` (sends, resends, reminders); before a send by
  `CreditQuoteNote`, from `quoteLines` / `remindQuoteLines`. Every host
  already shows the server's message as it is.
- **Organisation page:** `TenantDetail` (card, custom tier, ticketing
  controls, users, events, audit log). **Dashboard:** `ConsoleDashboard`
  from `GET /api/admin/stats`.
- **The top bar:** the brand block (logo and role badge) had `flex: 1;
  min-width: 0` while the right side (credits, email, Log out) never
  shrank, so a long email squeezed the brand block below the badge's
  width and the badge ran into the credits pill.

Three things the backend gives that needed care, none blocking:

- While the plan's SMS is held, `unlimited` is false and `planAllowance`
  null on an unlimited plan: shown as it stood, the allowance would read
  "0".
- The quote's `after.sms.availableAfter` still counts the SMS being bought
  as usable; once paid it is Processing.
- The server's refusal message while SMS is processing still ends "Buy
  more credits, or send to fewer guests." The brief says to show it as it
  is, so it is; only the button changes.

## Decisions

My choices, within the brief:

- **The yellow status** is the shared badge with a new `processing`
  variant, from two new colour tokens (`--eg-warning`, `--eg-warning-soft`:
  6.1:1 light, 6.7:1 dark). Its words: "Processing", or "30 processing"
  when there is a count (`processingText`). The only other sentence is the
  brief's ("Your SMS credits are being set up. This usually takes a few
  hours."), shown once beside a balance that has SMS processing.
- **Subscriptions' SMS card:** while the plan's SMS is held, Remaining
  reads Processing (yellow) and an unlimited plan's allowance still reads
  Unlimited; any SMS being set up adds a "Processing" line with how many,
  then the sentence.
- **The top bar:** the SMS that can be used now, then the yellow "30
  processing" (or "Processing" with no count); the link's name says "(30
  processing)".
- **The calculator:** "Your credits" shows SMS left plus the yellow count
  and the sentence. "After this purchase" shows, for SMS, what can be used
  now and a yellow count of what is being set up now (the balance's
  `processing`) plus what this order adds, since every SMS bought is held;
  not the quote's `availableAfter`. The sentence isn't said here: it is in
  the present tense and nothing is bought yet.
- **The callback:** "… 40 SMS credits (30 processing) …", then the
  sentence. Not in the brief's list, but it shows the SMS balance right
  after buying SMS.
- **Refusals with `processing: true`:** the host shows the server's message
  as it is; under it the yellow Processing and the sentence; no "Buy more
  credits" for the SMS, and the SMS isn't said again as "Missing" (the
  server's message already says it). Anything else short in the same
  refusal (email, say) still gets "Missing" and "Buy more credits", for it
  alone. A CREDITS_NOT_IN_PLAN refusal short only of SMS that is processing
  shows no "See plans".
- **Before a send** (the quote beside Send): the quote's own lines stay
  ("Missing: 3 SMS credits.", accurate before sending); for SMS that the
  quote's refusal marks `processing`, Processing instead of "Buy more
  credits". The quote's refusal message ("… nothing was sent …") isn't
  shown before a send.
- **The requests list** is one component (`FulfilmentRequestList`) for the
  organisation page (with the status filter: All, Processing, Fulfilled,
  Auto-approved, Cancelled) and the cross-organisation page (no filter,
  each row linking to its organisation). The order is the server's (newest
  first). Kinds read "Credits bought", "Plan subscribed", "Plan upgraded";
  an unknown one (Round 8's) as it comes. SMS reads "1,000 SMS", "1,000 SMS
  a period", "Unlimited SMS a period" or "No SMS", grouped with commas as
  the backend's description beside it.
- **Mark as replenished:** a dialog ("Mark as replenished?", the
  organisation, what was bought, that its SMS become usable at once and
  the audit log records it; Not yet / Mark as replenished) with an
  optional note (up to 1,000 characters, checked before sending; a 422
  shows beside it). Success: "Marked as replenished", the list read again,
  and the organisation page's audit log refreshed. `alreadyFulfilled`: the
  list read again, nothing said. 409: the list read again, the server's
  message kept above it until the next action.
- **The section's place** on the organisation page: under the custom tier
  and ticketing controls, above Users, so the email's button
  (`/admin/tenants/:id`) lands near it.
- **The new page** is `/admin/fulfilment-requests`, "Processing requests"
  (with the count), also in the admin menu under Plans: the admin shell's
  spec requires every admin page in the menu. `/admin/**` is already
  noindex on prod.
- **The audit log** labels `FULFILMENT_REQUEST_FULFILLED` "Marked SMS as
  replenished" (the backend's frontend notes).
- **The dashboard badge:** above the numbers, a yellow "3 processing" with
  "Credit and plan requests waiting for SMS to be replenished", only when
  `fulfilment.processing` is above 0 (missing reads as none).
- **The top bar:** the brand block and the role badge keep their width;
  the right side takes the rest; the credits pill and Log out never
  shrink; the email gives way with "…", its full address as its `title`.

## Changes

Paths under `eventgenie-front/src/`.

New:

- `app/core/models/fulfilment-request.model.ts`: the request, its
  statuses, labels, badges and kinds, the SMS line, the 409 code.
- `app/features/admin/services/fulfilment-requests.service.ts`: an
  organisation's, every Processing one, mark replenished.
- `app/features/admin/fulfilment-requests/fulfilment-request-list` (ts,
  html, css): the list, the filter, the dialog.
- `app/features/admin/fulfilment-requests/processing-requests.ts`: the
  cross-organisation page.
- `app/shared/components/credits/sms-processing.ts`: the yellow status and
  its sentence.

Changed:

- `styles.css`: `--eg-warning`, `--eg-warning-soft` (both themes).
- `app/shared/components/badge/badge.ts`: the `processing` (yellow) and
  `muted` variants.
- `app/core/models/credits.model.ts`: `processing` and `planOnHold` on the
  balance, `processing` on a shortage; `smsProcessing`, `processingText`,
  `shortOfProcessingSms`, the wording; `needsOf` and `missingLine` leave
  out SMS that is processing; `quoteLines` takes the quote's refusal;
  `smsProcessing` on the quote lines.
- `app/core/models/credit-purchase.model.ts`: the callback's sentence.
- `app/core/models/admin-console.model.ts`: `fulfilment` on the stats.
- `app/core/models/custom-tier.model.ts`: the audit label.
- `app/features/tenant-shell/credits-indicator/credits-indicator.ts`,
  `subscription/` (ts, html, css), `buy-credits/` (ts, html): Processing.
- `app/shared/components/credits/credit-refusal-actions.ts`,
  `credit-quote-note.ts`,
  `app/features/events/control-center/send-blocked-modal/` (ts, html,
  css), `private-control-center.ts` (the quote's refusal passed on):
  Processing in place of "Buy more credits" for SMS.
- `app/features/admin/tenant-detail/tenant-detail` (ts, html, css): the
  section.
- `app/features/admin/console/console-dashboard.ts`, `console.css`: the
  badge.
- `app/features/admin/admin.routes.ts`, `admin-nav.config.ts`: the page.
- `app/features/tenant-shell/tenant-shell/` (html, css): the top bar.

## Tests

43 new tests in seven new spec files:

- `core/models/credits.round-7b.spec.ts` (8): the balance read, the words,
  needs and the missing line without SMS that is processing, a send's and
  a reminder's quote, the callback sentence, no word of why.
- `credits-indicator/credits-indicator.round-7b.spec.ts` (3): the yellow
  count, the plan held with no count, nothing processing as before.
- `subscription/subscription.round-7b.spec.ts` (5): the Processing line and
  sentence, Remaining while held, an unlimited plan held, nothing
  processing, no word of why.
- `buy-credits/buy-credits-page.round-7b.spec.ts` (5): "Your credits", and
  "After this purchase" with and without SMS processing, with nothing
  bought, and with the plan held.
- `shared/components/credits/sms-processing.round-7b.spec.ts` (5): under a
  refusal, the refused send's dialog (the server's message as it is),
  email short too, SMS not processing, before a send.
- `features/admin/fulfilment-requests/fulfilment-requests.spec.ts` (15):
  the details, the four statuses' colours, the action only on Processing,
  the filter, confirm then the note, an empty note, a long note,
  `alreadyFulfilled`, 409, the cross-organisation list; the dashboard badge
  (above 0, not at 0 or missing), the page's count, the organisation
  page's section, the route, menu entry and audit label.
- `tenant-shell/tenant-shell.round-7b.spec.ts` (2): the top bar's rules
  (jsdom does no layout; the browser check measured it), the email's
  title.

No existing spec needed changing; `admin-shell.spec` ("every admin page is
in the menu") asked for the menu entry.

### Revert and fail

36 mutations, one at a time: each applied, its specs run, the file
restored and its SHA-256 checked (and the whole diff's hash before and
after: unchanged). All caught.

| Item | Reverted | Failed |
| --- | --- | --- |
| 1 | the top bar's Processing never shown | 2 |
| 1 | `planOnHold` ignored (the plan's SMS held not shown) | 4 |
| 1 | Subscriptions: Remaining not Processing while held | 2 |
| 1 | Subscriptions: an unlimited plan's held allowance reads 0 | 1 |
| 1 | Subscriptions: no Processing line | 2 |
| 1 | Subscriptions: the sentence gone | 2 |
| 1 | the calculator's balance without Processing | 1 |
| 1 | "After this purchase": bought SMS counted as usable | 2 |
| 1 | "After this purchase": SMS already processing left out | 1 |
| 1 | a refusal: SMS processing offered to buy | 3 |
| 1 | refusal actions: no Processing | 2 |
| 1 | the refused send's dialog: no Processing, Buy shown | 2 |
| 1 | a refusal: SMS processing said again as missing | 4 |
| 1 | a quote: SMS processing offered to buy | 3 |
| 1 | the callback without the sentence | 1 |
| 2 | the list not in the server's order | 1 |
| 2 | the status filter not sent | 1 |
| 2 | Processing not yellow | 1 |
| 2 | Cancelled not muted | 1 |
| 2 | marked without confirming | 2 |
| 2 | the note not sent | 1 |
| 2 | `alreadyFulfilled` not quiet | 1 |
| 2 | 409: not read again | 1 |
| 2 | 409: without the server's message | 1 |
| 2 | "Mark as replenished" on every status | 2 |
| 2 | who fulfilled it not shown | 1 |
| 2 | the payment reference not shown | 1 |
| 2 | no section on the organisation page | 1 |
| 2 | the audit label missing | 1 |
| 3 | the dashboard badge shown at 0 | 2 |
| 3 | the badge not linking to the list | 1 |
| 3 | rows not linking to their organisation | 1 |
| 3 | no action across organisations | 1 |
| 4 | the brand block shrinking again (`flex: 1`) | 1 |
| 4 | the email not cut short | 1 |
| 4 | the email's full value not kept | 1 |

Three first stopped the build and so proved nothing: the top bar's
Processing (twice: an unused variable, then a narrowing to null), the
Processing line, and Cancelled (a badge name not in the type). Each was
rerun with one that compiles, and caught.

### Build and typecheck

`ng build` (production): no errors or warnings. `tsc -p tsconfig.app.json
--noEmit` and `tsc -p tsconfig.spec.json --noEmit`: clean.

### Browser check

A temporary harness in a scratch worktree (removed): mocked responses,
headless Chrome at 360px, 390px and 1280px, tabbing through each page
with the keyboard. Pages: the calculator (SMS processing with SMS in the
order; the plan held), Subscriptions (SMS processing; the plan held), the
callback (paid), a refusal and the refused send's dialog with SMS
processing, the dashboard with 3 processing, the organisation page (and
its Mark as replenished dialog), and the Processing requests page.

- No sideways scroll and no console errors on any page at any width.
- Every keyboard stop has a visible focus ring.
- The top bar at 1280px, with a 60-character email: the role badge 16px
  clear of the credits pill (with "1 000 processing" in it), the email cut
  short with its title.
- Tap targets: everything this round adds is 44px or more. Fixed on the
  way: an organisation link with a short name ("Bolt") was 30px wide; it
  now has a 44px minimum. Below 44px and not from this round: the skip
  link (41px), "Back to Organisations", the dashboard's event status
  links.
- Fixed on the way: the SMS line on a request read "1 000 SMS" beside the
  backend's "1,000 SMS, 100 emails"; it is grouped with commas now. The
  section sat tight under the ticketing controls' card; it has room above
  and below.

### Full suite

`ng test --watch=false`, 20 Dec 13:26 to 13:28 SAST, on mains power (Online at start and end), with the PC and screen kept awake (`SetThreadExecutionState`, display and system required): 336 test files, 3397 tests, all passed, 0 failures, first run.

## Open items / next

- **Round 8** once-offs (the Event Pass and its SMS top-up) will make
  requests of their own kind: the list shows an unknown kind as the
  backend names it until it has a label.
- The server's refusal message while SMS is processing still says "Buy
  more credits, or send to fewer guests." Shown as it is (the brief); the
  backend could drop "Buy more credits" from it when the only shortage is
  processing SMS.
