# Hotfix: recover from the browser's Back after leaving for Paystack

## Ticket and round

Production hotfix (payments). Reported on the live site: going to Paystack
and pressing the browser's Back button left Subscriptions stuck, with the
plans hidden. Frontend only; no backend change.

## Branch

`hotfix/checkout-back-button` (evelope-front), from `main` at 3e5a2b5 (up to
date with `origin/main`), worked in the worktree
`eventgenie-front/tmp/checkout-back`. Started 21 Dec, 23:35 SAST.

## Status

Done; committed, merged into main, then main into dev. Ready for Levy to
deploy the frontend. 31 new tests, 5 updated; revert-and-fail caught by all
13 mutations; full suite 3,447 passed, 0 failed; build and spec typecheck clean; checked
at 390px in real Chrome, with and without the back/forward cache.

## Brief

As given (2026-12-21). Work in `evelope-front` only, apart from the backend
sync at the end.

Going to Paystack and pressing the browser's Back button leaves the
Subscriptions page stuck on "Opening checkout…" with the plans hidden: the
browser restores the page from its back-forward cache, so no Angular code
runs and the loading state stays. Branch from an up-to-date main.

Audit first, reading the backend on main without changing it: every flow
that sends the person to Paystack; for each, what the backend records as
pending when checkout starts (the subscription's pending fields,
CreditPurchase and OnceOffPurchase pending, the 409 PAYMENT_ALREADY_PENDING
rule); whether a GET tells the frontend a checkout is pending, and whether
a cancel or abandon endpoint exists. If a person can be blocked from
starting again until the hourly stale sweep and no cancel endpoint exists,
stop and report (a backend hotfix would be needed first).

Then: on every page that starts a Paystack checkout, listen for `pageshow`
with `persisted` and handle a normal return too: reset every loading state,
show the plans and buttons again, read the state from the server again. If
a checkout is still pending, one plain note with "Continue to payment" (the
pending authorization URL) and "Cancel and choose again" (the cancel
endpoint, if it exists). Never leave the page stuck or hidden. A
double-click can't start two checkouts.

Tests: revert-and-fail (a simulated restore resets the loading state; the
note appears with both actions; a cancel brings the plans back); the full
suite with 0 failures on mains power with the PC and screen kept awake; the
build and spec typecheck clean; a phone-sized check in a real browser.
Commit, merge into main, then main into dev; backend docs sync.

## Audit (backend `main` at 715ca4d, read only)

Flows that send someone to a Paystack page:

| Flow | Endpoint | Recorded as pending | Same choice again | Another choice | GET that says so |
| --- | --- | --- | --- | --- | --- |
| Subscribe (first plan, or after a cancelled one) | `POST /api/subscriptions/subscribe` | the tenant's `subscriptionPendingReference`, `…Tier`, `…Period`, `…StartedAt`, `…AuthorizationUrl` | the same link (`reused: true`) | 409 `PAYMENT_ALREADY_PENDING` for 30 minutes from the start (`details.pending` with the link and `canStartAnotherAt`) | `GET /api/subscriptions`: `pendingChange` (with `authorizationUrl`), and `canSubscribe: false`, `CHECKOUT_PENDING` for those 30 minutes |
| Buy credits | `POST /api/credits/purchase` | `CreditPurchase` `PENDING` with `authorizationUrl` | the same link | 409, as above | none |
| Once-off | `POST /api/once-offs/purchase` | `OnceOffPurchase` `PENDING` with `authorizationUrl` | the same link | 409, as above | `GET /api/once-offs`: `purchases` lists it `PENDING` (no link) |
| Update card | `GET /api/subscriptions/update-card-link` | nothing | n/a | n/a | n/a |
| Guest tickets (public) | the ticket order checkout | the held order with its link and hold expiry | its own page | n/a | the order's status |

Not Paystack pages: a plan change (`PUT /change-tier`) is charged to the
saved card (an `upg_` marker is pending, no redirect). Event Pass and SMS
bundle checkouts still exist in the backend but are retired (410); the
frontend no longer starts them.

Cancel or abandon: there is no dedicated endpoint. But
`POST /api/subscriptions/verify` and each purchase's
`POST …/purchases/:id/reconcile` ask Paystack; a checkout Paystack calls
`abandoned` or `failed` ends there (the subscription's pending fields are
cleared; a purchase becomes `FAILED`), so the next choice starts at once.
This is what the `cancelled=true` callback already uses. One Paystack still
calls `ongoing` (the payer had started paying) stays. The hourly sweep only
settles attempts older than 24 hours.

So nobody is blocked until the sweep: the same choice always gets its link
back, and another choice is refused for at most 30 minutes, which verify or
the reconcile can end early for an abandoned checkout. The stop condition
did not apply; no backend change.

## Decisions

