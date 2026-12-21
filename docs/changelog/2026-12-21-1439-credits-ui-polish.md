# Credits UI polish: no credits pill in the menu, status dots instead of tags

## Ticket and round

Follow-up to Ticket 14, Plans and subscriptions (Rounds 5 and 7b), from
Levy's testing on dev (screenshots of the phone menu and of Subscriptions).
Two UI fixes. Frontend only; no backend change.

## Branch

`fix/credits-ui-polish` (evelope-front), from `dev` at aa3ce8d (up to date
with `origin/dev`), worked in the worktree `eventgenie-front/tmp/cuip`.
Started 21 Dec, 14:39 SAST.

## Status

Done; decisions confirmed by Levy (21 Dec); committed and merged into
dev. 12 new tests (the two indicator spec files, 9 tests,
deleted with it), 8 spec files updated; revert-and-fail caught by all 15
mutations; full suite 3,416 passed, 0 failed; build and spec typecheck
clean.

## Brief

As given (2026-12-21). Work in `evelope-front` only, apart from the backend
sync at the end.

1. Remove the credits indicator from the menu. The "Credits: Unlimited email
   · 1,000 SMS · …" pill at the top of the navigation menu goes, on every
   screen size; if it also shows in the desktop top bar, remove it there
   too. The balance stays on Subscriptions & Billing. Remove the component
   if nothing else uses it, and its specs with it.
2. Status dots instead of text tags. Replace the "300 PROCESSING" tag with
   the number followed by a small dot: yellow for Processing, green for
   Replenished. Each dot has a tooltip with its word, shown on hover,
   keyboard focus and tap (phones have no hover); the word is also given
   to screen readers; colour is never the only signal. Everywhere a
   fulfilment status shows: the customer's SMS balance on Subscriptions,
   the calculator's "Your credits" and "After this purchase", the payment
   callback pages, the super admin's organisation requests list and the
   all-processing list. On the super admin side, "Fulfilled" becomes
   "Replenished" with the green dot; Auto-approved and Cancelled keep
   neutral and muted dots with their own tooltips. Keep "Your SMS credits
   are being set up. This usually takes a few hours." under the balance
   while anything is processing. The dot sits beside the number without
   squeezing the layout at 360px; Processing and Next refill must not
   collide.

Rules: use the existing tooltip component if there is one; a 44px tap area
for the dot, visible focus; 360, 390 and 1280px with no sideways scrolling
and no console errors. Tests: revert-and-fail for each item, the full suite
with 0 failures (on mains power, PC and screen kept awake), the build and
the spec typecheck clean. Backend sync as usual. Before and after
screenshots at 390px. Don't commit.

## Decisions

- 2026-12-21 (Claude): there is no shared tooltip component. The guest
  table has its own (hover, focus and tap, fixed to the viewport and kept
  on screen); the new `StatusDot` follows the same pattern rather than
  adding a tooltip library.
- 2026-12-21 (Claude): with no count to give (an unlimited plan's SMS
  held), the dot follows the word "Processing", as the tag said before.
- 2026-12-21 (Claude): the super admin request card's top-right status tag
  is gone; the dot follows the SMS figure in the card's SMS row ("1,000
  SMS ●", "No SMS ●" for Auto-approved). The detail labels "Fulfilled" and
  "Fulfilled by" read "Replenished" and "Replenished by" to match.
- 2026-12-21 (Claude): the super admin dashboard's "3 PROCESSING" tag
  (inside the link to the list) is also a fulfilment status, so it became
  "3 ●" too; the dot sits beside the link, not in it (a button inside a
  link is not allowed), and the link text is underlined.
- 2026-12-21 (Claude): the shared "Processing" line under credit refusals,
  the send-blocked modal and the quote note (`app-sms-processing`) uses
  the dot as well, so no tag is left anywhere.
- 2026-12-21 (Claude): customers never see "Replenished" (they are never
  told how SMS is set up, Levy 17 Dec, pinned by a spec); green shows only
  on the super admin side.
- 2026-12-21 (Levy): approved; confirmed the dot after the SMS figure on
  the admin cards (the top-right tag gone), the dot after the word
  "Processing" when there is no count, and the once-off callback left as
  it was.
- 2026-12-21 (Claude): the once-off callback says only the sentence (no
  count, no status was shown), so it is unchanged; the credits callback is
  the callback page with a status.

## Changes

New `src/app/shared/components/status-dot/status-dot.ts` (`app-status-dot`):
`text` (the number) then an 18px button holding a 10px dot, its
`aria-label` the word (`label`); tones `processing` (yellow #eab308 ringed
in `--eg-warning`), `replenished` (`--eg-success`), `neutral`
(`--eg-gold`), `muted` (hollow, `--eg-line-strong`). Tooltip (the word,
`role="tooltip"`, fixed, kept 8px inside the screen, below the dot near the
top) on hover and focus, pinned by a tap; a second tap, a tap elsewhere,
Escape, scroll or resize closes it. A tap is the tooltip's only (default
prevented, not propagated). 44px tap area (`::before`), 2px focus outline.
Number and dot never break apart; in a cell too narrow for both (the word
"Processing" in a 100px Subscription cell at 1280px) the dot goes under
the word instead of past the cell.

