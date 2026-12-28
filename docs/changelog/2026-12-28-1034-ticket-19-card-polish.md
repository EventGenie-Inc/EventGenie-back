# Ticket 19, public website v1: Round 4b (frontend), the lifecycle card without steps, e-velope's envelopes, a clearer QR code

## Ticket and round

Ticket 19: e-velope's public website, v1. Round 4b, frontend: two small
refinements to the home page hero's lifecycle card (Round 4,
`2026-12-27-2044-ticket-19-seo.md`), and a fix found on the way: the card
never moved in production builds. Frontend only.

## Branch

`feat/ticket-19-card-polish`, from `dev` (394d53a, Round 4 merged, up to
date with `origin/dev`), in the worktree `eventgenie-front/tmp/t19e`.

## Status

Done (merged into `dev`).

## Brief

As given (2026-12-28), in short.

**Decided by Levy (28 Dec):** e-velope isn't a step-by-step process; people
start wherever they need, so the card must not suggest a fixed sequence or
a checklist. The invitation envelopes must look like e-velope's: white,
closed, with a blue seal.

**Changes:** (1) No sequence: the "11 / 12" counter removed; the title
"Everything your event needs, in one place"; no numbering in the buttons,
the text alternative or the live region (it names the feature);
`aria-current="true"` instead of "step"; the text alternative introduces
the features as "What you can do with e-velope"; autoplay and the buttons
stay. (2) Closed white envelopes with a subtle outline or shadow, the flap
closed and a round blue wax-style seal at its point with e-velope's "e" in
white (CSS or inline SVG, no images), right in the dark theme too; the
sending motion kept; the email and SMS counts start from a small number,
not 0. (3) The check-in scene's QR code reads as one: finder squares in
three corners, black on white. Fixed card height, no images, reduced motion
and keyboard as before. No new tests, no mutation runs, no full suite, no
Lighthouse.

## Decisions

