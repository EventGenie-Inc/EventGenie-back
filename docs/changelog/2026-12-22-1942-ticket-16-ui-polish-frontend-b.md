# Ticket 16 UI polish, Round 3 frontend B: super admin vendors, no restore requests, tap targets, locked entries, event space fixes

## Ticket and round

Ticket 16, UI polish, Round 3 (frontend B), following the backend's Round 1
(`2026-12-22-0700-ticket-16-ui-polish-backend.md`) and frontend A's Round 2
(`2026-12-22-1044-ticket-16-ui-polish-frontend-a.md`, merged into dev): the
super admin's vendor list, the old restore requests removed, tap targets and
contrast, locked sidebar entries, and the event space items Round 2
reported. Frontend only.

## Branch

`feat/ticket-16-ui-polish-frontend-b` (evelope-front), from `dev` at
d8c13a4 (up to date with `origin/dev`, Round 2 merged), worked in the
worktree `eventgenie-front/tmp/t16b`. Started 22 Dec, 19:42 SAST.

## Status

Done; decisions confirmed by Levy (22 Dec); committed and merged into dev. 46 new tests in 7 new spec files, 15 spec files updated, 2 deleted with their code; revert-and-fail caught by all 45 mutations; full suite 3,550 passed, 0 failed; build and spec typecheck clean.

## Brief

As given (2026-12-22). Work in `evelope-front` only, apart from the backend
sync at the end. Read the backend's Round 1 and frontend A's Round 2
changelogs first; audit the super admin menu and shell, the tier editors,
the shared toggle and upload components, the sidebar's locked entries and
the event space items; stop and report if anything doesn't fit.

1. Super admin vendors. Vendors directly below Events in the admin menu. A
   vendor list from `GET /api/admin/vendors`, built like the events
   console: a filter pill (Active by default; Listed, Hidden, Archived,
   All) and search (the events console has one). Each row: the
   organisation, the state, the card picture. Archived spaces get Restore,
   which confirms first; `canRestore` and `restoreRefusal` disable it, with
   the reason, before it is clicked. Each space has "View services"
   (`/:id/services`), each service "View products"
   (`/:id/services/:serviceId/products`), archived ones included.
2. Remove the old restore requests: the `/admin/vendor-restore-requests`
   page and its menu entry; the admin shell's pending count badge and its
   call; the priority switch in both tier editors. The old page address
   redirects to the new vendor list.
3. Tap targets and contrast: the shared toggle (40×22) and the image
   upload's Replace and Remove (about 31px) reach 44px; the "Back to
   Vendors" border uses `--eg-line-strong` (3:1).
4. Locked sidebar entries (Calendar, Vendor Space and any other) show the
   upgrade prompt where the person is, instead of sending them to the
   dashboard.
5. Event space fixes from Round 2: archived events say "Archived. Contact
   support to restore it." with the same support link as vendor spaces;
   "← Back to Events" on the manage-event page and "Edit your feedback" on
   event cards reach 44px; the event wizard asks "Discard your changes?"
   before leaving when creating, not only when editing; the focused "Skip to
   content" link has readable text and contrast; menu items reach 44px at
   360px.

Rules: existing components and shared wording; visible focus; 360, 390 and
1280px with no sideways scrolling and no console errors, the super admin
pages included (no 404s on dev). Tests: revert-and-fail for each item, the
full suite with 0 failures (on mains power, PC and screen kept awake), the
build and the spec typecheck clean. Backend sync as usual. Before and after
screenshots at 390px. Don't commit.

## Audit summary

Nothing stopped the round. What the code was before (measured in a browser
on dev, with mocked responses, at 390px unless said):

- Admin menu: a "Vendors" group holding only "Restore Requests"; no vendor
  list (`/admin/vendors` matched no route, NG04002). The restore requests
  page and the shell's bell both called endpoints the backend removed in
  Round 1: every admin page logged a 404 for
  `/api/admin/vendor-restore-requests/pending-count`.
- `canRestore` and `restoreRefusal` come only from `GET
  /api/admin/vendors/:id`, not on list rows; the backend checks room on the
  organisation's plan, so one check per organisation answers for all its
  archived spaces.
