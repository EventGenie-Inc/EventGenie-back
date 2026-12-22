# Ticket 16 UI polish, Round 2 frontend A: events and Vendor Space look, feel and behave the same

## Ticket and round

Ticket 16, UI polish, Round 2 (frontend A), following the backend's Round 1
(`2026-12-22-0700-ticket-16-ui-polish-backend.md`, on backend dev at
b1a969d): card pictures, state filters, Vendor Discovery inside Vendor
Space, no restore requests, and Vendor Space brought in line with the event
space. Frontend only.

## Branch

`feat/ticket-16-ui-polish-frontend-a` (evelope-front), from `dev` at
1744929 (up to date with `origin/dev`), worked in the worktree
`eventgenie-front/tmp/t16a`. Started 22 Dec, 10:44 SAST.

## Status

Done; decisions confirmed by Levy (22 Dec); committed and merged into
dev. 30 new tests in 5
new spec files, 11 spec files updated, the restore dialog's spec deleted
with it; revert-and-fail caught by all 59 mutations; full suite 3,510
passed, 0 failed; build and spec typecheck clean.

## Brief

As given (2026-12-22). Work in `evelope-front` only, apart from the backend
sync at the end. Read the backend's Round 1 changelog first, especially its
frontend notes; audit the events list, Vendor Space, Vendor Discovery, the
sidebar and the archived event cards; stop and report if anything doesn't
fit.

1. Picture cards. Active and archived event cards and Vendor Space cards
   all show `cardImageUrl`; null shows the e-velope default card (blue,
   logo, "Make it Memorable", e-velope.co.za). Reuse the archived event
   card's picture component; same size, crop and badges everywhere;
   lazy-loaded, `object-fit: cover`, never stretched; long names wrap.
2. Filter pills replace the Active/Archived tabs. Events: a pill above the
   cards, Active by default, with Draft, Published, Completed, Cancelled,
   Archived and All (`?state=`). Vendor Space: Active, Listed, Hidden,
   Archived, All. The chosen state is kept in the page address.
3. Discover vendors inside Vendor Space. The Vendor Discovery sidebar entry
   goes; Vendor Space gets a "Discover vendors" button; the old discovery
   address redirects; the plan guard and the Event Pass "Nearby" exception
   stay exactly as they are.
4. No restore requests. The flow, dialog and pending state go; an archived
   vendor space shows "Archived. Contact support to restore it." with a
   link to admin@e-velope.co.za; every priority switch and priority badge
   on the tenant side goes; the detail's coordinates and prices now arrive
   as numbers.
5. Same patterns. Audit Vendor Space against the event space (headers and
   page titles; cards and actions; empty, loading and error states; dialogs
   and confirmations; wording), list every difference and bring Vendor
   Space in line. Where the event space itself is inconsistent, report it
   and don't change it.

Rules: existing components and shared wording; 44px tap targets and
visible focus; 360, 390 and 1280px with no sideways scrolling and no
console errors. Tests: revert-and-fail for each item, the full suite with
0 failures (on mains power, PC and screen kept awake), the build and the
spec typecheck clean. Backend sync as usual. Before and after screenshots
at 390px. Don't commit.

## Audit summary

Nothing stopped the round. What the code was before:

- Event cards: only archived cards had a picture, an inline
  `<img class="eg-events__cover">` from `coverImageUrl` (no component, no
  default card); active cards had none. The backend now sends
  `cardImageUrl` (the cover, else the invitation design, else null) and
  `cardImageSource` on every list item.
- Vendor Space cards: a 180px cover from `imageUrls[0]`, their own card
  style (20px radius, shadow, a column header, actions under a border) and
  Active/Archived tabs (`?view=archived`).
- Events list: Active/Archived tabs (`?view=archived`); the backend now
  takes `?state=` (Draft, Published, Completed, Cancelled, Archived, All;
  none means active).
- Vendor Discovery: its own sidebar entry and top-level `/vendor-discovery`
  (feature guard only, the plan lock shown in the sidebar, the "Nearby"
  page reachable from an event for Event Pass holders); "Priority" badges
  on Browse, Nearby and the public profile.
- Restore requests: a request dialog, pending state and eligibility call on
  the tenant side, all against endpoints the backend removed in Round 1.
- Tenant routes for vendor spaces already sent numbers for prices; the
  service now reads coordinates and prices as numbers or numeric strings
  either way.

## Decisions

- 2026-12-22 (Claude): the archived event card's picture was an inline
  `<img>`, not a component, so it became the shared `app-card-picture`
  (`shared/components/card-picture/`), used by every event card and every
  Vendor Space card: 16:9, `object-fit: cover`, lazy, sized for a card
  (640px through Cloudinary), the default card for null or a picture that
  fails to load. Archived cards dim it as before.
- 2026-12-22 (Claude): the default card is built in the page (the white
  e-velope lockup already in `public/brand/`, "Make it Memorable",
  "e-velope.co.za" on the brand blue gradient), not a picture file, so it
  stays sharp at every size and needs no upload.