- 2026-12-21 (Claude): "Cancel and choose again" calls verify (subscription)
  or the purchase's reconcile (credits, once-off), not a new endpoint. When
  Paystack still has the payment open, the note stays and says when another
  choice is allowed ("Paystack hasn't closed this payment yet, so it can't
  be cancelled now. Finish it, or choose again after 00:26."); both actions
  stay usable.
- 2026-12-21 (Claude): on Subscriptions, a waiting subscribe checkout shows
  the note in place of the "Waiting for your payment…" spinner banner, and
  the grey "You've started a checkout…" line goes (the note says it). A plan
  change being confirmed keeps its banner: no Paystack page is involved.
  The plans stay hidden while the backend says `CHECKOUT_PENDING`, as
  before; Cancel brings them back.
- 2026-12-21 (Claude): a restore also closes the confirm dialog left open
  behind the trip (on the Subscriptions page it was still open; the
  once-off's stayed busy and couldn't be closed, which is what stuck).
- 2026-12-21 (Claude): credits have no GET for a pending purchase, so the
  page offers the one it left for (kept through a restore), else the one
  saved for the callback page in this tab (`authorizationUrl` added to that
  saved record), and only within the 30-minute window. A 409 for another
  credits order shows the note (with what was started: "Your payment for 30
  SMS…") instead of the refusal box.
- 2026-12-21 (Claude): the once-off note comes from the overview's own
  `PENDING` purchase within 30 minutes; "Continue" uses the link it left with,
  else asks for the same tier again, which the backend answers with that
  link.
- 2026-12-21 (Claude, from the browser check): the browser puts the scroll
  back where the person clicked, which left the note off screen on a phone.
  The note scrolls itself into view (clear of the sticky header) after a
  restore, and after a full load by Back (Navigation Timing `back_forward`,
  only while the address is still the one loaded), never on an ordinary
  visit.
- 2026-12-21 (Claude): guest tickets keep their own flow: after a restore,
  Pay works again (it reopens the same Paystack page) and "Change order"
  is there as before; the order page reads the order again. No new note.

## Changes

- `core/models/checkout-return.ts` (new): the 30-minute window, the "still
  open" line, the toasts, and what a reconcile answer means.
- `shared/components/checkout-pending-note` (new): the note with "Continue
  to payment" and "Cancel and choose again"; both off while either is on its
  way (no double start); scrolls into view when the page raises `reveal`.
- `core/services/page-restored.ts`: `openedByHistory()` (a full load by
  Back or Forward).
- Subscriptions (`subscription.ts/.html`): restore resets every busy state
  and the dialog, then reads the status; the note for a waiting checkout;
  Cancel via verify; double-click guard on the confirm and on the earlier
  checkout.
- Once-off section: restore resets and closes the dialog, reads the options
  quietly; the note; Cancel via the reconcile; a 409 for another once-off
  reads the options so its note shows.
- Buy credits: restore resets and reads the balance; the note; Cancel via
  the reconcile; the 409 shows the note.
- `payment-callback-store.ts`: credits and once-off records may carry the
  checkout link.
- Subscription status banner: "Update Card" works again after a restore.
- Guest tickets: the ticket panel's Pay works again after a restore (and
  "Continue to payment" there can't fire twice); the order page reads the
  order again on a restore.

## Tests

- New: `subscription.checkout-return.spec.ts` (11),
  `once-off-section.checkout-return.spec.ts` (11),
  `buy-credits-page.checkout-return.spec.ts` (8), one in
  `ticket-panel.spec.ts`. They cover a simulated `pageshow` with `persisted`
  (and without, which changes nothing), the note with both actions,
  Continue reusing the link, Cancel ending it (plans back), Cancel while
  still open, Cancel's check failing, a normal return, the 30-minute window,
  the scroll into view, and double clicks.
- Updated to the new wording or behaviour: 4 in
  `subscription.payments.spec.ts`, 1 in `buy-credits-page.spec.ts`.
- Revert-and-fail, 13 mutations, all caught: Subscriptions (restore reset,
  the note, Cancel bringing the plans back, the double-click guard, the
  scroll after a restore and after a full load), once-off (restore reset,
  the note from the overview, Cancel), credits (restore reset, the note,
  Cancel), the ticket panel's restore.
- Full suite on mains power with the PC and screen kept awake: run 1 (before
  the scroll change) 343 files, 3,444 passed, 0 failed; run 2 (final code)
  343 files, 3,447 passed, 0 failed, both first time. App and spec typecheck
  clean; production build exit 0 (both runs).

## Browser check

Real Chrome (headless), 390×844 phone emulation, touch on: the real tenant
shell and pages with the API mocked (state kept so it survives a reload),
`leaveForPayment` navigating for real to a stand-in Paystack page on another
origin, then the browser's Back. Run with the back/forward cache on (pages
restored with `persisted: true`; Chrome once chose a full load instead,
`CacheFlushed`) and with it off (a full load). Subscribe, once-off, credits,
and a subscribe Paystack still holds open.

- After Back: nothing `aria-busy`, no dialog open, the note on screen (its
  first line uncovered), both buttons enabled and 44px tall, no sideways
  scroll, no console errors. Usable 115 to 330 ms after Back when restored
  (including the mock's 150 ms latency), 650 to 910 ms on a full load.
- "Cancel and choose again": the note goes in under 210 ms and the plans are
  back (5 plan buttons); for the held-open one the note stays with its
  "after 00:26" line.
- The same check on unchanged `main`: Subscriptions restored with the
  confirm dialog still open, the "Waiting for your payment" spinner, and no
  plans; the once-off dialog still open with "Continue to Paystack" busy.

## Open items / next

- Levy to deploy the frontend (main).
- Not checked against Paystack itself (a stand-in page and a mocked API):
  worth one real Back on dev or production after the deploy.
- Without a cancel endpoint, a checkout Paystack calls `ongoing` can't be
  ended early; the note then says when another choice is allowed (at most
  30 minutes). A backend endpoint would only be needed if that's not enough.
