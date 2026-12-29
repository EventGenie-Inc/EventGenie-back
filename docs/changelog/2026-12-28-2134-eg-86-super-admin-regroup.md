# EG-86, super admin regrouped: areas with a tab per screen (frontend), and two website fixes from ticket 19

## Ticket and round

EG-86: the super admin console regrouped. One round, frontend only: the
menu becomes a short list of areas, each one page with a tab per screen,
and every old address lands on its tab. With it, two website fixes left
over from ticket 19 Round 4b (`2026-12-28-1034-ticket-19-card-polish.md`):
the feature pages' illustration cards on production, and a check of the
production build so that bug can't come back.

## Branch

`feat/eg-86-super-admin-regroup`, from `dev` at d5cd9b2 (EG-84 Round 5
merged, up to date with `origin/dev`), in the worktree
`eventgenie-front/tmp/eg86`. Committed and merged into `dev`.

## Status

Done (approved by Levy, who confirmed every decision below; merged into `dev`).

## Brief

As given by Levy (2026-12-28), in short.

**Decided by Levy:** the super admin has grown too large to use
comfortably. Related screens go under one menu entry, as sub-nav tabs on
one page (his example: custom plans as one area holding the requests,
quotes, prices, custom tiers, invoices and invoice settings). Every
existing screen stays reachable, and old links land on the right tab.

**Read first:** audit every super admin route and menu entry, with each
screen's purpose, and propose the grouping before building (stop and ask
if a screen fits no group); about eight top-level entries or fewer.

**Build:** (1) the areas as top-level entries with icons in the existing
sidebar, the collapsed rail included, no nested dropdowns; (2) each area a
page with a tab per screen, tabs real routes (linked, refreshed, reached
with Back), the first the default, a sideways strip on phones that keeps
the open tab in view; (3) every old route redirects to its tab keeping its
query string, and links in emails and notifications keep working; (4) a
count of things waiting (new requests, processing requests) on its tab
and on its area's menu entry; (5) nothing else about the screens changes;
(6) the eleven feature pages' illustration cards animate on production
(the ticket 19 Round 4b keyframes fix); (7) a check against the
production build that fails if a card's animation has no keyframes.

**Rules:** existing components and wording; 44px tap targets on touch,
visible focus, the keyboard (arrow keys, roving focus, `aria-selected`);
360, 390 and 1280px with no sideways scrolling and no console errors.

**Tests:** revert-and-fail for each item, every old route included; the
full suite on mains power, kept awake; the build, both typechecks and the
new check; a real run as a super admin, and the feature cards on the
production build. Backend sync as usual. Not committed.

## Audit summary

(as reported, 28 Dec)

1. 35 super admin screens: 24 in the menu, 11 below them (an event, an
   organisation, two analytics items, a vendor's services and products, the
   quote builder and a quote, the template editor and its design, the
   starter editor). Three routes were redirects (`/admin`, and the two
   restore request addresses of Ticket 16).
2. The menu had eight entries, four of them dropdowns: Accounts (2),
   Events (4), Plans (10, from subscription tiers to payments) and System
   (4, API keys among them).
3. Every screen fits one of the areas below; none needed a question.
4. Counts already on screen: the dashboard's processing number and the
   Processing requests screen's ("2 are processing."), both the backend's
   `countProcessing`. The Requests screen showed none (its New filter
   lists them).
5. Links from the backend's emails: `/admin/tenants`, `/admin/tenants/:id`,
   `/admin/payments` and `/admin/custom-tier-requests`. The last never had
   a route (the page has been `/admin/custom-plan-requests` since 19 Nov),
   so the request email's "Open requests" landed on the not-found page. No
   in-app notification links to a super admin screen.
6. There is no cross-organisation invoices screen (a custom plan's
   invoices are on its organisation's page and the organiser's billing)
   and no payouts screen, so neither became a tab.
7. The illustration card had the hero card's bug: in the minified
   production CSS its 13 animations named keyframes that didn't exist, so
   no feature page's card moved.