- 2026-12-22 (Claude): the pill is a new shared `app-filter-pill` (a
  native select inside a 44px pill labelled "Show:"); there was no
  filter control to reuse, and a native select keeps the keyboard, screen
  reader and phone picker behaviour.
- 2026-12-22 (Claude): Active is the default and leaves the address bare
  (`/events`, `/vendor-space`); any other state is `?state=ARCHIVED` and so
  on. The old `?view=archived` still opens Archived, so bookmarks keep
  working. Active sends no `state` to the backend (its default).
- 2026-12-22 (Claude): Discover vendors lives at `/vendor-space/discover`
  (Browse, `/:id` profiles and `/event/:id/nearby`), declared before
  `vendor-space` with only the feature guard it had before, so the Vendor
  Space plan guard never runs for it and the Event Pass "Nearby" exception
  is unchanged. The old addresses redirect, keeping ids and the rest of
  the address (`/vendor-discovery/event/e1/nearby` lands on Nearby).
  `/vendor-space/**` is already noindex in `firebase.json`.
- 2026-12-22 (Claude): an archived space's card shows the support note and
  the mailto link, with View only; the detail page says the same, then
  "Organisers can't find it, and it can't be changed until then."
- 2026-12-22 (Claude): priority is removed from the tenant side only (the
  Browse, Nearby and profile badges, `isPriority`, the
  `vendorPriorityPlacement` plan setting key). The super admin's tier
  editors and their switch belong to the super admin round and are left.
- 2026-12-22 (Claude): Vendor Space follows the events list wherever they
  differed (Changes, item 5). The heading stays "Vendors" (the sidebar's
  word).
- 2026-12-22 (Levy): Round 2 approved; all the decisions above
  confirmed.

## Changes

New shared components:
- `shared/components/card-picture/card-picture.ts` (`app-card-picture`,
  input `src`): the picture or the default card, as above.
- `shared/components/filter-pill/filter-pill.ts` (`app-filter-pill`,
  inputs `label`, `options`, `value`, `testId`; output `valueChange`):
  44px pill and select, 2px focus outline on the pill.

Item 1, picture cards:
- `event.model.ts`: `cardImageUrl`, `cardImageSource` on list items.
- `events-list.html` / `.css` / `.ts`: one card for every state, the
  picture first (dimmed when archived), the badges and actions as before;
  the name may wrap anywhere (`min-width: 0`), cards in a
  `minmax(min(280px, 100%), 1fr)` grid. `coverSrc` and `failedCovers`
  removed (the component handles failures).
- `vendor.model.ts`: `cardImageUrl` and `state` on `VendorSpace`.
  `vendor-space-list` cards use the same picture.

Item 2, filter pills:
- `event.model.ts` / `event-display.util.ts`: `EVENT_LIST_STATES`,
  `EVENT_LIST_STATE_OPTIONS`, `eventListStateFrom(state, view)`.
  `events.service.ts`: `getEvents({ state })`.
- `events-list`: the pill replaces the tabs; the empty state names the
  state ("No draft events"), with Create Event for Active, All and Draft;
  archiving from All reloads.
- `manage-event.html`: the back link from an archived event opens
  `?state=ARCHIVED`.
- `vendor-labels.ts`: `VENDOR_SPACE_STATE_OPTIONS`,
  `vendorSpaceStateFrom`, `vendorSpaceStateOf` and `vendorSpaceStateBadge`
  (Listed, Hidden, Archived). `vendor.service.ts`: `getMySpaces(state?)`.
- `vendor-space-list`: the pill replaces the tabs; each card has its state
  badge.

Item 3, Discover vendors:
- `tenant-shell.routes.ts`: `vendor-space/discover` (feature guard only)
  before `vendor-space`; `vendor-discovery` and `vendor-discovery/:id`
  redirect (the second keeps the rest of the address, so the old Nearby
  address lands on Nearby).
- `tenant-nav.config.ts`: the Vendor Discovery entry removed.
- `vendor-space-list`: a "Discover vendors" button in the header.
- Browse: "← Back to Vendors", the heading "Discover vendors", the page
  title "Discover Vendors | e-velope"; Browse, Nearby and the profile
  open `/vendor-space/discover/...`; the profile's buttons read "Discover
  vendors"; `manage-event.ts` opens Nearby at its new address. Nearby's
  back button, and Browse's search, category and Clear, are 44px (they
  were 33 to 41px), now that they are part of Vendor Space.

Item 4, no restore requests:
- Deleted `vendor-space/vendor-restore-dialog/` (the dialog and its spec).
- `vendor.service.ts`: the eligibility and request calls removed.
- `vendor-space-list` and `vendor-space-detail`: the support note and
  mailto link (`VENDOR_ARCHIVED_NOTE`, `VENDOR_RESTORE_CONTACT_*` in
  `vendor-labels.ts`); no pending state, no Request restore.
- Priority: the badges on Browse, Nearby and the profile; `isPriority`;
  `vendorPriorityPlacement` from `tenant.model.ts`, `plan-settings.util.ts`
  and `plan-settings.testing.ts`.
- Numbers: `vendor.service.ts` exports `vendorNumber`, `normalizeProduct`
  and `normalizeService`; the detail's latitude and longitude, service
  `priceFrom` and product `price` are read as numbers whether they arrive
  as numbers or numeric strings.

