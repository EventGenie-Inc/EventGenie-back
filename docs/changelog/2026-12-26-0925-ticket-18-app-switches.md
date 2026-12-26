# Ticket 18, upcoming events and vendors on the public website: Round 3 (frontend), the app's switches

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 3, frontend: the event's Public/Private and "Show on e-velope's
website" switches in Manage event and Edit event, the share link's status,
and the two plan switches in both tier editors, on the backend's Rounds 1
to 3a (Round 3a, `2026-12-26-0949-ticket-18-full-update-website.md`,
merged into backend `dev` as 190e9a9).

## Branch

`feat/ticket-18-app-switches`, from `dev` (0dc34e2, ticket 22 merged, up to
date with `origin/dev`), in the worktree `eventgenie-front/tmp/t18c`.

## Status

Approved by Levy (2026-12-26), the three calls confirmed, with two changes
(below: unsaved registration settings when going Private; the tier
editor's number fields on touch). Then committed and merged into `dev`.

## Brief

As given (2026-12-26), in short.

**Decided by Levy:** a public event can be shown on e-velope's website by
its own switch, "Show on e-velope's website", allowed by the plan setting
`publicEventsOnWebsite` (Celebrate and up; per tier and custom tier). Both
switches live in the event's Control Center and change in place, with Edit
event's rules and checks; Edit event keeps both too. Website only for
public events the plan allows; Private turns it off; changes show on the
public page, the registration link and the website. Vendors appear on the
website when the organisation's plan has `publicVendorListing` (Elevate by
default).

**Build:** (1) a Visibility area with both switches, saving in place
(saving state, the backend's refusals in its words, no reload); website
disabled with a reason ("Make the event public first", or the plan, with
the shared role-aware upgrade prompt); going Private asks first when the
website is on; event admins on their assigned events, never vendor admins.
(2) Edit event: the same two settings, rules and wording. (3) The share
link area shows "On e-velope's website" when on. (4) Both tier editors: the
two plan switches, in the vendor page switch's group, the backend's
defaults; check the price list's and quote builder's labels. (5) One label
per setting everywhere, the plan comparison included.

**Rules:** existing components and wording; 44px tap targets on touch,
visible focus; 360, 390 and 1280px with no sideways scroll and no console
errors. **Tests:** revert-and-fail per item and role; full suite, 0
failures, on mains power and kept awake; build and spec typecheck; a real
run against a local backend on dev's code with a test `.env`.

**Second message (after the audit):** Round 3a is on backend dev (190e9a9).
`PUT /api/events/:id/full` takes `event.showOnWebsite` beside `visibility`,
left out when unchanged, false or left out when going Private, no empty
list for an unchanged part; the answer is `GET /api/events/:id`'s; refusals
(nothing saved) 422 `EVENT_WEBSITE_PUBLIC_ONLY`, 403
`EVENT_WEBSITE_NOT_ON_PLAN`, 422 `EVENT_WEBSITE_INVALID` and an uncoded 422
(public events or the website feature off), each shown plainly with the
form kept; in Edit event, Public off turns the website switch off at once,
with the Control Center's words.

## Audit summary

The audit stopped with three misfits, reported to Levy:

1. Edit event saves through the all-or-nothing `PUT /api/events/:id/full`,
   which had no `showOnWebsite`. Answered: Round 3a added it.
2. The labels: the backend's catalogue (`PLAN_SWITCH_LABELS`, the tier
   editors' refusals, quote lines that store a copy) says "Events on
   e-velope's website" and "Vendors on e-velope's website", not the
   brief's "Upcoming events…" and "Vendors listed…". Not answered.
3. "Changes show at once on the website": the public API caches answers
   (60 seconds on the server plus `max-age=60`). Not answered.

Other facts: "Control Center" is Manage event's Guests tab
(`/events/:id/manage/guests`); `PUT /visibility` and `PUT /website` answer
without the detail's extras (guest limit, plan, accepted count), so the page
keeps them (`withPreservedDetail`); event routes allow tenant and event
admins only; the plan comparison's feature lists were hand-written
(`PLAN_COPY`).

## Decisions

- 2026-12-26 · Levy · The brief's decisions above, and Round 3a's contract.
- 2026-12-26 · Claude (for Levy to confirm):
  - **Labels:** the backend's, everywhere ("Events on e-velope's website",
    "Vendors on e-velope's website"), so one label per setting holds across
    the tier editors, their refusals, the price list, quote lines and the
    plan comparison without a backend change. The brief's wording would
    need the catalogue changed first.
  - **Freshness:** under a switch that is on and allowed, "Changes can take
    up to 2 minutes to show on e-velope's website." The public page and the
    registration link change at once. (In the real run the server's own
    answer changed at once each time; the `max-age=60` header still lets a
    browser or cache keep the old one a minute, so the line stays as an
    upper bound.)
  - **Off the plan but still on:** the switch can only be turned off; the
    state says "Not shown on e-velope's website." and the share link has no
    status (the public API checks the plan, so the event isn't listed).
  - **Going Private with the website on (Manage event):** a caution dialog,
    "Make this event private?", with "Making the event private turns off
    "Show on e-velope's website"."; the switch shows off while it asks and
    comes back on with Keep public; a refusal shows in the dialog.
  - **Edit event's Public switch** now also shows for a saved public event
    whose plan lapsed (so it can be made private); the lock hint shows only
    while the form is private.
  - **The plan read** is the organisation's (`/me` planSettings), never an
    Event Pass's or a grant's, as the backend decides.
  - **The plan comparison** adds a line for each setting a plan has, from
    `GET /api/config/plans`, after the plan's own lines.
- 2026-12-26 · Levy · Approved; the labels, the freshness line and the
  off-plan wording confirmed. Two changes before committing:
  1. Going Private from the Control Center with unsaved registration
     settings in the public guest view: tested first; nothing typed may be
     lost without a choice.
  2. The tier editors' number fields: 44px tall on touch, the layout at
     1280px unchanged.
- 2026-12-26 · Claude, details of those changes:
  - **Tested first:** before the change, a cap typed and not saved, then
    Public off, sent `PUT /visibility` at once, with no question and no
    settings save, and the public guest view (and its form) was replaced:
    the typed value was lost.
  - **The dialog:** the app's existing unsaved-changes pattern ("Discard
    your changes?", Discard / Keep editing, used when leaving the tab) can't
    save, so the brief's three choices: "Make this event private?", "You
    have unsaved changes to registration. Save them first, or discard them
    and go Private.", Save and go Private / Discard and go Private /
    Cancel; with the website on, the website sentence in the same dialog
    (one dialog, not two). Save and go Private saves the settings first
    and goes private only if they were saved; refused, the dialog closes,
    the event stays public, what was typed stays, and the area says "The
    registration settings weren't saved, so the event is still public.
    Check them below, then try again." Discard and go Private sends only
    the visibility change, so a refused one keeps what was typed (the
    refusal shows in the dialog). Cancel keeps everything.
  - **The tier fields:** Plans ▸ Subscription Tiers' limit fields are
    `type="text"` (inputmode numeric or decimal), which its rule for number
    inputs never reached, so they were the browser's 21px. On a coarse
    pointer or under 600px wide they, and the four checkbox rows beside
    them (19px), are now 44px; a laptop with a mouse keeps them as they
    were. The custom tier editor's fields were already 44px (the shared
    field style), unchanged.