- The envelopes are e-velope's own: the app's `EnvelopePreview`, the
  envelope guests receive, whose seal uses the brand seal's shapes
  (`seal-paths.ts`). It is reused, not redrawn, as STEERING asks of brand
  marks. Pure white (`#FFFFFF`, Levy's "white"); the app's default envelope
  colour is the slightly warmer paper white `#FAF7F2`, one attribute in the
  template if Levy prefers it. The seal is the brand blue `#3452E1` with
  the white "e". Decorative (`label=""`: hidden from screen readers, like
  the rest of the stage). 84px wide, with a soft shadow on the light card
  and a darker one in the dark theme.
- The QR code is invented: 21 × 21 modules laid out like a real version-1
  code (finder squares with their white edges, timing lines, the dark
  module), the rest made up, so it reads as a QR code and scans as nothing.
  4px a module with a white margin (96px), one SVG path, `#14161F` on white
  in both themes. The scan line is centred on it.
- The counts start from 6 (email) and 2 (SMS). The still picture (reduced
  motion, the prerendered page) still shows 42 and 8.
- The strip of buttons is named "e-velope features" (was "Steps of an event
  on e-velope"). The text alternative is "What you can do with e-velope."
  followed by each feature's description, unnumbered. The live region says
  the feature's name ("Discover vendors"). The buttons never showed
  numbers; their only "step" was `aria-current`. Internal names
  (`LIFECYCLE_STEPS`, `data-lifecycle-step`, the `eg-lcy__step` classes)
  stay.
- The title is never cut short (the old ellipsis is gone). It fits on one
  line from 390px; at 360px it takes two (balanced), so the card is 18px
  taller there, the same in every scene.
- The play order is the list's order, as before; nothing on the card
  presents it as a sequence.

## Found and fixed: the card never moved in production

In production builds since Round 4, none of the card's scene animations
played, and the time line under the current button stood full. Each scene
showed its finished picture at once; that is also the card's resting
style, so it looked deliberate.

Cause: Angular's emulated encapsulation renames a component's top-level
`@keyframes` (`lcy-fly` became `_ngcontent-%COMP%_lcy-fly`) and the
`animation:` declarations that name them. But it only finds a declaration
after the start of a rule, a space or a `;`. In the minified production
CSS, the card's `animation:` declarations, all inside
`@media (prefers-reduced-motion: no-preference)`, follow a `{`, so they
kept the old names, which no keyframes had. Development builds aren't
minified and worked, and Round 4's browser checks ran on one.

Fix: the keyframes moved inside that same `@media` block. Angular leaves
keyframes there, and their names, alone, so the declarations and the
keyframes match in both builds; a comment in the CSS says why.

Checked in the production bundle (`animation:lcy-enter` beside
`@keyframes lcy-enter`) and in the browser (below). A scan of the whole
production build found one other component with the same problem (see
Open items).

## Changes

`lifecycle-card.ts`: `LIFECYCLE_TITLE` "Everything your event needs, in
one place"; `lifecycleAlt()` "What you can do with e-velope." and the
descriptions, unnumbered; `lifecycleAnnouncement()` the feature's name;
new `LIFECYCLE_QR_ROWS` (the 21 rows) and `lifecycleQrPath()` (one path, a
rectangle per run of dark modules); imports `EnvelopePreview`; comments
reworded around features in no fixed order.

`lifecycle-card.html`: the counter (`data-lifecycle-count`) removed; three
`app-envelope-preview` (white, `label=""`) in place of the blue CSS
envelopes; the counts' `--from: 6` and `--from: 2`; the QR code an inline
SVG (`data-lifecycle-qr`); the strip "e-velope features"; the current
button `aria-current="true"`.

`lifecycle-card.css`: `.eg-lcy__count` removed; the title wraps instead of
an ellipsis; `.eg-lcy__env` laid out for the 84px envelope, with its
shadow (the blue gradients and `.eg-lcy__env-seal` removed); `lcy-fly`
flies 460px (was 260px), so every envelope leaves the box, on the widest
card too; `.eg-lcy__qr` the white 96px SVG; `.eg-lcy__scan` centred on it,
112px wide, sweeping 40px each way; `[aria-current='true']`; the keyframes
inside the motion block.

`lifecycle-card.spec.ts` (existing tests updated, none added): the title;
`aria-current="true"` and no "step"; no count and no digit in the top bar;
the live region "Discover vendors" and "Design the invitation"; the
strip's name; the text alternative's start, every description, and no
"step" or numbering; a few test names reworded.

## Tests and checks

- `lifecycle-card.spec.ts`, with `landing-page.spec.ts` and
  `card-chips.contrast.spec.ts` (both read the card): 3 files, 42 tests
  passed, before and after the keyframes moved.
- `tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.spec.json
  --noEmit`: clean.
- `ng build --configuration production`: clean, 21 routes prerendered.
  First download 1.25 MB, 333.70 kB compressed (333.55 kB before; the
  difference is mostly the envelope and its seal shapes). The prerendered home
  page has the new title, no count, `aria-current="true"`, "e-velope
  features" and the new text alternative.
- In the browser (headless Chrome, the production build served locally,
  every outside host refused), at 390 and 1280px, light and dark:
  - no count, and `aria-current="true"`;
  - one card height across the 12 scenes, and no scene taller than the
    stage;
  - the live region names the feature;
  - three white envelopes with the blue seal and white "e", hidden from
    screen readers, inside their box;
  - the counts at 6 and 2 before sending, 34 and 7 mid-send, and 42 and 8
    after, with every envelope out of its box;
  - the QR code 96px, white, with dark modules.

  At 360px the title is on two whole lines. With reduced motion (390,
  light) nothing moves, the envelopes rest and the counts read 42 and 8.
  No console errors besides the refused hosts.
- Screenshots in `eventgenie-front/tmp/t19e-shots/` (not committed):
  `invite-`, `invite-sending-` and `checkin-` at 390 and 1280, light and
  dark, plus `invite-still-390-light` and `checkin-still-390-light`.
- Not run, per the brief: the full suite, mutation runs, Lighthouse.

## Open items

- The feature pages' illustration card (Round 3, `illustration-card.css`,
  on the eleven `/features/<slug>` pages) has the same production problem.
  Its 13 keyframes (`eg-lc-pulse`, `eg-lc3-*`, `eg-lc4-*`) are named by
  declarations Angular doesn't rename, so it doesn't move either. Same fix;
  not done here, since it is outside this round's card.
- No test covers this. A check of the production build (every `animation:`
  names keyframes that exist) would have caught it; not added, since this
  round adds no tests. The pitfall could also go into STEERING (keyframes
  for animations declared in `@media` belong in the same block).
- Round 4's home-page Lighthouse figures were measured with the card
  still. With the motion playing they may move a little; not re-run, since
  this round has no Lighthouse.
- The envelope colour: `#FFFFFF`, or the app's default `#FAF7F2` (Levy's
  call).
