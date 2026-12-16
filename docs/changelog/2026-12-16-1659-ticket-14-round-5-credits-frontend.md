# Ticket 14, Plans and subscriptions: Round 5 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 5 frontend: invitation credits in
the screens. The frontend half of `2026-12-16-0925-ticket-14-round-5-credits.md`
(backend `feat/ticket-14-round-5-credits`, merged into backend dev at
6382f38) and its "Open items / next > Frontend".

## Branch

`feat/ticket-14-round-5-credits-frontend` (evelope-front), from `origin/dev`
at 499091c (up to date), worked in the worktree `eventgenie-front/tmp/r5-credits`.
Nothing committed.

## Status

Done, not committed. Built and tested: 44 new tests; 33 revert-and-fail
mutations, all caught (two only after a rerun or an added assertion); the
build and the spec typecheck are clean; the browser check at 360px, 390px
and 1280px is done. Full suite on mains power: 3,236 passed, 0 failed
(316 files). Nothing committed.

## Brief

As given (2026-12-16). Work only in `evelope-front`, apart from the backend
docs sync at the end. Read the backend Round 5 changelog first. Audit:

- the send, resend and approval flows;
- the guest list and Add guest;
- the public registration page;
- the Subscriptions page;
- the super admin's tier and custom-tier editors.

Stop and report if anything doesn't fit.

1. **The balance** from `GET /api/credits`. On Subscriptions, each credit
   type shows its plan allowance, used, remaining, bought and next refill
   date, with "Unlimited" when unlimited. A small credits indicator in the
   app shell opens Subscriptions and stays out of the way on phones.
2. **Before sending** (bulk send, resend, approvals), call
   `POST /api/events/:eventId/invites/credit-quote`. Beside Send show "This
   uses N email credits and N SMS credits. You have X and Y." If the send
   doesn't fit, disable Send and show what's missing, with "Buy more
   credits" (to Subscriptions until Round 7). An unlimited type shows no
   count.
3. **Refusals, handled in one place.**
   - `CREDITS_INSUFFICIENT`: the server's message, how many are missing,
     and "Buy more credits".
   - `CREDITS_NOT_IN_PLAN`: the upgrade message with "See plans".
   - A refused send keeps the selection.
4. **Registration emails skipped for want of credits.** Changed by Levy's
   adjustments below.
5. **Remove every frontend block and warning on the per-event guest
   limit.** Keep the 5,000 safety cap and the venue or day capacity.
6. **Tier editors:**
   - the Seats hint;
   - the email and SMS credit hints, in the brief's words;
   - the reminder and announcement hints stay until Round 6.

Rules: use existing components and the shared wording; 44px tap targets and
visible focus; 360px, 390px and 1280px with no sideways scrolling and no
console errors.

Tests:

- revert-and-fail for each item;
- the full suite with 0 failures, on mains power with the PC and screen
  awake;
- the build and the spec typecheck clean.

Backend sync: create `docs/ticket-14-round-5-credits-frontend` from an
up-to-date backend dev, in a worktree under
`EventGenie-back/.claude/worktrees/`. Copy this changelog and its STEERING
index line there, and check both with cmp and SHA-256. Don't commit.

## Audit summary

Read on `origin/dev` at 499091c, against backend dev at 6382f38. Two things
didn't fit; I stopped and reported them before building.

**The two misfits.**

- **Approvals can't be quoted.** The credit-quote route takes only `SEND`
  (guest ids) and `RESEND` (one invite), and refuses public events. Approvals
  happen only on public events, through the Approvals screen
  (`pending-registrations`). The brief's "quote before approvals" can't call
  the server.
- **Item 4 has no data to show.** A guest whose registration email was
  skipped can't be found: the backend gives only an organisation-wide
  `registrationEmailsSkipped` count on `GET /api/credits`. It has no
  per-event or per-guest list, and the count never goes down when someone is
  emailed later. The resend route also refuses public events, so no "send
  them now" action can call it.

**Send and resend** (`private-control-center`):

- Bulk send opens a `ConfirmModal` ("Send invitations to N guests?") and
  posts the selection.
- Resend sent straight from the row, with no confirm.
- A 403 opened `SendBlockedModal` as a plan block ("See plans").
- The daily email limit had its own branch.
- The selection was kept after a refusal already.

**The guest-limit blocks this round removes:**

- the Add guest and import refusals (`byPlan` opened the upgrade route);
- the Event Pass panel's "N of M guests" bar and its upsell;
- the registration cap held to the plan's guest limit
  (`CAP_ABOVE_PLAN_LIMIT`).