Item 1:
- `tenant-shell.html` / `.ts`: `<app-credits-indicator>` removed from the
  top bar and the menu; `tenant-shell.css` drops `.eg-tshell__credits`.
- Deleted `features/tenant-shell/credits-indicator/` (the component, its
  spec and its Round 7b spec). Every other reader of the balance loads it
  itself (`ensureBalance`, `refresh`), so nothing depended on the pill's
  load.

Item 2:
- `credits.model.ts`: `processingText` ("30 processing") replaced by
  `processingValue` ("30", or "Processing" with no count).
- Subscriptions (`subscription.html` / `.ts`): the Processing and held
  Remaining lines show the value then the yellow dot; the sentence under
  the card as before.
- Calculator (`buy-credits-page.html` / `.ts`): "Your credits" and "After
  this purchase" SMS rows, the count then the dot.
- Credits callback: `creditsNowLine` replaced by `creditsNow` (head, the
  processing value, tail, note), rendered as "… 75 SMS credits (1 000 ●),
  3 reminder rounds …" then the sentence; `payment-callback-view.ts` gains
  a content slot for it.
- `sms-processing.ts` (refusals, quote note, send-blocked modal): the dot.
- `fulfilment-request.model.ts`: `FULFILLED` labelled "Replenished";
  `FULFILMENT_STATUS_BADGE` became `FULFILMENT_STATUS_DOT` (processing,
  replenished, neutral, muted). `fulfilment-request-list.html` (the
  organisation's requests and the all-processing list): the tag removed,
  the dot after the SMS figure; "Replenished" / "Replenished by" details;
  the filter chip reads "Replenished".
- `console-dashboard.ts` / `console.css`: the alert is "3 ●" then the link
  "Credit and plan requests waiting for SMS to be replenished".
- The Badge's yellow `processing` variant is now unused; left in place.

Specs: new `status-dot.spec.ts` (10 tests) and
`tenant-shell.no-credits.spec.ts` (1); a new credits callback test; updated
the Subscriptions, calculator (Round 7b and 9), refusal, admin requests and
dashboard, credits model and credit purchase model specs, and the shell's
Round 7b top-bar rule (`.eg-tshell__logout` in place of the pill).

## Tests

- The affected specs (46 files): 450 passed, before the browser check.
- Revert-and-fail, one at a time, each restored and checked byte for byte
  afterwards; every one failed its spec:
  1. the pill back in the shell (the dev component and shell; made to
     compile with today's model): the no-credits spec fails. A first try
     that didn't compile was discarded and run again.
  2. a. Subscriptions tag instead of the dot: 3 failed; b. calculator: 4;
     c. the callback without the dot: 1; d. refusals: 4; e. the admin label
     back to Fulfilled: 2; f. Replenished neutral instead of green: 1;
     g. no dot after the admin SMS figure: 1; h. the dashboard tag inside
     the link: 1; i. no tap: 2; j. no keyboard focus: 2; k. no
     accessible name: 2; l. no 44px tap area: 1; m. no wrapping in a
     narrow cell: 1; n. no sentence while processing: 2.
- Full suite (`ng test --watch=false`, from PowerShell, on mains power,
  PC and screen kept awake by SetThreadExecutionState): 340 files, 3,416
  tests passed, 0 failed, 46 s, first run.
- `tsc -p tsconfig.spec.json --noEmit`: clean. `ng build` (production):
  clean, no warnings, 7 routes prerendered.

## Browser check

A temporary harness (mocked responses, headless Chrome) in two scratch
worktrees, dev and this change, at 360, 390 and 1280px: menu open,
Subscriptions (SMS processing, and the plan's SMS held), the calculator
(with SMS bought, and held), the credits callback paid, a refusal and the
send-blocked modal, the super admin dashboard, an organisation's requests
and the all-processing list.

- No sideways scrolling and no console errors on any page at any width.
- No credits pill at any width (dev: in the top bar at 1280 and in the
  menu on phones).
- Every dot: a 44px tap area (probed 21px each side of its centre), inside
  the screen and its cell; a tap shows its word inside the screen and a
  tap elsewhere closes it, including inside the send-blocked modal.
- Subscriptions: Processing and Next refill no longer collide (dev: the
  "1 000 PROCESSING" tag ran into "1 January 2027" at 390px). First
  check at 1280 found the held "Processing ●" 4px past its 100px cell,
  close to Bought; fixed by letting the dot wrap under the word in a cell
  that narrow, then rechecked clean.
- Before and after crops at 390px (menu, Subscriptions SMS card and its
  tooltip on tap, the held plan, the calculator's two lists, the credits
  callback, the organisation's requests, the dashboard alert) in
  `eventgenie-front/tmp/credits-ui-polish-shots/` (ignored, not committed).
- The harness, its servers and the scratch worktrees were removed
  afterwards.

## Open items / next

- The Badge's `processing` variant has no user left; it can go in a later
  cleanup.
