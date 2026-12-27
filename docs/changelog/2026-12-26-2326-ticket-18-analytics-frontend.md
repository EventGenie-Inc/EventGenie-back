# Ticket 18, upcoming events and vendors on the public website: Round 6 (frontend), the beacons and Reach

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 6, frontend: the public pages send the analytics beacons, and
organisers, vendor admins and the super admin see their reach. On the
backend's Round 5 (`2026-12-26-2114-ticket-18-analytics.md`, merged into
backend `dev` as 9b99df2).

## Branch

`feat/ticket-18-analytics-frontend`, from `dev` (1eef3cd, Round 4 merged, up
to date with `origin/dev`), in the worktree `eventgenie-front/tmp/t18e`.

## Status

Approved by Levy (2026-12-27), every decision below confirmed. Then
committed and merged into `dev`.

## Brief

As given (2026-12-26), in short.

**Decided by Levy:** the point is to show organisers and vendors the value
of being listed: how often they were seen, viewed and clicked. Counts only,
never who. Ticket 26 (the organisation dashboard) will reuse these pieces,
so they are reusable components.

**Build:** (1) beacons exactly per Round 5's table: `POST /public/v1/track`
with `fetch` and keepalive, fire-and-forget, failures ignored and never
shown or logged; one view per page load; clicks on "Visit their website"
and on register and ticket links; never appearances, share-link opens or
in-app profile views (the server counts those); no cookies or storage;
nothing during the prerender build or while the feature is off. (2) A
shared Reach component: totals (appearances, views, website, register and
ticket clicks), a daily chart, a split by source in plain words, and a
range picker (last 7, 30, 90 days; default 30) in SAST days. (3) A Reach
tab in Manage event for tenant admins and event admins on their events,
with the empty state "No views yet. Turn on Show on e-velope's website and
share your link to get seen." and the switch's current state. (4) A Reach
section in the vendor portal and on the organisation's vendor page, for
tenant admins and that vendor's vendor admins; its empty state points to
the vendor page settings and being listed. (5) A super admin Analytics page:
totals across organisations, top events and vendors, the paged
organisations list linking into each one's numbers. (6) "Counts only. We
never record who visited." under every Reach view; nothing suggests
billing. (7) No Reach calls for roles that can't see them (no 403s on
load); a 404 on someone else's item shows the usual not-found state.

**Rules:** existing components and shared wording; 44px tap targets on
touch, visible focus; the chart has a text alternative (totals and a table
toggle); 360, 390 and 1280px with no sideways scrolling and no console
errors. **Tests:** revert-and-fail per item and role; full suite, 0
failures, on mains power and kept awake; the build and both typechecks; a
real run against a local backend on dev's code with a test `.env` and a
local publishable key.

## Audit summary

- **Round 5's table fits the pages as they are.** The event public page is
  the registration page (`/register?token=`); a paid event shows the ticket
  panel there. Its subject is the share token, as Round 5 says. There is no
  separate "Get tickets" link: the panel's **Continue** is the ticket click
  and the form's **Register** the register click.