`EVENT_GUEST_CEILING` (5,000) and the venue or day capacity are separate
and stay.

**The public registration page** already showed the server's message on
success, so `emailSent: false` shows the backend's own "You're registered.
We couldn't email your e-velope this time, so the organiser will send it to
you." without any change. A spec now pins it.

**Subscriptions** showed the plan and its limits, with no credits.
**Tier editors:** both say "Max SMS per month", the plan summary says
"Texts per month", and one shared hint `ALLOWANCE_HINT` says none of the
allowances is applied yet.

## Decisions

**Levy, 16 Dec (option B, adjusted), in reply to the stop and report:**

- **Approvals:** the quote is worked out on the screen from `GET
  /api/credits`: 1 email credit per registrant with an email, against
  `email.available`. `emailSkipped: 'NO_CREDITS'` on an approval gets its own
  out-of-credits wording on the Approvals screen, in place of "They can
  register again to get it".
- **Item 4:** no organisation-wide count and no "send them now" action this
  round. A backend round is adding a per-event list; the note and the action
  come in the Round 6 frontend. Only the spec for the public registration
  page's message is added.
- **Rename "Max SMS per month" to "SMS credits / period"** in both tier
  editors and the plan summary.
- **On events with an active pass**, the quote's `EVENT_BUNDLE` source reads
  "uses N of this event's texts".
- Everything else as briefed.

**Choices made in the round:**

- **One place for refusals: `creditRefusal(err)`** (`core/models/credits.model.ts`)
  recognises both codes and their `details.shortages`. `SendBlockedModal`
  takes the result (`credits` input) and shows:
  - the server's message;
  - the missing line ("Missing: 2 email credits and 1 SMS credit.");
  - "Buy more credits" for `CREDITS_INSUFFICIENT`, or "See plans" (the
    shared `SeePlans`, feature "Invitation credits") for
    `CREDITS_NOT_IN_PLAN`.

  Send and resend both route through it. A credit refusal is never treated
  as a plan block, and the selection is kept.
- **"Buy more credits"** (`BuyCredits`) follows the "See plans" role rule:
  - a tenant admin with payments on gets the button (to `/subscription`
    until Round 7);
  - a tenant admin with payments off gets nothing;
  - anyone else reads "Ask your account admin to buy more credits."
- **The quote** (`CreditQuoteNote`) sits inside the send confirm under the
  question, through `ConfirmModal`'s projected content. It shows "Checking
  your credits…" while it loads. The confirm button is disabled
  (`confirmDisabled`, new on `ConfirmModal`) only when the quote says the
  send doesn't fit. If the quote request itself fails, Send stays enabled:
  the server still refuses a send that doesn't fit, and that refusal is
  handled.
- **Resend now asks first** ("Send the invitation to {name} again?"), so
  its quote has a place beside the button. A refused resend says "Nothing
  was sent." in the blocked dialog.
