# Ticket 16 UI polish, Round 7 frontend D: Workspaces, Events and Vendors; no vendor category; Discover on the new engine; the super admin dashboard's counts

## Ticket and round

Ticket 16, UI polish, Round 7 (frontend D), on top of the backend's Round 6
(`2026-12-23-1633-ticket-16-discovery-engine.md`, merged into backend dev at
7ef8b66): the sidebar's group and entries renamed, the vendor-level
category removed, Discover and the event's Nearby on the one discovery
engine (search, categories, location or region, distance rings, paging),
the vendor profile's distance, and the super admin dashboard's new Guests
and Vendors counts.

## Branch

`feat/ticket-16-ui-polish-frontend-d` (evelope-front), from `dev` at
7496243 (up to date with `origin/dev`, Round 5 merged), worked in the
worktree `eventgenie-front/tmp/t16d`. Run against a local backend on
backend dev (7ef8b66). Started 23 Dec, 16:40 SAST.

## Status

Done, not committed. 48 tests in 3 new spec files, 20 spec files updated; revert-and-fail: 75 mutations caught, 1 equivalent (its redundant code removed); a real run against a local backend on dev's code; full suite 3,631 passed, 0 failed; build and spec typecheck clean.

## Brief

As given (2026-12-23). Work in `evelope-front` only, apart from the backend
sync at the end. Read the Round 6 backend changelog on backend dev first,
especially its frontend notes; audit every label, title and breadcrumb using
"Spaces", "Event Space" or "Vendor Space", the vendor create and edit form,
the service form's category, Discover, Browse and Nearby (the event's
Nearby too) and the super admin dashboard; stop and report if anything
doesn't fit.

1. Renames: the sidebar group "Spaces" becomes "Workspaces", "Event Space"
   becomes "Events", "Vendor Space" becomes "Vendors", everywhere (menu, page
   titles, breadcrumbs, empty states, buttons). URLs unchanged.
2. The category field off the vendor create and edit form (the database
   never stored it); the service form's category from
   `GET /api/vendors/categories`.
3. Discover on the new engine: a search box (`q`, every word must match); a
   multi-select category filter from `GET /api/vendors/categories`; "Use my
   location" asks the browser, and when that's declined or unavailable a
   region box (matching the vendor's area) is offered instead, never both;
   with a location, nearest first, grouped by ring ("Within 10 km", "Within
   30 km", "Within 50 km", "Within 100 km", "Further away") with each
   distance; without one, by name; "Load more" (pageSize 25); the filters
   kept in the page address; empty and error states as elsewhere.
4. The event's Nearby: the same rings and filters from the event's venue,
   `radius=50` by default, with "Show further away" dropping the cap.
5. The vendor profile passes the searcher's location, when there is one, so
   it shows the same distance as the search; a vendor no longer visible
   (its profile a 404) shows the shared "not found" page.
6. Super admin dashboard: a Guests card split by event state
   (`guests.byEventState`: Draft, Live, Finished, Cancelled, Archived and
   the total); a Vendors card beside Events (`vendors`: Listed, Hidden,
   Archived and the total); each number linking to its filtered list where
   one exists; the existing cards kept working.

Rules: existing components and the shared wording; 44px tap targets and
visible focus; 360, 390 and 1280px with no sideways scrolling and no
console errors. Tests: revert-and-fail for each item; the full suite with
0 failures on mains power, the PC and screen kept awake; build and spec
typecheck clean; a local backend on dev's code with a test `.env` (no real
keys). Backend sync as usual. Don't commit.

## Audit summary

Three things didn't fit, reported before building (Levy decided them,
below):

1. **Own vendors.** Browse and Nearby dropped the organisation's own vendors
   in the browser after each page arrived, so with server paging a page
   could come back short or empty while "Load more" still had more.