Item 5, Vendor Space in line with events (before → after):
- Header: "+ New Vendor Space" → "+ Create Vendor Space"; no usage line →
  "N of M active vendor spaces."; the 1080px width cap removed (events has
  none).
- Filter: tabs → the pill (as events).
- Loading: three card skeletons → four rows (as events).
- Error: the server's message → "Failed to load vendor spaces. Please try
  again." with Retry (as events).
- Empty: a 2px dashed box and "Create Your First Vendor Space" → the
  events empty state, "No vendor spaces yet" / "No hidden vendor spaces",
  "Create Vendor Space".
- Cards: own style (20px radius, shadow, 180px cover from the first image,
  actions under a border, a column on phones) → the events card (radius,
  padding, picture, badges row, actions row); Edit added beside Manage
  Space and Archive Space.
- Archive dialog: "Archive this vendor space?", "Keep it active" and the
  restore-request wording → "Archive Space", the default Cancel, "This will
  archive X. Organisers won't find it any more, and nothing is deleted. To
  restore it later, contact admin@e-velope.co.za."
- Toast: '"X" archived.' → "X archived successfully" (as events).
- Detail: "Back to vendors" → "Back to Vendors"; a 404 showed Retry → the
  shared not-found state; Back from an archived space opens Archived.
- Form: no leave check → the shared unsaved-changes guard and dialog
  ("Discard your changes?", as the event wizard's edit mode), on create
  and edit; "← Back to Vendors".
- Discover: "Vendor Discovery" at 32px with no way back → "Discover
  vendors" at 28px (the page title size) with the back link.

## Tests

New specs: `card-picture.spec.ts` (7: the picture sized for a card,
lazy, cover, 16:9, the default card for null and for a failed picture),
`filter-pill.spec.ts` (4: options, change, 44px pill and select, focus
outline), `vendor.service.numbers.spec.ts` (5: prices and coordinates as
numbers from numbers or strings), `tenant-shell.discover.spec.ts` (8: the
real routes; old addresses land on the new ones with ids, Discover opens
while the Vendor Space plan guard refuses) and
`vendor-space-form.leave.spec.ts` (6: asks only with unsaved changes, not
after saving; the guard on create and edit). Updated: the events list
(states, address, request, pictures, long names), Vendor Space list
(pill, badges, usage, wording, archive, support note, Discover), detail
(support note, 404, Back to Archived), the nav config, tenant routes,
feature guard, manage-event, public profile, profile guard and listing
specs (no Priority, new addresses, 44px controls).

- Spec typecheck (`tsc -p tsconfig.spec.json`) and the production build:
  clean, no warnings.
- Revert-and-fail: 59 mutations, each undoing one piece and running its
  spec; all 59 caught (items 1: 12, 2: 13, 3: 12, 4: 9, 5: 13). 3d
  ("old addresses redirect only when exact") replaced "no Nearby
  redirect", which changed nothing: the `:id` redirect already carried the
  rest of the address, so that separate redirect was removed. 4e and 4f
  (the Priority badge back) also put `isPriority` back in the normaliser,
  since the badge alone never sees it; those two were run by hand after
  the script's test run stalled on them.
- Browser check of the built app with mocked responses (headless Chrome),
  before (dev) and after, at 360, 390 and 1280px: events (Active, Archived,
  All), Vendors (Active, Archived), an archived vendor space, the archive
  dialog, Discover vendors and the menu. After: no sideways scrolling, no
  console errors; every card picture the same size at each width (310 by
  174, 340 by 191, 306 by 172), cover, lazy, no name cut; the pill, its
  select and Discover's search, category and Clear are 44px. Before:
  active event cards had no picture and vendor cards a 180px one of their
  own size.
- Full suite on mains power with the PC and screen kept awake: 347 files,
  3,510 passed, 0 failed.

## Open items / next

- **Super admin round** (not this one): the restore requests page
  (`/admin/vendor-restore-requests`), its menu entry and the admin shell's
  pending count still call endpoints the backend removed in Round 1 (404
  on dev); the super admin's vendor list (state pill, Restore,
  `canRestore` / `restoreRefusal`), and the priority placement switch in
  both tier editors and their models. `restoreStatusLabel` in
  `vendor-labels.ts` stays until that page goes.
- **Event space, reported and not changed** (the brief says report only):
  - An archived event's card and page say "Contact us to restore" (a
    link); an archived vendor space now says "Archived. Contact support to
    restore it." with the address as the link.
  - The manage-event back link (`.eg-cc__back`, "← Back to Events") is a
    plain inline link, under 44px; the "Edit your feedback" link on completed
    event cards is 17px tall.
  - The event wizard asks before leaving only when editing; creating a
    draft has no leave check (the vendor form now asks on both).
- **Shell, reported and not changed**: in the screenshots the focused "Skip
  to content" link is a dark box with no readable text (on dev too); the menu's
  items are 33 to 39px tall at 360px.
- Vendor Discovery never had a role guard (any member with the plan can
  browse); kept exactly as it was, as asked.