## Changes

- `core/models/event-website.util.ts` (new): the shared wording (labels,
  notes, the dialog's sentence, the status, freshness, the not-on-plan and
  not-shown lines, the error codes) and `eventWebsiteState` (hidden,
  private, not-on-plan with `canTurnOff`, ready), used by Manage event,
  Edit event, the share link, the tier editors and the plan comparison.
- `features/events/manage-event/visibility-panel/` (new,
  `app-event-visibility-panel`): the Visibility area, in the Guests tab
  after the publish section. `EventsService.setVisibility` and
  `setShowOnWebsite`; `ManageEvent.applyEventChange` keeps the detail's
  extras.
- `features/events/event-wizard/`: the website switch beside Public event
  (edit mode), Public off turning it off at once with the Control Center's
  words, the not-on-plan note with Upgrade, the freshness line, the website
  refusals beside the switch on step 1 with every value kept (off the plan,
  `/me` is read again); `formToFullUpdate` sends `event.showOnWebsite` only
  when changed (false when the form is private) and leaves out a program or
  question list that was empty and still is.
- `features/events/control-center/public-control-center/`: "On e-velope's
  website" beside the share link while on and allowed.
- Tier editors (`subscription-tiers.ts`, `custom-tiers.ts`) and their
  models: the two switches after "Vendor public page", with hints, behind
  `publicWebsite`, defaults from the backend (missing reads off).
- `core/models/plan-settings.util.ts`, `tenant.model.ts`,
  `subscription.model.ts`, `event.model.ts`: the two settings and
  `showOnWebsite`.
- `features/public/pricing-page/pricing-page.ts`: `websiteLinesFor`.
- Specs: seven new files (below); four older tier-editor specs gain the two
  settings in their fixtures and switch lists.