- Both tier editors still had the "Vendor priority placement" switch,
  saved as `vendorPriorityPlacement` (the backend no longer reads it).
- Toggle: a 40×22 button with an invisible 44×44 `::before`; a tap 21px
  from its centre missed. Upload Replace / Remove: 78×31 and 79×31.
  "← Back to Vendors" border `#E4E6EF`, 1.25:1.
- Locked entries were links: RouterLink navigates even after the click's
  `preventDefault()`, so the route's `tierGuard` sent the person to
  `/dashboard`, where the prompt opened (mouse and keyboard alike).
- Archived events: "Contact us to restore" as the link text (card and
  manage page). "Edit your feedback": 127×17. "← Back to Events" on the
  manage page: already 117×44 on dev (Round 2's note was out of date; the
  existing tap-target test covers it), so unchanged.
- Event wizard, creating: typing a name and choosing Dashboard left with
  no question.
- "Skip to content" when focused: text and box both `rgb(20, 22, 31)`
  (1:1) on tenant and admin pages: `.eg-page a { color: inherit }`
  (0,1,1) beat `.eg-skip-link` (0,1,0). 142×41.
- Menu at 360px (the drawer): 33 to 39px rows, tenant (13) and admin (23).

## Decisions

- 2026-12-22 (Claude): Vendors is a single admin menu entry (a new
  storefront icon) directly below the Events group; the old one-entry
  "Vendors" group goes.
- 2026-12-22 (Claude): the list page reuses the events console's styles,
  `app-filter-pill` (the Vendor Space options, `VENDOR_SPACE_STATE_OPTIONS`),
  its search form ("Name or email", Search, Clear) and `ConsolePager`.
  The state, search and page are kept in the address (`?state=`, `?search=`,
  `?page=`; Active leaves it bare), and Active is always sent as
  `state=ACTIVE`, since the backend lists every state when none is sent.
- 2026-12-22 (Claude): each row shows the card picture (dimmed when
  archived; on phones full width above, from 600px a 160px column), the
  name, the organisation (a link to it, or "No organisation"), the area,
  the state badge, the service count, "Archived on …" and "View services".
- 2026-12-22 (Claude): Restore's check: one `GET /api/admin/vendors/:id`
  per organisation on the page (its first archived space stands for it).
  Restore is busy while that runs, disabled with the backend's
  `restoreRefusal` beside it (and named by it) when refused, allowed when
  the check fails (the backend still refuses at restore) or the space has
  no organisation.
- 2026-12-22 (Claude): Restore confirms with the shared confirm dialog,
  "Restore Space" ("This will restore X for Org. It comes back listed /
  hidden, as it was…"); success says "X restored successfully" (as events'
  wording) and reloads; a 409 (already active) says the backend's words and
  reloads; a 403 keeps the dialog open with the backend's words and marks
  the row refused.
- 2026-12-22 (Claude): on the services and products pages archived items
  are listed last, each with its Active / Archived badge; prices through
  the shared money format, "No price" when null; a 404 says the space or
  service doesn't exist. "← Vendors" goes back to Archived for an archived
  space.
- 2026-12-22 (Claude): the old addresses redirect:
  `/admin/vendor-restore-requests` and `/admin/vendor-restore-requests/:id`
  open `/admin/vendors`.
- 2026-12-22 (Claude): the toggle's button itself is now 44×44 (a
  transparent box), the 40×22 track drawn inside it; no invisible hit
  area. The label gap is 8px so the row looks as before.
- 2026-12-22 (Claude): menu rows are 44px only below 1024px (the drawer on
  phones and tablets); the laptop rail keeps its compact rows.
- 2026-12-22 (Claude): a locked entry is a button (`aria-disabled`, the
  tier badge kept) that opens the prompt on the current page; the drawer
  stays open behind it. `tierGuard` is unchanged for typed addresses.
- 2026-12-22 (Claude): the archived event note is a shared
  `ARCHIVED_RESTORE_NOTE` ("Archived. Contact support to restore it."),
  which the vendor space note now uses too, followed by the support address
  as the link, as on vendor spaces.
