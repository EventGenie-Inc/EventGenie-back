# Ticket 14, Plans and subscriptions: Round 8 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 8 frontend: once-offs replace
Event Passes and SMS bundles. The frontend half of
`2026-12-17-1700-ticket-14-round-8-once-offs.md`.

Read against backend dev at 9aa7e95 (Round 8 and the Round 7b frontend
changelog merged); the addition below against f59bf03 (Round 9 merged).

## Branch

`feat/ticket-14-round-8-frontend` (evelope-front), from `dev` at cb6c453
(Round 7b frontend merged; up to date with `origin/dev`), worked in the
worktree `eventgenie-front/tmp/r8`. Nothing committed. Started 20 Dec,
13:35 SAST; finished 21 Dec.

## Status

Done; all decisions confirmed by Levy (21 Dec). 46 new tests; 43
revert-and-fail mutations, all caught; the production build and both typechecks are clean; the browser
check at 360px, 390px and 1280px is done. Full suite on mains power, with
the PC and screen kept awake: 340 files, 3412 tests, 0 failures.

## Brief

As given (2026-12-20). Work only in `evelope-front`, apart from the
backend docs sync at the end. Read the backend Round 8 changelog first,
especially its frontend notes and its list of places that sell passes;
audit them; stop and report if anything doesn't fit.