- `/v/:name` has two website links (the hero's "Visit their website" and
  the contact block's address); both count. On `redirectTo` (an old name)
  the page redirects before it shows, so nothing is sent there.
- The website profile (`/vendors/:id`) has the header button and the
  contact link; the card's choice ("Visit their website" or "View on
  e-velope") is used by Find vendors and the home section, from one
  component (`vendor-choice.ts`), so one change covers both.
- The in-app discovery profile shows the website through
  `app-vendor-website-link`; it gains a `visited` output.
- Manage event's tabs: Guests, Updates, Tickets (with ticketing), Memories
  (or the locked Memories with its Upgrade badge). An archived event shows
  only Memories.
- The organisation's vendor page and the vendor portal are one component
  (`VendorSpaceDetail`); one Reach section serves both.
- The super admin console has a nav config, `ConsolePager` and
  `HiddenFromTenants`; `/admin/**` is already noindex in `firebase.json`.
- No chart library in the app. The chart is a small HTML one (no new
  dependency).
- The test setup fails any test that reaches the network, `fetch`
  included, so the beacon's transport is an injection token.

## Decisions

- 2026-12-26 (Claude, within the brief): a click is sent once per page
  while it stays open (`BeaconOnce`); a second press of Register or of a
  website link sends nothing. The server drops repeats for 10 minutes too.
- 2026-12-26 (Claude): a beacon made before the feature flags have loaded
  waits for them (at most 20 wait), then goes or is dropped. The beacon
  never loads the flags itself. A failed flag load counts as off.
- 2026-12-26 (Claude): the beacon sends the publishable key (`X-Api-Key`),
  `credentials: 'omit'`, and keeps nothing in storage.
- 2026-12-26 (Claude): no Reach tab on an archived event (its bar shows
  only Memories). The vendor Reach section stays on an archived vendor.
- 2026-12-26 (Claude): a "Views, Appearances, Clicks" picker sets what the
  chart and the source split show (views first). Totals always show all.
- 2026-12-26 (Claude): the super admin's top lists show each item's line
  ("1 view · 1 click · 2 appearances") rather than a ranked figure. The
  organisation filter is `?tenantId=` (the name from its row, else "This
  organisation"). Analytics is a top-level console entry after Vendors.
- 2026-12-26 (Claude): with five tabs on a phone, the Manage event tab bar
  shares its width evenly with smaller side padding (13px text under 420px),
  and the locked Memories tab's Upgrade badge is visually hidden there (kept
  for screen readers; the dimmed tab still opens the upgrade dialog).
- 2026-12-26 (Claude): the signed-in app has no dark theme, so Reach is
  light there. Its stylesheet carries a validated dark colour for the bars
  (`#7B90FA` on `#191C27`) for when Ticket 26 puts it on a dark surface.

## Changes

New, in `eventgenie-front/src/app/`:

- `core/models/analytics.model.ts`: the types, the shared wording
  (`REACH_PRIVACY_NOTE`, source and measure labels), the 7/30/90-day ranges
  and SAST days (`Africa/Johannesburg`), and day labels.
- `core/services/analytics-beacon.service.ts`: `AnalyticsBeaconService`
  (browser only, behind `publicWebsite`, `fetch` with keepalive, failures
  ignored), `BEACON_TRANSPORT`, `BeaconOnce`; `analytics-beacon.testing.ts`
  (`recordBeacons()`, `NO_BEACONS`) for specs.
- `core/services/analytics.service.ts`: the reads (`subject`, `summary`,
  `admin`), every missing count read as 0.
- `shared/components/reach/`: `ReachPanel` (loads one event or vendor, with
  loading, error and not-found states and a projected `[reachEmpty]`),
  `ReachView` (presentational, for Ticket 26), `ReachTotals`, `ReachNote`,
  `ReachDailyChart` (columns, hover and arrow-key tooltip, a spoken summary,
  "Show as a table"), `ReachSources`, `ReachRangePicker`,
  `ReachMeasurePicker`, `reach.css`.
- `features/events/manage-event/reach-tab/reach-tab.ts`: the Reach tab and
  its empty state.
- `features/admin/analytics/`: the Analytics page and the per-item page
  (`/admin/analytics/events/:id`, `/vendors/:id`).

Changed:

- Beacons: `register-page.ts` (view on load, Register), `ticket-panel.ts`
  (Continue), `vendor-public-page.ts/.html` (view, both website links),
  `website-vendor-page.ts/.html` (view, both website links),
  `vendor-choice.ts` (the card's "Visit their website"),
  `vendor-website-link.ts` (`visited`) and `public-profile.ts/.html`
  (in-app "Visit website", source `APP_DISCOVERY`).
- Event: `events.routes.ts` (`reach`, behind `featureGuard` for
  `publicWebsite`), `manage-event.ts/.html` (the tab, last, while
  `publicWebsite` is visible), `manage-event.css` (the phone tab bar).
- Vendor: `vendor-space-detail.ts/.html/.css` (the Reach section for
  tenant admins and the vendor's own vendor admins, with the empty state and
  "Go to Public page").
- Super admin: `admin.routes.ts`, `admin-nav.config.ts`.
- Specs: `website.testing.ts` records beacons; `find-vendors-page.spec.ts`
  and `website-vendor-page.spec.ts` gain beacon tests; `ticketing-off`,
  `order-page` and `guest-capacity` specs provide `NO_BEACONS`;
  `manage-event.archived.spec.ts` expects the Reach tab in the list.
- New specs: `analytics-beacon.service.spec.ts`, `analytics.service.spec.ts`,
  `reach-panel.spec.ts`, `analytics-beacons.spec.ts`,
  `manage-event.reach.spec.ts`, `vendor-space-detail.reach.spec.ts`,
  `admin-analytics.spec.ts`.

## Tests

- **Revert-and-fail**, 30 mutations, each run against its specs with the
  files restored afterwards (all restored, checked byte for byte): 29
  caught. Beacon: keepalive, no cookies, the key header, off while
  `publicWebsite` is off, nothing outside the browser (prerender), waiting
  for the flags, failures ignored, once per page. Pages: the event page's
  view, Register and Continue; `/v/`'s view and website link; the website
  profile's view and website link; the card choice's website link; the
  in-app profile's website link. Reads: the organisation filter. Reach: the
  privacy note, 30 days by default, SAST days, the singular source noun, a
  404 as not-found. Event: the tab only with the feature, the route's
  feature guard, the empty-state wording. Vendor: only with the feature,
  the empty-state wording (first survived: its spec compared against the
  constant itself; now pinned to the brief's words). Super admin: the nav
  entry. **One equivalent mutation:** dropping the membership half of
  `canSeeReach` changes nothing, because the page already refuses a vendor
  admin who isn't a member ("You don't have access to this vendor.")
  before anything shows. The guard stays, like its siblings `canManagePage`
  and `canEdit`. The pass ran under keep-awake on mains power, but the
  laptop went into Modern Standby when its lid closed (23:33 to 08:13), so
  it paused overnight. Its results stand.
- **The phone tab bar**, revert-and-fail in the real run: with dev's
  `manage-event.css` the layout check fails at 360 and 390px (the locked
  Memories tab's label clipped, "Memorie Upgrade"); with this round's it
  passes.
- **Full suite** (27 Dec, 08:26 to 08:28, mains power, kept awake): 415
  files, 4,282 tests, 0 failures.
- **Build** (production) clean, no warnings, 7 routes prerendered;
  `tsc -p tsconfig.app.json` and `tsc -p tsconfig.spec.json` clean.
- **Real run** against a local backend on dev's code (9b99df2, scratch
  database, a test `.env` with no real keys, a local publishable key for
  the two local origins), in Chrome with an ordinary user agent:
  - beacons, each one 204 with the key and no cookie: the Gala page's view
    and Register (pressed twice, sent once), the Jazz Night page's view and
    Continue, `/v/acme-sound`'s view and website link, a website profile's
    view and "Visit their website", a Find vendors card's "Visit their
    website" (no view), and an in-app discovery profile's "Visit website"
    (`APP_DISCOVERY`; no beacon on load, as the server counts that view). A
    reload's repeat view was dropped by the server, as designed;
  - after the 5-second flush, the counts in the database matched, and each
    Reach view showed them: the tenant admin's Gala, Jazz Night, Sound &
    Light and Decor (the in-app click under "Vendor discovery in the app");
    "Last 7 days" asked for 7 SAST days; the table toggle showed 30 rows;
  - empty states: Board Dinner (with "Show on e-velope's website is off for
    this event.") and Empty Co (hidden; "Go to Public page");
  - the event admin saw their Gala; another event showed the usual "Event
    not found" with no Reach call and no 403 (the API gives 404). The vendor
    admin saw Sound & Light in the portal; another vendor showed "Vendor not
    found" with no Reach call and no 403;
  - the super admin's Analytics showed the totals, top events and vendors,
    and both organisations; an organisation link filtered by `tenantId`;
    the per-item pages showed an event's numbers and an empty vendor;
  - with the backend stopped, a website click's beacon failed with no
    exception, no console message and no change on the page (only Chrome's
    own network log line for the refused connection);
  - layout at 360, 390 and 1280px on every Reach view: no sideways scroll,
    tap targets of 44px or more on touch, no console errors. The run found
    two layout faults, both fixed: the five-tab phone bar (above) and no
    gap between the totals and the measure picker. It also found the source
    split saying "1 views" to screen readers, now "1 view", with a spec.

## Open items / next

- Ticket 26 (the organisation dashboard) can use `ReachView` with
  `AnalyticsService.summary()`.
- `/summary` is not used yet in this round.