- **Quote wording:**
  - A channel with nothing needed, an unlimited channel, and the pass's
    texts are left out of the "This uses … You have …" sentence.
  - Pass texts read "This uses N of this event's texts. A left." ("It also
    uses" after an email sentence). It always says "texts", since "1 of
    this event's text" reads wrong.
  - A short bundle reads "This event needs N more text(s)."
- **Approvals:**
  - The approval quote shows above the list.
  - Approve is disabled on a registrant with an email address when
    `email.available` is 0. Registrants without an email can still be
    approved.
  - No count shows when email is unlimited.
  - The balance is read again after each approval.
- **The indicator:**
  - It shows only to a tenant admin, while payments or custom tiers are
    visible.
  - It reads "125 email · 40 SMS" from `available` (plan remaining plus
    bought), or "Unlimited" for an unlimited type. SMS shows only while
    the SMS feature is on.
  - It sits in the top bar from 721px. On phones a copy sits in the menu
    drawer instead.
  - The top-bar copy reads the balance once. Subscriptions, Send and
    Approvals read it again after they change it.
- **The guest limit:**
  - Add guest and import react only to `EVENT_GUEST_CEILING`. Their other
    403s show the server's message with no upgrade route.
  - The Event Pass panel shows only "N guests".
  - The registration cap hint is "Includes plus-ones. Leave empty for no cap."
- **Hints:**
  - Seats: "Applied now. Lowering it pauses team members in organisations
    over the new limit; you'll see how many first. Empty means unlimited."
  - Email credits and SMS credits / period: "Applied per billing period.
    Empty means unlimited; 0 means none." Each hint is linked to its field
    with `egHint`.
  - The group hint now names what isn't applied yet: "Leave a box blank for
    no limit. Enter 0 to allow none. Reminder rounds and announcements are
    saved now and not applied to organisations yet."

## Changes

All under `eventgenie-front/src/app/`.

**Shared credits pieces (new)**

- `core/models/credits.model.ts` holds:
  - the types for `GET /api/credits` and the quote;
  - `CREDITS_INSUFFICIENT`, `CREDITS_NOT_IN_PLAN`, `creditRefusal()`;
  - `creditCount()`, `missingLine()`;
  - `quoteLines()`, `approvalQuote()`, `approvedWithoutCredits()`.
- `core/services/credits.service.ts`: `balance` signal, `getBalance()`,
  `refresh()`, `quote(eventId, SEND | RESEND)`.
- `core/models/credits.testing.ts`: balance and quote fixtures, and
  `provideCreditsStub()`.
- `shared/components/credits/buy-credits.ts`: `BuyCredits`.
- `shared/components/credits/credit-quote-note.ts`: `CreditQuoteNote`.
- `shared/components/confirm-modal/confirm-modal.{ts,html}`: the
  `confirmDisabled` input.

**1. Balance**

- `features/tenant-shell/subscription/subscription.{ts,html,css}`: the
  "Invitation credits" section (`#credits`). It has a card per type with
  Plan allowance, Used, Remaining, Bought (or "Unlimited") and Next refill;
  "Couldn't load your credits." with Retry on failure; and SMS only while the SMS
  feature is on. `creditLines()` is exported.
- `features/tenant-shell/credits-indicator/credits-indicator.ts` (new):
  `CreditsIndicator`, a link to `/subscription` with the accessible name
  "Invitation credits: … Open Subscription.", 44px high, with a visible focus
  ring.
- `features/tenant-shell/tenant-shell.{ts,html,css}`: the indicator in the
  top bar (hidden at 720px and below) and in the drawer.

**2 and 3. Quote and refusals**

- `features/events/control-center/private-control-center/private-control-center.{ts,html}`:
  - the SEND quote when the confirm opens; the confirm disabled while it
    doesn't fit;
  - the Resend confirm with its RESEND quote;
  - credit refusals into `SendBlockedModal` with
    `sendBlockedCredits`, and not as a plan block;
  - the balance read again after a send or resend;
  - the send confirm no longer carries the SMS pool sentence (the quote
    replaces it; reminders keep theirs).
- `features/events/control-center/send-blocked-modal/send-blocked-modal.{ts,html,css}`:
  the `credits` input, the missing line, and "See plans" or "Buy more
  credits".
- `features/events/control-center/public-control-center/pending-registrations/pending-registrations.{ts,html}`:
  - the approval quote above the list;
  - Approve disabled when out of credits;
  - the `emailSkipped: 'NO_CREDITS'` wording ("{name} approved, but you're
    out of email credits, so their invitation email wasn't sent.");
  - the balance read on load and after each approval.
- `core/models/public-event.model.ts`: `emailSkipped?: 'NO_CREDITS'`.

**5. The guest limit**

- `private-control-center.ts` and `.html`: `byPlan`, the guest-limit
  upgrade feature and its "See plans" routes removed from Add guest and
  import.
- `features/events/event-pass/event-pass-panel/event-pass-panel.{ts,html,css}`:
  the guest bar, the "approaching" state and the next-tier upsell removed;
  "N guests" only.
- `features/events/control-center/public-control-center/registration-settings-panel/registration-settings-panel.{ts,html}`:
  the plan-limit check on the cap, `CAP_ABOVE_PLAN_LIMIT` and the plan-limit
  text removed.

**6. Tier editors**

- `core/models/subscription-tier.model.ts`: `SEATS_HINT`, `CREDITS_HINT`,
  `SMS_CREDITS_LABEL`, per-field hints on `ALLOWANCE_FIELDS`, the new
  `ALLOWANCE_HINT`.
- `features/admin/custom-tiers/custom-tiers.{ts,html}` and
  `features/admin/subscription-tiers/subscription-tiers.{ts,html}`: "SMS
  credits / period" as label and list heading; the per-field hints linked
  with `egHint`.
- `core/models/plan-summary.util.ts`: "SMS credits / period" (was "Texts
  per month").

**Docs:** this changelog, and STEERING.md. STEERING.md is backend dev's
copy, which has its Round 5 index line the frontend lacked, plus this
round's index line.

## Tests

New specs (44 tests):

- `core/models/credits.model.spec.ts` (14):
  - the quote sentence: both types, one of a type (singular), unlimited,
    a type nothing is sent by;
  - what is missing when the send doesn't fit;
  - the pass's texts, and a pass running short, said without "Buy more
    credits";
  - `creditRefusal` for both codes and any other refusal;
  - `approvalQuote` with credits, none left, and unlimited or unknown;
  - the out-of-credits approval wording.
- `private-control-center.credits.spec.ts` (11):
  - opening Send asks the quote for exactly the selected guests and shows
    it beside Send;
  - when it doesn't fit: Send disabled, what is missing, "Buy more credits"
    to Subscription; an event admin is told to ask instead;
  - unlimited: no count;
  - an active pass: "uses N of this event's texts";
  - a quote that fails to load leaves Send alone;
  - `CREDITS_INSUFFICIENT`: the server's message, what is missing, "Buy
    more credits", the selection kept, not a plan block;
  - `CREDITS_NOT_IN_PLAN`: the upgrade message with "See plans";
  - Resend asks first with its quote; disabled and nothing sent when it
    doesn't fit; a credit refusal in the same dialog, not a toast.
- `pending-registrations.credits.spec.ts` (5):
  - with credits: what an approval uses and what is left;
  - out of credits: Approve off for a registrant with an email, on for one
    without, with what is missing;
  - unlimited: no count, Approve on;
  - `emailSkipped: 'NO_CREDITS'`: its own wording, and the balance read
    again;
  - an email that failed for another reason keeps its wording.
- `subscription.credits.spec.ts` (4): allowance, used, remaining, bought and
  the next refill date for each type; "Unlimited"; no SMS credits while
  texts are off; a failed read says so, with Retry.
- `credits-indicator.spec.ts` (4):
  - a tenant admin: the balance read once, what is left, a link to
    Subscription;
  - "Unlimited", and no SMS while texts are off;
  - an event admin: nothing, and no request;
  - payments and custom plans both off: nothing.
- `features/admin/tier-editors.round-5.spec.ts` (5):
  - the standard tiers: the Seats and Email credits hints read with their
    fields; "SMS credits / period" with the credits hint; reminders and
    announcements keep the group wording;
  - the custom tiers: the list says "SMS credits / period"; the form's
    hints are read with their fields.
- `register-page.credits.spec.ts` (1): `emailSent: false` shows the
  backend's message as sent, in a status, with no error and no "register
  again".

Changed specs:

- `private-control-center` limits, import-failure and upgrade: the
  guest-limit routes rewritten as "no guest-limit upgrade route (Round 5)";
  the 5,000 ceiling kept.
- Every `private-control-center` spec gets `provideCreditsStub()`. Resends
  confirm first.
- `event-pass-panel.spec.ts`: rewritten for the guest count.
- `registration-settings-panel.spec.ts`: the plan-limit tests replaced by
  "no guest limit beside the cap or on it".
- `plan-summary.util.spec.ts`: the label.
- `manage-event.publish-pass-panel.spec.ts`: the fixture's `limit` null
  (what the backend now sends), and "7 guests" in place of "7 of 50 guests".
  This was found by the full suite, not by the touched-area run.
- The subscription and pending-registrations specs get `provideCreditsStub()`.

The touched-area suites (control centre, event pass, tenant shell, admin,
core models, shared components, register) ran 113 files: 1,139 passed,
0 failed. The spec typecheck (`tsc -p tsconfig.spec.json`) is clean, and
`ng build` is clean (exit 0, no warnings or errors).

### Revert and fail

Each item was broken on purpose by a script (`mutate.js`, in the session
scratchpad):

- one exact replacement;
- the named specs run;
- the file written back and its SHA-256 checked.

33 mutations; every file was restored. On the first pass:

- 3b didn't compile (a comparison TypeScript rejects). It was rewritten as
  an always-false check and caught.
- 3e survived: with a credit refusal also flagged as a plan block, the
  dialog looked the same. An assertion on `sendBlockedByPlan` was added, and
  it was caught.

| # | Mutation | Failed |
|---|---|---|
| 1a | Subscription: allowance shows a number, not Unlimited | 1 |
| 1b | Subscription: no next refill date | 1 |
| 1c | Indicator shown to every role | 1 |
| 1d | Indicator: wrong number (plan remaining, bought left out) | 1 |
| 2a | Send asks for no quote | 8 |
| 2b | Send not disabled when it doesn't fit | 2 |
| 2c | Unlimited email shows a count | 2 |
| 2d | Pass texts worded as SMS credits | 2 |
| 2e | Missing line dropped | 7 |
| 2f | Resend sends without asking (no quote) | 3 |
| 2g | No "Buy more credits" for a tenant admin | 5 |
| 2h | Approve not blocked out of credits | 1 |
| 2i | Approval quote counts the plan only, not `available` | 1 |
| 3a | Send refusal: credits not passed to the dialog | 2 |
| 3b | `NOT_IN_PLAN` gets "Buy more credits", not "See plans" | 0 (no compile), then 1 |
| 3c | A refused send clears the selection | 2 |
| 3d | `creditRefusal` ignores `CREDITS_NOT_IN_PLAN` | 2 |
| 3e | Credit refusal on send also flagged as a plan block | 0, then 1 (assertion added) |
| 3f | Resend credit refusal becomes a toast | 1 |
| 4a | `emailSkipped: 'NO_CREDITS'` gets the old register-again wording | 2 |
| 4b | Register page: the backend's no-email message replaced | 1 |
| 5a | Event Pass panel shows "N of M guests" again | 5 |
| 5b | Registration cap held to the plan's guest limit again | 2 |
| 5c | Add guest 403 closes the form as a guest-limit block | 1 |
| 5d | Import 403 refused as a guest-limit block | 1 |
| 5e | Ceiling no longer blocks Add guest (5,000 cap kept) | 1 |
| 6a | Seats hint dropped | 2 |
| 6b | Email credits hint dropped | 2 |
| 6c | SMS label back to "Max SMS per month" | 4 |
| 6d | Custom tier SMS credits hint dropped | 1 |
| 6e | Standard tier SMS hint not linked to its field | 1 |
| 6f | Plan summary label back to "Texts per month" | 1 |
| 6g | Group hint still says nothing is applied | 2 |

### Browser check

The check used a temporary harness in a scratch worktree: the real
`TenantShell` and pages with mocked responses, driven by headless Chrome
over CDP at 360px, 390px and 1280px. It covered:

- Subscriptions with both credit cards;
- the send confirm fitting, short and refused (`CREDITS_INSUFFICIENT`);
- the Resend confirm;
- Approvals with credits and out of credits;
- both tier editors.

Results:

- No sideways scrolling on any page at any width.
- No console errors. The harness's own fixture needed the pass endpoints
  answered; that was harness-only.
- The top-bar indicator is hidden at 360px and 390px and shown at 1280px;
  the drawer copy shows on phones.
- Every new control is 44px or more: the indicator (176×44, 268×44 in the
  drawer), Buy more credits (140×44), Resend (97×44), Approve (87×44).
- Focus, checked with real Tab key presses: a 2px solid ring on the
  indicator, Buy more credits, Cancel, Close, Resend and Approve. A disabled
  Send is out of the tab order, as expected.
- The controls flagged under 44px are existing ones: checkboxes, toggles
  and the skip link.

The harness and its worktree were removed afterwards.

### Full suite

`ng test --watch=false`, 16 Dec, on mains power (`PowerLineStatus=Online`
at the start and end of each run). The PC and screen were kept awake with
`SetThreadExecutionState` (continuous, system and display required), and
there were no sleep or power events in the System log during any run.

- **16:53:17 to 16:54:26 SAST:** 1 failed, 3,235 passed.
  `manage-event.publish-pass-panel.spec.ts` still expected "7 of 50
  guests", a real miss from item 5. The spec was updated as above.
- **16:55:19 to 16:56:25:** 5 failed, 3,231 passed. All five were in two
  files this round doesn't touch (`guest-rsvp-page.archived.spec.ts` and
  `check-in.spec.ts`); both had passed in the first run. The errors were
  TestBed cascades ("Cannot configure the test module when the test module
  has already been instantiated") and one leftover request, the known
  flakiness under load. Run alone, both files passed (9 of 9).
- **16:57:00 to 16:58:07 (67 s):** **316 files passed, 3,236 tests passed,
  0 failed.**

The spec typecheck and `ng build` were run again after the spec change:
both clean.

## Open items / next

- **Item 4 (Round 6 frontend):** the note on registration emails skipped
  for want of credits, and the "send them now" action, once the backend's
  per-event list is in.
- **Approve is blocked** when out of email credits, for registrants with an
  email address. The backend would accept the approval without the email
  (`emailSkipped`). The block follows the brief's "disable Send"; Levy may
  prefer approving with a warning instead.
- **"Guests per event"** still shows in the plan summary, though the
  backend no longer enforces it. It was left for Levy to decide.
- **The Event Pass panel's SMS line** still says "monthly allowance"
  (`smsFrom: MONTHLY_ALLOWANCE` in the plan view). Reminders stay on the
  monthly quota until Round 6.
- **The pass purchase cards** still read "up to N guests".
- **"Buy more credits"** goes to Subscriptions until Round 7 adds buying.