2. **The profile and the distance.** The profile rendered from the vendor
   carried in the router state and never asked the server, so it could not
   send a location; the Event Pass exception (a pass holder opening a
   vendor from the event's Nearby) relied on that.
3. **Lower-case "vendor space".** Beyond the brief's three capitalised
   names, about 40 reader-facing strings said "vendor space(s)" (empty
   states, confirmations, errors, the super admin screens, the plan limits'
   "Max vendor spaces").

Also found, and fitting the brief:

- There are no breadcrumbs anywhere in the app; the back links already say
  "Back to Vendors".
- The vendor category lived in the form, the models, the list, detail and
  chooser badges and the profile, while the database never stored it (the
  form's value was dropped by the server).
- The service form's categories were a hard-coded list (`VENDOR_CATEGORIES`).
- Discover filtered and sorted in the browser over one big page; Nearby had
  its own radius dropdown and a category select.
- The dashboard's split rows were 32px tall; there is no platform-wide
  guest list, so the guest numbers have nothing to link to.

## Decisions

Levy, 23 Dec:

1. **Own vendors: A.** Shown in the results with a "Yours" badge; nothing
   hidden in the browser.
2. **The profile: as proposed.** From Discover the profile always calls
   `GET /api/vendors/discover/:id`, with the searcher's location when there
   is one, and a 404 shows the shared not-found page. From the event's
   Nearby it stays as before, showing the distance the search already had
   (the Event Pass exception kept). From a direct link it calls without a
   location and shows no distance.
3. **Wording: A.** Every reader-facing "vendor space(s)" becomes
   "vendor(s)", the super admin screens and plan limits included ("Max
   vendors"). URLs, API fields and code names stay as they are.

Also confirmed:

- The vendor-level category removed everywhere in the frontend.
- Only `near=me` in the page address, never coordinates.
- Location or region, never both.
- Categories as toggle chips.
- The event's Nearby without the radius dropdown: `radius=50` by default,
  with "Show further away".
- Guests by event state as plain numbers; vendor numbers linking to
  `/admin/vendors?state=…`.
- Back links as they are.

## Changes

### 1. Renames

- Sidebar (`tenant-nav.config.ts`): "Workspaces", with "Events" and
  "Vendors" at the same addresses; "My Vendors" in the vendor admin's menu.
- Route titles "Vendor | e-velope"; the plan gate's label "Vendors", plural
  (`featurePlural` on the route, `plural` on the menu entry, passed by the
  sidebar and `tierGuard` to the upgrade prompt: "Vendors aren't available…").
- Every reader-facing "vendor space(s)", "space", "Manage/Archive/Restore/
  Switch Space" and "Vendor Space(s)" now "vendor(s)" / "Vendor": the
  Vendors list, detail, form, members, team page and its refusals, vendor
  errors, the vendor chooser, the plan summary, the super admin vendor,
  service and product pages, subscription tiers and custom tiers ("Max
  vendors").

### 2. No vendor category

- `category` removed from the vendor models, the create and edit form (field,
  validation, payload), and the list, detail, chooser and profile badges. An
  older server that still sends one is ignored and never sent back.
- The service form asks `GET /api/vendors/categories` when it opens (cached
  for the session; a failure isn't cached): the select is disabled with
  "Loading categories…" until then, and a failure says "Couldn't load the
  categories." with Try again. Service badges use the server's label.

### 3. Discover

- `VendorService.searchVendors` (`/api/vendors/browse`) and
  `searchNearEvent` (`/api/vendors/nearby?eventId=…`) send only what's set:
  `q` (trimmed), `category` (comma-separated), `latitude`/`longitude` or
  else `region`, `radius`, `page`, `pageSize`; they read `page`
  (`{page, pageSize, total}`), and an older server without it reads as one
  page.
- New shared pieces: `VendorSearchFilters` (the search box, a projected slot
  for extra fields, category toggle chips with `aria-pressed`, loading and
  error with Try again), `VendorResults` (ring headings, cards with the
  distance and the "Yours" badge, the count, "Load more" with its own error
  and Try again), `vendor-rings.ts` (labels, grouping that keeps one heading
  across pages, page size 25, the 50 km Nearby cap) and
  `BrowserLocationService` (asks the browser; declined or unavailable).
- Discover keeps `q`, `category`, `region` and `near=me` in the address.
  "Use my location" asks; while it waits, "Finding your location…"; with a
  location, "Nearest to you first" and "Stop using my location", results
  grouped by ring; declined or unavailable, a note ("Your location wasn't
  shared. Search by region instead." / "…isn't available…") and the region
  box, `near` dropped from the address. Never a location and a region
  together. "Clear filters"; empty states for no match and none listed; the
  error state with Retry.
- The organisation's own vendors are no longer filtered out: they show with
  "Yours" (decision 1).

### 4. The event's Nearby

- The same filters and results from the event's venue, `radius=50` unless
  `further=1` is in the address; "Within 50 km of your event" or "Nearest to
  your event first, any distance"; "Show further away" in the empty state
  and below the results while capped. The radius dropdown is gone. A 422
  (no coordinates) keeps its own state.

### 5. The vendor profile

- From Discover: `GET /api/vendors/discover/:id` with the searcher's location
  when there is one, showing "N km away". From the event's Nearby: the
  vendor the search had, with its distance (the Event Pass exception). From
  a direct link: no location, no distance. A 404 shows the shared
  `app-not-found-state` ("Vendor not found", back to Discover vendors).

### 6. Super admin dashboard

- A Vendors card after Events (when the server sends `vendors`): the total
  links to `/admin/vendors?state=ALL`, Listed, Hidden and Archived to
  `?state=LISTED|HIDDEN|ARCHIVED`, labelled from the shared state options.
- The Guests card adds a plain list by event state (Draft, Live, Finished,
  Cancelled, Archived) under its total.
- The split rows and card label links at least 44px (tall, and wide for
  the label links), with a visible focus ring.

### Also fixed

- The service and product dialogs on the vendor page had no field styles
  (they lived only in the vendor form's CSS), so their inputs and the
  category select were unstyled and 19 to 21px tall; the detail now has the
  same field styles, 44px tall, with the focus ring.

## Tests

New specs:

- `vendor-discovery.round-7.spec.ts` (32 tests). Discover (15): what each
  filter sends (q trimmed, categories comma-separated, page and pageSize
  25), the filters read from and written to the address, "Use my location"
  (asks once; latitude and longitude sent, never region or radius; only
  `near=me` in the address), declined and unavailable (the note, the region
  box, `near` taken off the address, by name), no geolocation in the
  browser (only the region box), "Stop using my location",
  `near=me` with a region (near wins), the ring headings and distances,
  "Yours", "Load more" (appends; its own error and Try again), the empty
  and error states, and the categories failing. Nearby (7): `radius=50` by
  default, "Show further away" (`further=1`, no radius), the filters, the
  rings, "Yours", the 422 state, and the profile opened from it (asks
  nothing, with the distance the search had: the Event Pass exception). Profile (5): from
  Discover with and without a location, a 404 on the shared not-found
  page, old router state not from Nearby not trusted (the server asked),
  and no category badge. Helpers (5): ring labels, grouping across pages, the categories
  from the address, the search parameters, an older server without
  `page`.
- `console-dashboard.round-7.spec.ts` (7 tests): the card order (Events,
  then Vendors, then Guests); Vendors' total and Listed, Hidden and
  Archived, each a link to `/admin/vendors?state=…`; the Guests split as
  plain numbers; a server without the new fields keeps the old cards; the
  44px links (height and width) and their focus rings.
- `vendor-space.round-7.spec.ts` (9 tests): the sidebar and its addresses,
  the titles and the plural upgrade prompt, a source scan for any
  reader-facing "vendor space", "Event Space" or "Spaces"; the vendor form
  without a category (create, and an older server's category not sent
  back); the service form's categories (asked when the form opens, the
  server's labels on the options and on the service's badge, the chosen
  value sent, the error and Try again); the dialogs' field styles.

Updated (20 files): the new wording in the navigation, route, sidebar,
guard, team, vendor list, detail, form, members and admin vendor specs; the
category removed from the form, list and helper fixtures; Discover and the
profile guard on the new requests and the shared results; the profile's
404; and a new `tier.guard.spec.ts` test that a plural feature keeps the
prompt plural.

- Spec typecheck (`tsc -p tsconfig.spec.json`) and the production build:
  clean, no warnings.
- Revert-and-fail: 74 mutations, each undoing one piece and running its
  spec (renames 13, category 8, Discover 30, Nearby 8, profile 7, dashboard
  8), plus 2 for the fixes below. Six first passed and were followed up:
  R8 (`tierGuard` dropping the plural) and C6 (the service badge ignoring
  the server's label) found gaps in the tests, which were added or
  tightened; C1, P5 and S3 didn't compile and were rewritten to compile,
  and all five are now caught. D30 ("Stop using my location" keeping the
  point) was equivalent: the page already drops the point when `near`
  leaves the address, so the redundant line was removed from "Stop using
  my location" and "Clear filters". Result: 75 caught, 1 equivalent.
- Real run against a local backend on backend dev (7ef8b66) with a test
  `.env` (no real keys; a stand-in for the Firebase auth emulator; the
  local `evelope_test` database), seeded with 31 vendors in and around Cape
  Town (one hidden, one the searcher's own), an event at Kirstenbosch, a
  super admin and a few guests. Requests checked: categories (7), browse
  (30 listed, the hidden one never), a location with `q=sea` (Sea Point
  Blooms, 3 km, ring 10), the event's Nearby with `radius=50` and two
  categories (Constantia Décor House, 4 km; Hermanus at 95 km left out),
  `/api/admin/stats` with `guests.byEventState` and `vendors`. The seeded
  rows were removed after.
- Browser check of the built pages against that backend (headless Chrome),
  before (dev) and after, at 360, 390 and 1280px: the Vendors list and
  sidebar, Discover (no location, with a location, a search with a
  category, location declined), the profile (from Discover with a location,
  a direct link, a hidden vendor), the event's Nearby (capped and further),
  the vendor form, the service form, the super admin dashboard. After: no
  sideways scrolling and no script errors on any page (the hidden vendor's
  404 is logged by the browser as a failed request, as on dev); with a
  location, "Within 10 km" and each distance, "Yours" on the own vendor;
  declined, the note and the region box; the profile from Discover "under
  1 km away", from a direct link no distance, the hidden vendor "Vendor not
  found"; Nearby "Within 50 km of your event" and, further, "Nearest to
  your event first, any distance"; the dashboard's Vendors and Guests
  splits.
  Two things it found were fixed here: the service and product dialogs on
  the vendor page had no field styles at all (on dev too: the styles lived
  only in the vendor form's CSS), so the category select was 19px tall; the
  detail now carries the same field styles (inputs and select 44px, the
  focus ring). And the dashboard's "Events" label link was 43px wide; card
  label links are now at least 44px wide.
- Full suite on mains power with the PC and screen kept awake:
  356 files, 3,631 passed, 0 failed.

## Open items / next

- Found and not changed:
  - The desktop sidebar's rows are 33 to 39px tall at 1024px and wider
    (44px below that, by an earlier round's design); unchanged from dev.
  - On the Vendors list, the state filter (Active, Listed, Hidden,
    Archived, All) shows no visible focus ring; the same on dev.
- Backend: this changelog and STEERING's line copied to a backend dev
  worktree, not committed there.