1. **Subscriptions, "Once-off" section** from `GET /api/once-offs`: each
   tier's price, "30 days of [tier]", and its refusal reason when it can't
   be bought; before buying, the quote from `POST /api/once-offs/quote`
   (from and to dates, extend or replace, its notice that unused days
   aren't refunded, as sent); Buy goes to Paystack, then the new
   `/billing/once-off/callback`, which reconciles and shows the result.
   Only users with `canBuyCredits` see Buy; others "Ask your account admin".
2. **The current once-off:** on Subscriptions and in the plan summary,
   "[Tier] once-off until [date]" while `onceOff.inForce` (from
   `/api/subscriptions` or `/api/tenants/me`). Its SMS uses the existing
   Processing display.
3. **Tier gating** (`tier-gate.service` and anything like it) follows
   `planSettings` from `/api/tenants/me`.
4. **Remove every place that sells Event Passes or SMS bundles:** the
   events/event-pass pages; `event-pass-gate` in Manage Event and the event
   wizard; the pass panel's buy actions in the guests tab; the PassPurchase
   route and its callbacks; the pass tiers on the pricing page. Keep showing
   active passes (read-only, until their event ends). Keep old callback
   routes working for checkouts already started. Handle 410
   `EVENT_PASS_RETIRED` and `SMS_BUNDLE_RETIRED` with a plain message
   pointing to once-offs.
5. **Pricing page:** once-off prices from `GET /api/config/plans`
   (`onceOffPriceCents`, `onceOffDays`) replace the pass tiers.
6. **Super admin Event Passes page:** read-only, with a note that passes
   are retired and existing ones run until their events end. Remove
   anything that edits pass prices or creates passes.
7. Leave the terms page wording alone (the lawyer is updating it).

Rules, tests and backend sync as in the Round 7b frontend. Report; don't
commit.

**Addition (21 Dec, after approval, backend Round 9 merged):** in the
calculator's "After this purchase", show `after.sms.processingAfter` as the
yellow Processing count (`availableAfter` no longer includes SMS being
bought). A revert-and-fail test, the related specs and the full suite.

## Audit summary

Nothing stopped the round. Read from backend dev's code as well as its
changelog (`once-off.router.ts`, `.service.ts`, `.types.ts`, the 410s in
the pass and bundle routers, `GET /api/config/plans`).

- **Places that sold passes or bundles:** `/events/:id/pass/purchase`
  (PassPurchase); the SMS bundle modal (SmsBundlePurchase) opened from
  the pass panel; EventPassGate in Manage Event (locked tabs, Vendor
  Discovery, the `?upgrade=` redirect, the tickets and updates tabs, the
  guests tab) and in the event wizard's edit mode ("Upgrade, or unlock
  this event"); the pass panel's buy and upgrade buttons; the pricing
  page's pass tiers, its SMS per-text price and the Large pass design
  note; the features page's tags ("Paid plans and passes"); the super
  admin Event Passes editor (price, commission). `EventPassService`'s
  purchase calls and the pass purchase signal.
- **Kept:** the pass callbacks (`/billing/event-pass/callback`,
  `/billing/event-pass/sms-bundle/callback`) for checkouts already
  started; the pass panel's active pass, its expiry and the event's
  payments; `GET /api/events/:id/pass`.
- **Tier gating** already reads `planSettings` everywhere
  (`TierGateService.gate`, `tierGuard`, `eventTierGuard`, the wizard, the
  sidebar); a once-off in force is already in them (the backend's plan is
  the higher of the two). No change was needed; a test now proves it.
- **The plan summary:** the only one in the app is the Current plan card
  on Subscriptions.
- `/billing/**` is already noindex on prod (`firebase.json`).

One thing the backend gives that needed care, not blocking: its
`SMS_BUNDLE_RETIRED` message points to SMS credits ("Buy SMS credits for
your organisation instead."); the brief asks for a message pointing to
once-offs.

## Decisions

My choices, within the brief:

- **The section** sits under the plans on Subscriptions, heading
  "Once-off", anchor `#once-off`, with one line: "A plan's full limits for
  30 days, paid once. No subscription, nothing renews." It is shown only
  while payments are on. Cards: the tier, its price (R299, as on the
  plans), "30 days of [tier]", the backend's refusal message when it can't
  be bought (Buy then off), and "Buy [Tier] once-off".
- **Before paying:** Buy asks for the quote and opens "Buy the [Tier]
  once-off?": "R1,099, paid once. [what it does] You'll be taken to
  Paystack to pay.", where what it does is "Elevate from 20 December 2026
  to 19 January 2027.", "Extends your Elevate once-off from … to …." or
  "Replaces your Celebrate once-off with Elevate from … to …."; then the
  quote's notice as sent; "Continue to Paystack" / "Not now".
- **Refusals** use the shared payment refusal (as the other checkouts):
  409 `PAYMENT_ALREADY_PENDING` names "the Elevate once-off" and offers the
  earlier checkout; 409 `ONCE_OFF_NOT_AN_UPGRADE` / `ON_CUSTOM_TIER` show
  their message and read the options (and the plan) again.
- **Ask your account admin:** "Ask your account admin to buy a
  once-off.", with the options still shown, without Buy (`canBuy`).
- **The callback** (`/billing/once-off/callback`, payments on, no role
  gate, like the credits callback): "Confirming your payment…", then "Once-off
  plan paid": "You're on Elevate until 16 January 2027." (or "Your Elevate
  once-off runs until …" when it starts later), with the Round 7b sentence
  when its SMS is being set up; the plan is read again at once so what it
  unlocks unlocks. Its action: "Go to Subscription" (to `#once-off`); a
  cancelled checkout: "Try again" to the same place.
- **The current once-off:** in the Current plan card, a green "Once-off"
  badge and "Elevate once-off until 16 January 2027", only while in force,
  from `/api/subscriptions`, else `/api/tenants/me`. The SMS card already
  shows Processing (Round 7b).
- **Locked features** now open the shell's prompt, which reads "[Feature]
  isn't included in your current plan. Open Subscription to upgrade, or to
  buy a once-off for 30 days?"; the wizard's edit-mode hints say
  "Upgrade".
- **The old purchase address** `/events/:id/pass/purchase` redirects to
  `/subscription#once-off`. The pass and bundle callbacks' cancelled
  action is "See once-offs" (there is nothing to try again).
- **410s:** my own wording, both pointing to once-offs, with a "See
  once-offs" link and no Try again: "Event Passes are no longer sold. A
  once-off on the Subscriptions page gives a plan for 30 days." and "SMS
  bundles are no longer sold. A once-off on the Subscriptions page includes
  its plan's SMS credits for 30 days." No screen can reach them now (the
  purchase calls are gone); they are there for any that would.
- **The pass panel** is read-only: the active pass, its expiry and the
  event's payments; without a pass, "SMS for this event use your account's
  SMS credits."
- **Pricing:** a "Once-offs" section in place of the passes, one card per
  plan with a once-off price (Free has none), its price and "30 days of
  [plan]", from the config, and "Buy a once-off from Subscriptions, once
  you've signed up."; none while the config hasn't answered. The lead now
  reads "Simple plans in rand, and a once-off when you need a plan for 30
  days." The SMS per-text price and the Large pass design note went with
  the passes. The features page's tags read "Paid plans and once-offs"
  and "Elevate, as a plan or a once-off".
- **Super admin Event Passes:** each pass's price, features and
  commission, read-only, under "Event Passes are retired: no new pass can
  be bought. Passes already bought run until their events end.
  Organisations buy a once-off plan on their Subscriptions page instead."
  The price and commission editor is gone (`updateEventPassTier` removed).
- **Labels from the backend's notes:** fulfilment kind `ONCE_OFF` "Once-off
  plan"; ledger "Once-off checkout started", "Once-off paid", "Once-off
  payment failed"; mismatch `NOT_GRANTED` "Paid but not granted: refund".
- The terms page is untouched (it still mentions passes).
- **"After this purchase" (the addition):** the SMS row's number is the
  quote's `availableAfter` as sent, and its yellow count the quote's
  `processingAfter` (what is being set up now plus this order), no longer
  worked out from the balance and the order. The plan's SMS still held
  shows Processing with no count, as in Round 7b. A quote without
  `processingAfter` (an older backend) shows no count.

## Changes

Paths under `eventgenie-front/src/`.

New:

- `app/core/models/once-off.model.ts`: the types, codes, wording, the
  retired messages.
- `app/core/services/once-off.service.ts`: overview, quote, purchase,
  reconcile.
- `app/features/tenant-shell/subscription/once-off-section` (ts, html,
  css).
- `app/features/tenant-shell/once-off-callback/once-off-callback.ts`.
- `app/core/models/once-off.testing.ts` (spec helpers).

Removed: `app/features/events/event-pass/pass-purchase/`,
`sms-bundle-purchase/`, `app/shared/components/event-pass-gate/` (with
their specs).

Changed:

- `app/core/models/payment.model.ts` (`ONCE_OFF` pending purchases, the
  `retired` refusal), `payment-callback-store.ts`, `tenant.model.ts`,
  `subscription.model.ts`, `event-pass.model.ts`,
  `event-pass-plans.config.ts`, `fulfilment-request.model.ts`,
  `admin-payments.model.ts`.
- `app/core/services/event-pass.service.ts` (purchase calls removed),
  `tier-gate.service.ts` (comments).
- `app/shared/components/payment-refusal/payment-refusal.ts`: "See
  once-offs".
- `app/features/tenant-shell/subscription/` (ts, html, css),
  `tenant-shell.routes.ts`, `tenant-shell/tenant-shell.ts`.
- `app/features/events/events.routes.ts`, `event-pass/event-pass-panel/`,
  `pass-callback/`, `sms-bundle-callback/`, `event-wizard/` (ts, html),
  `manage-event/` (ts, html, guests tab, tickets tab, updates tab).
- `app/features/public/pricing-page/` (ts, html), `features-page/`.
- `app/features/admin/event-passes/event-passes.ts`, `admin.routes.ts`,
  `services/ticketing-admin.service.ts`.
- `app/shared/components/launch-contact/launch-contact.ts` (comment).
- The addition: `app/core/models/credit-purchase.model.ts`
  (`processingNow`, `processingAfter`),
  `app/features/tenant-shell/buy-credits/buy-credits-page.ts`.

## Tests

46 new tests in ten new spec files and two added to an existing one:

- `subscription/once-off-section.spec.ts` (11): prices and days, a
  refusal turns Buy off, ask admin, the quote first, the dialog (replace,
  extend, new, the notice), the checkout and Paystack, a refused checkout,
  409 not an upgrade read again, 409 pending, the overview failing.
- `once-off-callback/once-off-callback.spec.ts` (10): pending, paid, SMS
  being set up, starting later, SMS hidden, the three other results,
  cancelled, not back from Paystack.
- `subscription/subscription.round-8.spec.ts` (5): in force, not in force,
  none, from `/api/tenants/me`, the section only with payments on.
- `core/models/once-off.round-8.spec.ts` (8): the wording, the 410s and
  their link, the pending label, the labels, gating by a once-off's
  `planSettings` whatever the stored tier.
- `event-pass-panel/event-pass-panel.round-8.spec.ts` (2),
  `event-wizard/event-wizard.round-8.spec.ts` (1),
  `tenant-shell/tenant-shell.round-8.spec.ts` (1),
  `pricing-page/pricing-page.round-8.spec.ts` (3).
- `tenant-shell.routes.spec.ts` (+2): the callback route, the old pass
  callback kept; the redirect test now checks where it goes.
- `buy-credits/buy-credits-page.round-9.spec.ts` (3, the addition): the
  yellow count is `processingAfter` as sent (not the balance plus the
  order), the usable SMS is `availableAfter`, no Processing at 0 with the
  plan not held. The Round 7b calculator spec's quotes now have the Round 9
  shape.

Existing specs changed with the code: the pass gate's tests now use the
shell prompt (`tier-gates`, `manage-event.routing`, `tickets-tab`); the
Subscriptions specs get a once-off stub; the pricing, marketing, admin
Event Passes, organiser forms, pass panel and the two callbacks' specs
follow the new wording and the removed parts.

### Revert and fail

43 mutations, one at a time: each applied, its specs run, the file
restored and its SHA-256 checked. All caught.

| Item | Reverted | Failed |
| --- | --- | --- |
| 1 | the refusal reason not shown | 1 |
| 1 | the days line gone | 1 |
| 1 | the price gone | 2 |
| 1 | Buy shown to anyone | 1 |
| 1 | no "Ask your account admin" | 1 |
| 1 | Buy goes straight on to the checkout | 3 |
| 1 | the quote's notice not shown | 1 |
| 1 | the dates, extend or replace not said | 2 |
| 1 | the purchase not saved for the callback | 1 |
| 1 | no Paystack | 1 |
| 1 | a 409 not read again | 1 |
| 1 | the callback: the plan not read again | 9 |
| 1 | the callback: the paid message wrong | 3 |
| 1 | the callback: the SMS sentence dropped | 1 |
| 1 | the callback: to Subscription without `#once-off` | 2 |
| 1 | the callback route renamed | 2 |
| 1 | the section shown with payments off | 1 |
| 2 | `inForce` ignored | 2 |
| 2 | `/api/tenants/me` not used | 1 |
| 2 | the line's text gone | 2 |
| 3 | gating by the stored tier, not `planSettings` | 1 |
| 4 | a buy button back on the panel | 4 |
| 4 | the panel's SMS line offering a bundle | 3 |
| 4 | the old purchase address not to the once-offs | 1 |
| 4 | the wizard's "unlock this event" back | 1 |
| 4 | the wizard's Upgrade doing nothing | 1 |
| 4 | Manage Event's prompt not raised | 3 |
| 4 | the pass callback's action to the old purchase page | 1 |
| 4 | the bundle callback's action to the event | 1 |
| 4 | a 410 without "See once-offs" | 1 |
| 4 | a 410 offering Try again | 2 |
| 4 | the shell's prompt without the once-off | 1 |
| 5 | the once-off price not from the config | 1 |
| 5 | the days not from the config | 1 |
| 5 | the once-off cards gone | 1 |
| 6 | the retired note gone | 1 |
| 6 | an edit button back | 1 |
| labels | the fulfilment label gone | 1 |
| labels | the pending once-off label gone | 1 |
| addition | the count worked out from the balance plus the order | 1 |
| addition | `processingAfter` ignored | 4 |
| addition | the usable SMS from `availableNow` | 1 |
| addition | Processing shown with nothing processing | 2 |

Two first stopped the build and so proved nothing ("Buy skips the quote":
a type mismatch; the in-force line: `@if (false)` narrowing). Each was
rerun with one that compiles, and caught.

### Build and typecheck

`ng build` (production): no errors or warnings. `tsc -p tsconfig.app.json
--noEmit` and `tsc -p tsconfig.spec.json --noEmit`: clean.

### Browser check

A temporary harness in a scratch worktree (removed): mocked responses,
headless Chrome at 360px, 390px and 1280px, tabbing through each page
with the keyboard. Pages: Subscriptions (a Celebrate once-off in force,
Spark refused), the same for someone who can't buy, the quote dialog
(replace, with the notice), the callback (paid), the 410 messages and the
pass panel (active pass, no pass), the public pricing page, and the super
admin Event Passes page.

- No sideways scroll and no console errors on any page at any width.
- Every keyboard stop has a visible focus ring.
- The 1280px top bar: the role badge 16px clear of the credits pill.
- Tap targets: everything this round adds is 44px or more. Below 44px and
  not from this round: the skip link (41px).

### Full suite

`ng test --watch=false`, 21 Dec 09:18 to 09:19 SAST, on mains power (Online at start and end), with the PC and screen kept awake (`SetThreadExecutionState`, display and system required): 339 test files, 3409 tests, all passed, 0 failures, first run. Again
after the addition, 21 Dec 09:31 to 09:33 SAST, the same way: 340 test
files, 3412 tests, all passed, 0 failures, first run. The production build
and both typechecks clean again.

## Open items / next

- The backend's `SMS_BUNDLE_RETIRED` message points to SMS credits; the
  frontend shows its own, pointing to once-offs. The backend could match.
- The terms page still describes Event Passes (the lawyer is updating it).
- Event Pass models and the pass callbacks can go once no checkout started
  before Round 8 can still come back.