- 2026-12-22 (Claude): creating an event asks "Discard your changes?" only
  about what was typed since the draft was last loaded or saved (the draft
  is saved at every step change); what the wizard changes itself (the host
  name prefill, the plan forcing Private or free) never counts. Step 1's
  Back keeps its "Leave event setup?" (saves, then leaves).
- 2026-12-22 (Claude): found while checking the wizard at 390px: the
  leave question opened under the menu drawer (the drawer comes later in
  the page at the same z-index), so its buttons were covered; this is the
  same when editing on dev. Both shells now close the drawer when a
  navigation starts, not when it ends, so the question shows over the
  page.
- 2026-12-22 (Claude): `saLongDateTime` in `vendor-labels.ts` is now used
  only by its own spec; left in place.
- 2026-12-22 (Levy): Round 3 approved; all the decisions above
  confirmed.

## Changes

Item 1, super admin vendors:
- New `core/models/admin-vendor.model.ts` (list item, detail, services and
  products) and `features/admin/services/vendor-admin.service.ts`
  (`list`, `get`, `services`, `products`, `restore`; prices read as
  numbers through `vendorNumber`).
- New `features/admin/vendors/`: `admin-vendors` (the list),
  `admin-vendor-services` and `admin-vendor-products`.
- `admin.routes.ts`: `vendors`, `vendors/:id/services`,
  `vendors/:id/services/:serviceId/products` (titled "… | e-velope
  Admin").
- `admin-nav.config.ts`: Vendors below Events; `tenant-nav.model.ts` and
  `tenant-sidebar.html`: the `store` icon.

Item 2, the old restore requests:
- Deleted `features/admin/vendor-restore-requests/` (page, styles, spec),
  `features/admin/services/vendor-restore-requests.service.ts`,
  `core/models/vendor-restore.model.ts` and
  `admin-shell.restore-count.spec.ts`; `restoreStatusLabel` removed from
  `vendor-labels.ts`.
- `admin.routes.ts`: the two redirects. `admin-shell.ts` / `.html` /
  `.css`: the bell, its count and its call removed.
- `vendorPriorityPlacement` removed from `subscription-tier.model.ts`,
  `custom-tier.model.ts`, both editors' switch lists and the Subscription
  Tiers form and save, and from the tier specs' fixtures.

Item 3, tap targets and contrast:
- `toggle.ts`: the switch button 44×44 holding the track and thumb.
- `file-upload.css`: Replace and Remove `min-height: 44px` (82×44 and
  83×44).
- `vendor-space-form.css`: the back link's border `--eg-line-strong`
  (4.7:1 measured).

Item 4, locked entries:
- `tenant-sidebar.html` / `.css`: locked children and standalone items
  are buttons (shared item template for the standalone link and button).

Item 5, event space:
- `event-retention.util.ts`: `ARCHIVED_RESTORE_NOTE`; `events-list` and
  `manage-event`: the note and the support address link.
- `feedback-prompt.ts`: "Edit your feedback" 44px.
- `event-wizard.ts`: the create-mode baseline (`draftFormKey`), set when
  the draft loads, when a step is saved, and when a save is refused as
  already saved; the wizard's own changes move it; one modal with two
  questions. `events.routes.ts`: `unsavedChangesGuard` on `new`.
- `styles.css`: "Skip to content" is `.eg-skip-link, .eg-page
  .eg-skip-link` (white on ink, 18:1), 44px tall.
- `tenant-sidebar.css`: 44px rows below 1024px.
- `tenant-shell.ts`, `admin-shell.ts`: the drawer closes on
  `NavigationStart`.

## Tests

New specs (46 tests in 7 files):
- `admin-vendors.spec.ts` (18): Active asked for by default; the pill's
  options, address and request; search and Clear; paging; each row's
  organisation, state and picture; a load failure; Restore only on
  archived spaces, one check per organisation, busy while checking,
  disabled with the backend's reason when refused, confirm then restore
  and reload, a 403 kept in the dialog and on the row; services and
  products with archived ones last; a 404; Vendors below Events; the old
  addresses redirecting; the three routes.
- `admin-shell.ticket-16.spec.ts` (1): the shell asks for nothing and has
  no bell, count or restore link.
- `tier-editors.ticket-16.spec.ts` (2): neither editor shows or sends
  priority placement.
- `tap-targets.ticket-16.spec.ts` (6): the toggle, upload actions, the
  back link's border, "Edit your feedback", the drawer's 44px rows and the
  skip link (read from the compiled styles; sizes measured in Chrome).
- `tenant-sidebar.locked.spec.ts` (5): Vendor Space and Calendar, locked,
  are buttons that open the prompt on `/events` and never run the route's
  guard; an unlocked entry is a link; a locked standalone item prompts in
  place; `tierGuard` still guards the real calendar route.
- `event-wizard.create-leave.ticket-16.spec.ts` (12): the create route's
  guard; asks with a change since the draft loaded (Keep editing stays,
  Discard leaves, nothing sent); a new event with no draft; typing it back
  asks nothing; no question after a step is saved, after Create Event,
  after Step 1's save-and-leave, or after UPLOAD_ALREADY_USED; the prefill
  and the plan forcing Private don't count; a real change still does.
- `shell-drawer.ticket-16.spec.ts` (2, both shells): the drawer closes
  while a page is still asking before leaving.

Updated (15 files): the events list's and manage page's archived specs
(the note and the address link), the wizard storage spec (create's Leave
now opens the question through Back first), the admin shell spec (a
redirect isn't a menu page), `tap-targets.spec.ts` (the toggle's 44×44
button), `vendor-helpers.spec.ts`, and the priority lines in 9 tier
editor specs. Deleted with their code: the restore requests page spec and
`admin-shell.restore-count.spec.ts`.

- Spec typecheck (`tsc -p tsconfig.spec.json`) and the production build:
  clean, no warnings.
- Revert-and-fail: 45 mutations, each undoing one piece and running its
  spec; all 45 caught (item 1: 19, 2: 6, 3: 3, 4: 2, 5: 15). 5e (the
  create route without its guard) first passed: `expect(undefined)
  .toContain(...)` passes in this test setup, so the assertion now reads
  `canDeactivate ?? []`, and 5e is caught; the locked spec's `tierGuard`
  check got the same fix.
- Browser check of the built app with mocked responses (headless Chrome),
  before (dev) and after, at 360, 390 and 1280px: the admin menu, the old
  restore requests address, Vendors (Active, Archived, the Restore dialog),
  services, products, both tier editors, events (Active, Archived), an
  archived and a live manage page, the vendor form, the wizard's leave
  question and the locked entries. After: no sideways scrolling, no
  console errors, no 404s (before: a 404 on every admin page and NG04002
  for `/admin/vendors`). Measured after: toggle 44×44 (taps 21px off
  centre land); Replace / Remove 82×44 / 83×44; the back link's border
  4.7:1; "Edit your feedback" 127×44; "Skip to content" white on ink,
  18:1, 142×44; drawer rows 44px at 360px (tenant 13, admin 22); locked
  entries stay on `/events` with the prompt, by mouse and keyboard; the
  wizard asks "Discard your changes?" when creating, over the page.
- Full suite on mains power with the PC and screen kept awake:
  352 files, 3,550 passed, 0 failed.

## Open items / next

- Found and not changed:
  - The toggle's off track (`--eg-border`) is about 1.25:1 against white,
    under the 3:1 a control's boundary needs (WCAG 1.4.11).
  - Locked entries are drawn at 0.7 opacity, which lowers their text
    contrast.
  - The admin console's row name links (and the organisation link on the
    vendor pages) are inline text links under 44px tall.
  - The wizard forces a restored public or paid draft back to Private and
    free only when the plan arrives after the draft; a draft restored with
    the plan already known keeps its choice until the backend refuses it
    (on dev too).
  - Older specs check route guards with `expect(route.canActivate)
    .toContain(guard)`, which passes when the route has no guards at all
    (`tier.guard.spec.ts`, `event-templates.spec.ts`,
    `tenant-shell.routes.spec.ts`, 7 checks); `?? []` would make them
    strict.
  - Backend STEERING: the "Admin email addresses" rule still lists vendor
    restore requests, though the note above it says they are gone.