| Area (menu) | Tabs, in order (address) | Old addresses, now redirected |
|---|---|---|
| Dashboard | one screen (`/admin/dashboard`) | `/admin` (as before) |
| Accounts | Organisations (`/admin/accounts/organisations`, and `/:id`), Users (`/admin/accounts/users`) | `/admin/tenants`, `/admin/tenants/:id`, `/admin/users` |
| Events | Events (`/admin/events`, and `/:eventId`), Templates (`/admin/events/templates`), Starter designs (`/admin/events/starter-designs`), Feedback (`/admin/events/feedback`); the editors on their own pages: `/admin/events/templates/:id/edit`, `/admin/events/templates/:id/invitation-design`, `/admin/events/starter-designs/:id/edit` | `/admin/templates`, `/admin/templates/:id/edit`, `/admin/templates/:id/invitation-design`, `/admin/starters`, `/admin/starters/:id/edit`, `/admin/feedback` (`/admin/events` and `/admin/events/:id` unchanged) |
| Vendors | one screen (`/admin/vendors`, its services and products) | unchanged; `/admin/vendor-restore-requests` (and `/:id`) still open it |
| Plans and pricing | Subscription tiers, Event passes, Credit prices (`/admin/plans/…`) | `/admin/subscription-tiers`, `/admin/event-passes`, `/admin/credit-prices` |
| Custom plans | Requests (count: new), Quotes (and `/new`, `/:id`), Prices, Custom tiers, Invoice settings (`/admin/custom-plans/…`) | `/admin/custom-plan-requests`, `/admin/custom-tier-requests` (the email's), `/admin/custom-plan-quotes`, `/new`, `/:id`, `/admin/custom-plan-prices`, `/admin/custom-tiers`, `/admin/custom-plan-billing-settings` |
| Payments | Payments (`/admin/payments`), Processing requests (count: processing; `/admin/payments/processing-requests`) | `/admin/fulfilment-requests` (`/admin/payments` unchanged) |
| Website | Analytics (and its event and vendor items), Get Started Guide, API keys (`/admin/website/…`) | `/admin/analytics`, `/admin/analytics/events/:id`, `/admin/analytics/vendors/:id`, `/admin/get-started-guide`, `/admin/api-keys` |
| System | Audit log, Storage, System health (`/admin/system/audit-log`, `/storage`, `/health`) | `/admin/audit-log`, `/admin/storage`, `/admin/system-health` |

## Decisions

2026-12-28, by Claude within the brief (Levy's are in the brief):

- **Nine areas**, the brief's starting point: Dashboard, Accounts, Events,
  Vendors, Plans and pricing, Custom plans, Payments, Website, System.
  "Accounts" keeps the old heading's name ("Organisations and users"
  doesn't fit the rail).
- **Events holds Templates, Starter designs and Feedback** (every
  event-wide screen). **Event passes is under Plans and pricing**: it is a
  retired plan, read only since Ticket 14 Round 8.
- **No Invoices tab and no payouts tab**: no such super admin screens
  exist, and a new screen is outside this round (open items).
- **The screen an area is named after keeps the area's address**
  (`/admin/events`, `/admin/payments`), so those links didn't move; the
  other tabs are `/admin/<area>/<tab>`. Opening an area opens its first
  tab.
- **The editors open on their own pages, without the tabs**, at Events
  addresses (a template in the event form, its invitation design, a
  starter in the design editor): each asks before leaving unsaved
  changes, and the design editors take the page's whole width.
- **Dashboard and Vendors are areas of one screen**, with no tab strip.
- **A screen's own pages keep its tab selected**: a quote under Quotes, an
  organisation under Organisations, an event under Events, an analytics
  item under Analytics.
- **Tab labels in sentence case** ("Subscription tiers", "API keys"); every
  screen's title and heading as they were.
- **The tabs are the ARIA tabs pattern with manual activation**: Left and
  Right move the focus and wrap, Home and End, Enter or Space opens the
  focused tab, and only the open tab is in the Tab order. Opening a tab
  loads its screen, so moving over tabs with the arrows loads nothing.
- **Old addresses are relative redirects** (`ADMIN_OLD_ADDRESSES`):
  Angular keeps a relative redirect's query string and fragment, and drops
  an absolute one's.
- **The counts**: Custom plans ▸ Requests counts the New requests (`GET
  /api/admin/custom-tier-requests?status=NEW`, the Requests screen's own
  New filter), Payments ▸ Processing requests the processing ones (the
  count of `GET /api/admin/fulfilment-requests/processing`, the dashboard's
  number). An area's menu entry shows its tabs' total. The number is
  hidden from screen readers, which hear words instead ("Custom plans, 3
  new requests" on the collapsed rail, ", 3 new" on the tab). The counts
  are asked when the console opens and again on moving to another area;
  nothing polls. A screen that has just read one hands it over, so a tab
  never disagrees with the screen below it; a count that can't be read
  shows no badge.
- **Two changes, confirmed by Levy:** (a) since Ticket 16 the console
  asked nothing on opening (the restore-request bell was removed); it now
  asks these two counts on opening and on moving to another area. (b) The
  Requests screen never showed a number: its badge is new.
- **The feature cards**: the illustration card's 13 keyframes moved inside
  its `prefers-reduced-motion: no-preference` block, as the hero card's
  did in Round 4b.
- **The check** (`npm run check:keyframes`) reads the built output: each
  component's styles, inlined in the scripts, and the global stylesheets.
  It fails if a card isn't found, has no animation, or names keyframes
  that aren't there; another component's problem is only a warning (there
  are none today). The pipeline runs it after the staging and the
  production build, before deploying.

## Changes

New:

- `features/admin/admin-areas.ts`: the areas and their tabs, the counts'
  words, the open tab of an address (`activeAdminTab`), and the 29 old
  addresses (`ADMIN_OLD_ADDRESSES`).
- `features/admin/admin-area/` (`admin-area-page`): an area's tab strip
  over the open tab's screen.
- `features/admin/services/admin-badges.service.ts`: the two counts.
- `features/admin/testing/admin-addresses.testing.ts`: the routes with
  stand-in screens, for specs.
- `scripts/check-built-keyframes.mjs`, run by `npm run check:keyframes`.
- Specs: `admin-areas.spec.ts`, `admin-area-page.spec.ts`,
  `admin-badges.service.spec.ts`, `tenant-sidebar.areas.spec.ts`,
  `built-keyframes.source.spec.ts`.

Changed:

- `admin.routes.ts`: the areas with their tabs, the editors beside them,
  the old addresses redirected. Titles, guards and data as they were.
- `admin-nav.config.ts`: the menu from the areas, with the counts
  (`adminNavItems`). `admin-shell/`: the counts asked on opening and on
  moving to another area.
- `tenant-shell/tenant-nav.model.ts` and `tenant-sidebar/`: the icons for
  Plans and pricing, Custom plans and Website; one icon template for
  headings and entries; a count on an entry (a badge with its words when
  expanded; on the collapsed rail a number on the icon, the words in the
  link's name and tooltip). A vendor's entry still shows only its avatar.
- The screens that read a count hand it over, and their specs check it:
  the Processing requests list (and an organisation page's list after a
  change), the dashboard, the Requests screen (its New ones on load, one
  fewer when a save takes one out of New, asked again when the list on
  screen is another status's).
- Every link to a moved address (45 of them, in 28 files) and every doc
  comment naming one (14 files) use the new addresses; none of the old
  ones is left outside the redirects.
- `illustration-card.css`: the keyframes inside the motion block; its spec
  and the lifecycle card's check that every keyframes rule is there.
- `package.json` (`check:keyframes`), `bitbucket-pipelines.yml` (the check
  after the staging and production builds).
- Specs pinning an old address or the old menu moved to the new ones.

## Tests and checks

All in the worktree, on mains power (PowerLineStatus Online), the PC and
screen kept awake and the lid open; no Kernel-Power 506 or 507 event in
any run's window.

**The full suite** (`npx ng test --watch=false`), after the last change:

```
 Test Files  453 passed (453)
      Tests  4851 passed (4851)
   Start at  23:53:58
   Duration  81.99s
```

**The production build** (`npx ng build --configuration production`,
after the last source change): "Prerendered 21 static routes.",
"Application bundle generation complete. [58.334 seconds]", no warnings.
Its 241 scripts and stylesheets have the same names (content hashes) as
the build the real run below served. **Both typechecks** (`npx tsc -p tsconfig.app.json --noEmit`,
`npx tsc -p tsconfig.spec.json --noEmit`): clean, after the last change.

**The new check** (`npm run check:keyframes`) on that build:

```
the illustration card (the feature pages) (main-B5ILLV7H.js): 13 animations, each with its keyframes.
the lifecycle card (the home page) (main-B5ILLV7H.js): 21 animations, each with its keyframes.
Checked 250 components' styles in 240 scripts, and 1 global stylesheet (0 keyframes rules) in …\dist\eventgenie-front\browser.
Every animation of the website's cards has its keyframes.
```

(exit 0)

On the same build with dev's `illustration-card.css` (the bug as it is on
production today), it fails and names every missing keyframes rule:

```
the lifecycle card (the home page) (main-5VPTUZLI.js): 21 animations, each with its keyframes.
Checked 250 components' styles in 240 scripts, and 1 global stylesheet (0 keyframes rules) in …\browser.
the illustration card (the feature pages) (main-5VPTUZLI.js): animation "eg-lc-pulse" has no @keyframes eg-lc-pulse
the illustration card (the feature pages) (main-5VPTUZLI.js): animation "eg-lc4-s2" has no @keyframes eg-lc4-s2
… one line for each of the other 11 (eg-lc4-s3 to eg-lc3-on3)
```

(exit 1)

**Revert-and-fail**: 65 mutations, each applied to the source on its own,
its specs run, then the files restored and checked byte for byte
(SHA-256). Every one was caught. Two needed a second go: one mutation was
malformed (it left an `else` with no `if` before it, so the build failed
before any test ran) and was rebuilt; one wasn't caught at first (the
floor at 0 was tested only for a number a screen hands over, not for the
server's answer), so that test now covers both. Both were then caught.
When the check's output was put right ("1 animation", "1 global
stylesheet"), its spec moved with it and the check's 9 mutations were run
again: all caught.

| Item | Mutations | Caught |
|---|---|---|
| 1. The menu: an icon per area, no dropdowns, the collapsed rail | 3 | 3 |
| 2. The area pages: the first tab, tabs as real routes, `aria-selected`, roving focus, the tablist and its panel, a screen's own pages keeping its tab, the arrow keys (wrapping), Home and End, Space, the phone strip keeping the open tab in view (smoothly, not under reduced motion), 44px, the focus ring | 19 | 19 |
| 3. The old addresses: none redirected, each sent to another row's tab, absolute redirects (the query string dropped), the request email's address, a quote's | 5 | 5 |
| 4. The counts: asked on opening and on moving area (not within one, not twice), on the menu and the tabs with their words, the sidebar expanded and collapsed (99+), a vendor's avatar, each screen handing its number over, the service (a failed read, an older answer, a screen's number winning, never below 0) | 23 | 23 |
| 5. Nothing else changes: a title, the editors' guards, the console's guard | 4 | 4 |
| 6. The feature cards: dev's CSS back, a lifecycle keyframe outside the block | 2 | 2 |
| 7. The check: the old bug passing, a card missing, a card with no animation, exiting 0, `animation-name`, a warning failing the check, its counts' wording, the pipeline and the npm script | 9 | 9 |

The old addresses' table in `admin-areas.spec.ts` is written out on its
own (not read from `ADMIN_OLD_ADDRESSES`), so a wrong row fails it; each
of its 29 rows is checked with `?requestId=r1&tenantId=t9#top`.

**A real run** as a super admin, on the production build served as the
www site, the backend from `dev` (5742716) on a scratch database with
requests waiting (3 new custom plan requests, 2 processing, a quote),
Chrome driven over its DevTools protocol: 219 checks, all passed. It
covered:

- the menu: the nine areas in order, each with its icon and address, no
  dropdowns; Custom plans showing 3 ("3 new requests") and Payments 2 ("2
  processing requests"); on the collapsed rail every entry an icon, named
  and tooltipped with its count;
- every area and tab, by the menu and by the tabs: the address, the
  title, the heading, `aria-selected`, the tab order and the panel's
  label; Back, Forward and a refresh; a quote and an organisation keeping
  their tab;
- all 29 old addresses, each with `?from=email#top`, landing on their tab
  with both kept; the five email links as full page loads, the quote
  builder's `?requestId=` among them (it opened from the request);
- the keyboard only: Tab through the menu with a visible focus ring, Enter
  to open, Tab onto the open tab, Right and Left (wrapping), Home, End,
  Space, only the open tab in the Tab order, Tab out to the screen and
  Shift+Tab back; the collapsed rail by Tab;
- 360 and 390px (touch) and 1280px, on every area and tab: no sideways
  scroll, the open tab in view (the strip scrolled to it), tabs 44px or
  taller on touch; on phones the drawer with the nine areas and their
  counts, closing when an area opens;
- the counts after a change: marking a processing request replenished
  (the tab and the menu 1), moving a request to In discussion (2); asked
  again on moving area, not within one; the dashboard's number the
  menu's;
- the eleven feature pages' cards at 1280 and 390px: every animation
  running and moving, none missing, no sideways scroll; the home page's
  lifecycle card too; under reduced motion the cards still. On the build
  with dev's CSS the same pages named their animations and ran none;
- no script error, console error or warning in the whole run.

Screenshots for the review (not committed): `tmp/eg86-shots`.

## Open items

- **Invoices and payouts tabs**: there are no cross-organisation invoices
  or payouts screens for the super admin. Levy has put a super admin
  invoices list across organisations on the backlog; nothing was decided
  about payouts.
- **The editors' old addresses** were checked in the real run with ids that
  don't exist (no templates or starters seeded): the redirect, not the
  editor.