- After approval: `RegistrationSettingsPanel.saveNow()` (the save, answering
  whether it went through; `save()` uses it), `PublicControlCenter.saveRegistration()`,
  the guests tab handing the Visibility area a `RegistrationDraft`, the
  three-choice dialog in the Visibility area (the shared modal shell, the
  confirm dialog's panel styles); `subscription-tiers.css` 44px fields and
  checkbox rows on touch.

## Tests

**Specs** (Vitest, HttpTestingController). New:
`event-visibility-panel.spec.ts` (switches, saving state, refusals put
back, the dialog, plan and feature gates, upgrade prompts by role, paid
events), `manage-event.visibility.spec.ts` (the area through the real route
table for tenant and event admins, a vendor admin never reaching it, no
reload), `event-wizard.website.spec.ts` (the switch, Public off, the
request body, each refusal, unchanged parts), `public-control-center.website.spec.ts`,
`event-website.util.spec.ts` (the rule, the wording, the plan comparison
lines), `tier-editors.ticket-18.spec.ts` and, after approval,
`manage-event.private-unsaved.spec.ts` (the real public guest view on the
real route: asks first and sends nothing, Cancel, Save and go Private in
order, the save refused, Discard and go Private, its refusal, the website
sentence in one dialog, nothing unsaved goes at once).

**Revert-and-fail:** 70 mutations, one per item and role, each run against
its specs with the file restored after (checked); all 70 caught (nine for
the unsaved-registration dialog: not asked, the save skipped, a refused
save still going private, Cancel, the dialog's refusal, the website
sentence, no draft handed over, a refused save read as saved, the refused
save's message; two older ones re-pointed at the lines it changed). The
tier fields' CSS can't be tested in jsdom, so it was reverted in a real
browser: without the rule the fields measure 21px at 390 and 360 and the
tap-target check fails; with it, 44px; at 1280 both builds measure the same
(21px fields, the form 1830px tall). Three
first versions didn't compile (a literal comparison narrows types), so they
proved nothing; rewritten to compile, they were caught. One was missed at
first (a plan comparison line for a setting the plan has as false): the
spec now covers it. Four came with the fix below.

**Full suite** (on mains power, the PC and screen kept awake, 12:56 to
12:58 SAST): 403 files, 4,152 tests passed, 0 failures. The run before it
failed 4 tests in `guest-rsvp-page.archived.spec.ts` (a QR request still
open at teardown under load; the file isn't touched here and passes alone,
5 of 5).

**Build and typecheck:** `ng build eventgenie-front` clean;
`tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.spec.json
--noEmit` clean.

**Real run** against a local backend on dev's code (190e9a9, a scratch
database, a test `.env` with no real keys, Paystack and Resend mocked), the
app's real routes in headless Chrome:

- a publishable key made through Admin ▸ API Keys (origin
  `http://localhost:4300`);
- Manage event, tenant admin: website on, `PUT /website` 200, no reload,
  the status and the share link's badge, the event in `GET
  /public/v1/events` (the private one not);
- Private: the dialog, Keep public, then Make private (`PUT /visibility`),
  the website switch off and disabled with "Make the event public first.",
  the event gone from the public API. A first try was refused by the
  backend (the seed had no host name): the message showed in the dialog,
  both switches unchanged;
- Edit event: Public and website on, saved in one `PUT /full` with
  `event.visibility` and `event.showOnWebsite` (no top-level key, no empty
  list), back on the public API; a description-only edit leaves
  `showOnWebsite` out; Public off turns the switch off at once with the
  Control Center's words and saves private;
- a plan without the setting: the plan changed while Edit event was open,
  the save refused 403 with the backend's words beside the switch, nothing
  saved; the super admin's tier editor turning Celebrate's "Events on
  e-velope's website" off and "Vendors on e-velope's website" on: the event
  drops off the public API while still switched on, the vendor appears on
  `GET /public/v1/vendors`; Manage event off the plan (turn off only,
  upgrade prompt with the tenant admin's and the event admin's wording);
- event admin: the area on the assigned event, a save, Edit event's switch;
  no area on an event not assigned (404). Vendor admin: sent to their vendor
  portal from Manage event and Edit event, no event call made;
- labels: the custom tier editor, Custom Plan Prices, the quote builder and
  the plan comparison show the same two labels;
- no sideways scroll at 360, 390 and 1280px, 44px tap targets on touch and
  visible focus on the new controls, no console errors.

The run found one bug, fixed: off the plan, a switch left on still said
"On e-velope's website" (the panel's state, the share link's badge) and
showed the freshness line, while the website no longer listed the event.

After approval, the same kit again: the three choices against the real
backend (Save and go Private: `PUT /registration-settings {cap: 25}` then
`PUT /visibility`, the cap saved; Discard: only the visibility, the old
cap kept; a save refused: still public, the message, what was typed
kept), the dialog at 360, 390 and 1280px (no sideways scroll, 44px
buttons, visible focus), and the tier fields measured as above. It caught
the new dialog drawn without its white panel (the confirm dialog's panel
styles are its own), fixed before the specs and the full suite.

Screenshots: `eventgenie-front/tmp/t18c-shots` (390 and 1280px).

## Open items / next

- None from this round. (Leaving the Guests tab still uses the two-choice
  "Discard your changes?" dialog, as before.)
- **Sync:** this changelog and its `STEERING.md` index line are copied to
  the backend.
