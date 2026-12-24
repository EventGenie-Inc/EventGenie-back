# Ticket 21, the vendor public page, Round 2 frontend: the vendor's website page, its settings, the API keys screen

## Ticket and round

Ticket 21 (the vendor public page), Round 2 (frontend), on top of the
backend's Round 1 (`feat/ticket-21-vendor-page`, merged into backend dev at
b6268ab, `docs/changelog/2026-12-24-1235-ticket-21-vendor-page.md`). Also
brings forward ticket 18 Round 3's super admin API keys screen, because the
page reads through the public API (backend
`2026-12-23-2035-ticket-18-foundations.md` and
`2026-12-23-2250-ticket-18-public-reads.md`).

## Branch

`feat/ticket-21-vendor-page-frontend` (evelope-front), from `dev` at
ff1e41d (up to date with `origin/dev`, ticket 16 Round 12 merged), worked in
the worktree `eventgenie-front/tmp/t21`. Started 24 Dec, 16:06 SAST.

## Status

Done. Built and checked in Round 2 (not committed then: "Don't commit").
Approved by Levy on 24 Dec with one change, decision 17 (live vendor pages
open to search engines), made and tested here; then committed and merged
into dev, with the backend docs. Every item has its tests and
revert-and-fail mutations. The build, both typechecks and the full suite
are clean. A real run against a local backend on backend dev's code (a
test `.env` with no real keys, a scratch database) passed and was cleaned
up. Docs synced to backend `docs/ticket-21-vendor-page-frontend`
(worktree, from backend dev).

## Brief

As given (2026-12-24). Read the backend changelogs (ticket-21-vendor-page,
ticket-18-foundations, ticket-18-public-reads), especially their frontend
notes; audit how the frontend would hold a publishable key per environment,
how public pages without sign-in are routed, the vendor page and portal, the
tier editors, the super admin menu, and the shared gallery, lightbox and
hours components; stop and report if anything doesn't fit.

1. The public page at `/v/:name`, no sign-in and no sidebar or top bar,
   reading `GET /public/v1/vendor-pages/:name` with the environment's
   publishable key in `X-Api-Key`: the vendor (lay out the page),
   `{ redirectTo }` (replace the URL with the current name), 404 (only
   "This site is currently unavailable." on a clean page). Laid out as a
   website (Levy: "so we can pass it off as a website"), beautiful on
   phones: a hero with the cover, name and area; About; Services with hours
   and products as gallery cards (cover and count) opening the shared
   lightbox; Contact (only what the vendor opted in to); "Visit website";
   a small "Made with e-velope" footer linking to e-velope.co.za. The page
   title and description set in the browser for real visitors.
2. Vendor page settings on the vendor's page in the app and in the vendor
   portal (`GET`/`PUT /api/vendors/:id/page`, the slug check): a "Public
   page" switch, disabled with the upgrade prompt when `planAllows` is
   false; the page name with a live check ("platinum-visuals is available"
   or the reason), showing the full link; "Copy link" (copies `shareUrl`,
   confirms) and "Open page" (new tab); when on but not live, a short
   reason ("Your page is switched on but not showing because…"). Error
   codes as the server words them. Tenant admins and the vendor's own
   vendor admins see it; others don't.
3. Tier and custom-tier editors: a "Vendor public page" switch
   (`vendorPublicPage`), with the existing patterns and hints.
4. Super admin API keys screen (ticket 18 Round 3), in the admin menu:
   create (name, kind (Publishable only for now), allowed origins one per
   line, the per-key limit, default 10,000/minute); the full key shown once
   in a copy box with "You won't see this again"; the list (name, prefix,
   origins, limit, created, last used, revoked); Revoke after a
   confirmation; the server's validation messages as sent.
5. The publishable key per environment, documented here (below).

Rules: existing components and shared wording; 44px tap targets, visible
focus; the public page fast (lazy pictures, the cover early) and at 360,
390 and 1280px with no sideways scrolling and no console errors. Tests:
revert-and-fail for each item; the full suite with 0 failures on mains
power, kept awake; build and spec typecheck clean; a real run against a
local backend (create a key; turn a page on and rename it; open the new and
old names; switch the plan off and see the unavailable page). Backend sync
as usual. Don't commit.

**Follow-up, 24 Dec.** Levy approved Round 2 with one change to decision 1:
live vendor pages should be findable by search engines. Remove the blanket
noindex for `/v/**` in `firebase.json`. Instead, the page sets `<meta
name="robots" content="noindex">` only while showing "This site is
currently unavailable." (and on errors), and `index,follow` with a
canonical link to `https://www.e-velope.co.za/v/<current name>` when the
vendor shows. The share host stays noindex. Revert-and-fail tests for both
states, the related specs and the full suite (mains power, kept awake), the
changelog and its backend copy updated (cmp and SHA-256); then commit and
merge both.

## Audit summary

- **The backend contract** (the three changelogs' frontend notes):
  - `GET /public/v1/vendor-pages/:slug` answers `{ slug, url, vendor }`
    (the public profile, `vendorServices` with products and their
    `images`/`coverImageUrl`, contact fields only when opted in, the area
    only), `{ redirectTo }` for an earlier name, or 404
    `VENDOR_PAGE_UNAVAILABLE` "This site is currently unavailable." for
    every other case (a plain 404 "Route not found" while `publicWebsite`
    is off). Answers are cached for 60 seconds and may be up to about 2
    minutes old.
  - `/public/v1` needs `X-Api-Key` (a publishable key, `evl_pk_` and 43
    characters), sent from an Origin in the key's allowed origins and in
    the backend's `FRONTEND_BASE_URL`/`ALLOWED_ORIGINS`; 60 requests a
    minute per visitor and the key's own limit. Publishable keys are public
    by design: they ship in the website's JavaScript.
  - `GET`/`PUT /api/vendors/:id/page` → `{ enabled, slug, suggestedSlug,
    shareUrl, planAllows, live }`; `GET …/page/slug-check?slug=` →
    `{ slug, available, reason, message }`; refusals 403
    `VENDOR_PAGE_NOT_ON_PLAN`, 422 `VENDOR_PAGE_SLUG_INVALID`/`_RESERVED`/
    `VENDOR_PAGE_INVALID`, 409 `VENDOR_PAGE_SLUG_TAKEN`, each with its
    message. Switching off is always allowed. For tenant admins, the
    space's own vendor admins and super admins.
  - `planSettings.vendorPublicPage` on `/me` (left out while
    `publicWebsite` is off); the tiers' `vendorPublicPage` on the standard
    and custom tier routes.
  - `GET`/`POST /api/admin/api-keys`, `POST /:id/revoke` (and `PATCH /:id`,
    not used here); the create answers the full key once (`data.key`);
    the `API_KEY_*` codes with their messages. The admin routes sign the
    caller in before checking `publicWebsite`, which lets a super admin
    through while it is off; the public routes have no one signed in and
    answer 404 while it is off.
- **A publishable key per environment:** the environments are file
  replacements (`angular.json`: `environment.ts` production,
  `environment.staging.ts`, `environment.development.ts`, which `ng serve`
  uses); none had a key setting.
- **Public pages without sign-in** are routes outside the shells in
  `app.routes.ts` (register, rsvp, the short links), with
  `NOINDEX_ROUTE_DATA` where they are reached by a link; `firebase.json`'s
  production target lists those paths by hand for `X-Robots-Tag`
  (`crawl-files.spec` checks it from the routes); pages that must not wait
  for the feature flags are in `PAGES_NOT_WAITING_FOR_FLAGS`.
- **The vendor page and the portal** are one component,
  `VendorSpaceDetail` (`/vendor-space/:id` and `/vendor-portal/:id`), which
  already knows a tenant admin, a vendor admin and whether they are among
  the space's members.
- **The tier editors** (`subscription-tiers`, `custom-tiers`) list their
  capability switches in one array each, with a `feature` marker for the
  "Hidden from organisations" badge (the `eventCalendarEnabled` pattern).
- **The super admin menu** is `admin-nav.config.ts`; its spec requires
  every admin route in the menu, and no entry there is flag-gated (a super
  admin sees every page).
- **Shared pieces:** `app-product-cover` (cover and count),
  `app-media-lightbox` with `galleryItems`, `app-service-hours`,
  `normalizePublicProfile` (the profile's `vendorServices` as `services`),
  `vendorWebsiteHref`, `VISIT_WEBSITE_LABEL`, `vendorPrice`,
  `cloudinaryFullUrl`, `app-toggle` (44px), `app-see-plans`,
  `app-confirm-modal`.
- **Nothing blocked the work.** Two notes:
  - The frontend has none of ticket 18's own pieces yet (the events'
    website switch, the tier switches `publicEventsOnWebsite` and
    `publicVendorListing`). They are outside this brief. `publicWebsite`
    is added as a `FeatureName` here, because the new tier switch and the
    settings need it.
  - The app has no body margin reset, so every page keeps the browser's
    8px margin. The public page sets it aside for itself (decision 12); the
    rest of the app is unchanged.

## Decisions

1. **`/v/:name` is kept out of search engines for now** (`noindex` on the
   route and `X-Robots-Tag` in `firebase.json`'s production target), as
   the share host's `/v/` page and the backend's "kept out of search
   engines for now" are. Levy to confirm if vendor pages should be found by
   search engines later. **Replaced by decision 17** (Levy, 24 Dec: they
   should).
2. **No key configured, no request:** with `publicApiKey` empty the page
   reads as unavailable without asking (the 401 it would get says nothing
   to a visitor).
3. **Any other refusal offers Try again** ("We couldn't open this page just
   now. Check your connection and try again."): a refused key, a rate
   limit or no connection is not the vendor being unavailable. A 404 never
   offers it (the backend's note: no retry prompt).
4. **The tab title is the vendor's name alone**; the description is the
   vendor's description on one line, cut at a word under 160 characters
   with "…", else "<name> on e-velope" (as the share host words its
   preview).
5. **Fast:** a preconnect to the picture host when the page starts; the
   cover is the only eager picture (`fetchpriority="high"`, a `srcset` of
   640/1280/1920 from Cloudinary); every product picture is lazy (the
   shared card).
6. **Contact is a button that scrolls to the Contact section** and moves
   focus to its heading, not a `#contact` link: with `<base href="/">` a
   fragment link would lead to the home page.
7. **The settings card is offered only while `/me` carries
   `vendorPublicPage`** (so nothing is shown or asked while `publicWebsite`
   is off); a 404 on its read hides it too.
8. **Switching on sends the name typed**, when the check said it is free;
   otherwise the server's own suggestion is taken. A rename is its own
   "Save name", after the check, with "The old link keeps working and
   leads to the new name. No one else can use the old name."
9. **The links start from `shareUrl`'s host** (the share host) once there
   is one; before the first name is saved, from the app's own address
   (which serves `/v/<name>` too).
10. **The reason a switched-on page isn't showing is worded on the
    client**, from what the screen knows, in the public rule's order: the
    plan, the marketplace, the vendor hidden, else the account. The server's
    `live` decides whether it is said at all. When the plan is the reason,
    it is said once, in the plan's note (with the upgrade prompt), not in a
    second line.
11. **The full link under the name shows a new name only**; the saved one
    is in the share block with Copy link and Open page.
12. **The public page reaches the window's edges:** it sets the body's
    margin to 0 while it shows and gives it back when it goes. The hero's
    text keeps to the sections' column, so the name lines up with About,
    Services and Contact at every width (20px from the edge at 360 and
    390, 36px at 800, 156px at 1280).
13. **The tier switch's hint:** "A vendor's own small website at
    go.e-velope.co.za/v/<name>. Needs the vendor marketplace too." (the
    public rule needs both).
14. **API Keys sits under System** in the admin menu, after Audit Log, and
    like every admin entry it isn't flag-gated.
15. **The rate limit is sent as typed when it isn't a whole number**
    (commas and spaces removed first), so the server's own
    `API_KEY_RATE_LIMIT_INVALID` message names the problem; allowed origins
    are sent one per line, trimmed, blanks dropped, otherwise as typed (the
    server checks them).
16. **The new key is shown until "I've copied it"**, then gone for good
    (the list keeps its prefix only). Editing a key (`PATCH`) isn't part
    of this brief and isn't built.
17. **24 Dec, Levy (replaces decision 1): live vendor pages are open to
    search engines.** Production sends no noindex header on `/v` or
    `/v/**`, and the route has no noindex data. The page says `<meta
    name="robots" content="noindex">` only while it shows "This site is
    currently unavailable." or a failure (Try again), and `index,follow`
    with a canonical link to `https://www.e-velope.co.za/v/<current name>`
    while the vendor shows. The share host (`go.e-velope.co.za/v/<name>`)
    stays noindex.
18. **How the page keeps to decision 17** (24 Dec, my calls):
    - The canonical link is the app's one (`#eg-canonical`, through
      `seo-tags.ts`'s `setCanonicalLink` and `removeCanonicalLink`), at
      `SITE_URL` with the name the server gives (`slug`), never the share
      link (`url`). While the page loads it says neither tag.
    - The app clears the robots tag and the canonical link after every
      navigation (`robots-meta.ts`, `seo-tags.ts`), so the page says its
      own again after each one. With no key it knows "unavailable" before
      its first navigation has finished, so this matters from the start.
    - `/v` is listed in `DYNAMIC_PUBLIC_PATHS` (`public-pages.ts`): public
      pages built from the API. `crawl-files.spec` no longer asks for a
      noindex header on them, and checks there is none. They are not in
      the sitemap (not asked; see Open items).
    - Production serves `/v/<name>` from `index.csr.html` (the `**`
      rewrite), which has no robots tag or canonical link of its own
      (checked in the build), so the first HTML a crawler reads says
      nothing either way until the page runs.

## Changes

### 1. The public page

- New `features/public/vendor-page/vendor-public-page.ts/.html/.css`
  (`VendorPublicPage`): loading, the page, unavailable, failed (Try
  again); `{ redirectTo }` navigates to `/v/<current>` with `replaceUrl`;
  the hero (cover, area with a pin, the name, "Verified on e-velope",
  Visit website, Contact), About (line breaks kept), Services (From price,
  `app-service-hours`, `app-product-cover` cards opening
  `app-media-lightbox`), Contact (only the opted-in email, phone and
  website; hidden with none), "Made with e-velope"; title and
  description; the cover early; edge to edge, the hero's text in the
  sections' column; breakpoint at 720px; 48px buttons with focus rings.
- New `core/models/vendor-page.model.ts` and
  `core/services/vendor-page.service.ts` (`getPublicPage` with `X-Api-Key`
  and `SKIP_AUTH_HEADERS`, the three answers; `getSettings`,
  `updateSettings`, `checkSlug`).
- `vendor.service.ts`: `normalizePublicProfile` exported.
- `app.routes.ts`: `v/:name` (lazy, outside the shells, no noindex data;
  decision 17). `firebase.json` is unchanged: production sends `/v` no
  noindex header. `feature-flags.service.ts`: `'v'` doesn't wait for the
  flags, `publicWebsite` a `FeatureName` (and in `ALL_FEATURES_ON` for
  specs).
- What search engines are told (decision 17): the page's
  `tellSearchEngines` (`VENDOR_PAGE_ROBOTS`); `public-pages.ts`'s
  `DYNAMIC_PUBLIC_PATHS`; `seo-tags.ts`'s canonical link helpers, now
  exported and used by `provideSeoTags` too.
- `environment.ts`, `environment.staging.ts`,
  `environment.development.ts`: `publicApiKey: ''` with its comment.

### 2. Vendor page settings

- New `features/vendor-space/vendor-page-settings/vendor-page-settings.ts/
  .html/.css` (`app-vendor-page-settings`): the switch, the plan note with
  `app-see-plans`, the name with the debounced check (400ms; only the
  answer for what is typed now counts), the link preview, the rename note,
  Save name, the share link with Copy link and Open page, the not-live
  reason, "Changes can take up to 2 minutes to show on the page.".
- `vendor-space-detail.ts/.html`: the card above Services when
  `canManagePage()` (a tenant admin, or a vendor admin among the space's
  members; not on an archived vendor). The portal gets it through the same
  component.
- `tenant.model.ts`, `plan-settings.util.ts`: `vendorPublicPage`.

### 3. Tier editors

- `subscription-tier.model.ts`: `vendorPublicPage` on the tier and its
  update; `VENDOR_PUBLIC_PAGE_LABEL`, `VENDOR_PUBLIC_PAGE_HINT`.
  `custom-tier.model.ts`: `vendorPublicPage` in the switches.
- `subscription-tiers.ts/.html/.css` and `custom-tiers.ts/.html/.css`: the
  switch (marked "Hidden from organisations" while `publicWebsite` is
  off), read on open, sent on save, with its hint under it (switches can
  now carry a hint).

### 4. API keys

- New `core/models/api-key.model.ts`, `core/services/api-keys.service.ts`
  (`list`, `create`, `revoke`) and `features/admin/api-keys/api-keys.ts/
  .html/.css`; `admin.routes.ts` (`api-keys`) and `admin-nav.config.ts`
  (System › API Keys).

### 5. Specs changed to match

- `custom-tiers.spec.ts`, `custom-tiers.seat-drop.spec.ts`,
  `custom-tiers.ticket-14.spec.ts`: `vendorPublicPage: false` in their
  fixtures; `subscription-tiers.spec.ts`, `custom-tiers.spec.ts`: the
  switch lists end with "Vendor public page".
- `crawl-files.spec.ts` (decision 17): the public pages built from the API
  are not counted as private paths; a new test that production sends
  them no noindex header; `/v/<name>` among the paths robots.txt lets
  through.

## The publishable key, per environment

The website reads the public page with a **publishable** key, which is
public by design (it ships in the website's JavaScript; the backend only
accepts it from its allowed origins, within its limits). Each environment's
key is made **in that environment's own admin** (Admin › System › API Keys,
signed in as a super admin, against that environment's backend), and goes
into that environment's file as `publicApiKey`:

| Environment | File | Backend (`apiUrl`) | Allowed origins for its key |
|---|---|---|---|
| Production | `src/environments/environment.ts` | `https://prod.api.e-velope.co.za` | `https://www.e-velope.co.za` |
| Staging | `src/environments/environment.staging.ts` | `https://e-velope-staging.onrender.com` | `https://staging.e-velope.co.za` |
| Development | `src/environments/environment.development.ts` (also `ng serve`) | `https://dev.api.e-velope.co.za` | `https://dev.e-velope.co.za` and `http://localhost:4200` |

- Origins are exact: `https://` (or `http://` for localhost), the host and
  any port, no path and no trailing slash, one per line. Production needs
  `www` only: the apex and `evelope` domains redirect to it.
- Each origin must also be one the backend accepts: its
  `FRONTEND_BASE_URL` or `ALLOWED_ORIGINS` on that server.
- The default limit, 10,000 requests a minute for the whole website, is
  enough; each visitor is held to 60 a minute anyway.
- Until a key is in the file, `/v/<name>` reads "This site is currently
  unavailable." in that environment and asks nothing.
- The backend's `publicWebsite` must be on there too. Production keeps it
  off until ticket 18 launches (backend ticket 21 changelog), and staging
  runs production's flags, so the page reads unavailable there until it is
  switched on, key or not. A super admin can make the key before then: the
  admin routes let a super admin through while it is off.
- The backend needs ticket 18's and 21's code first: backend `main`
  (191b64c today) has neither, so on production the API Keys page would
  show the server's "Route not found" until they are deployed.
- A key that leaks can be revoked on the same screen; make a new one and
  replace it in the file (the old one stops working at once).

## Tests

- **New specs** (5 files, 59 tests):
  - `public/vendor-page/vendor-public-page.spec.ts` (26): the key in
    `X-Api-Key` and no session headers (also while signed in, through the
    app's own interceptors); the website's layout (the hero with the cover
    loaded first, name and area; About; Services with hours and gallery
    cards; Contact; Visit website; the footer); no body margin while it
    shows, given back after; a product card opening the shared lightbox;
    only the opted-in contact details, no Visit website without one, no
    Contact section with none; the tab title and description, cut at a
    word under 160 or "<name> on e-velope"; `{ redirectTo }` replacing the
    URL and loading the current name; a 404, and the feature-off 404,
    showing only the sentence; a refused key or no connection offering
    Try again (no session ended); no key configured asking nothing; the
    route public, outside every shell, with no noindex data; not waiting
    for the flags; every environment file holding the key setting. And
    what search engines are told (decision 17; 9 tests, 8 of them with the
    app's own route and app-wide tags): neither tag while it loads;
    `index,follow` and one canonical link to www's `/v/<name>`, not the
    share link, with the current name after a move and the server's
    spelling of it; `noindex` and no canonical link while unavailable, on
    a failure, and at once with no key (outlasting the clean-up after the
    navigation); Try again saying nothing while it asks; leaving for a
    noindex page and for any other; and on its own, a live page followed
    by an unavailable one.
  - `vendor-space/vendor-page-settings/vendor-page-settings.spec.ts` (15):
    hidden while `/me` has no `vendorPublicPage`, and on a 404; disabled
    with the upgrade prompt off the plan; switched on while the plan
    lapsed: one note saying why, off still allowed; the full link under
    the name for a new name only; the suggestion prefilled, checked and
    sent on switching on; the live check debounced, in the server's
    words; a rename (its note, `PUT { slug }`, the new link); refusals as
    sent with the switch put back, a 409 taken on save; Copy link copying
    `shareUrl` and confirming, Open page in a new tab; the not-live reason,
    and none while live or off; the reasons in order; another vendor not
    keeping the last one's settings.
  - `admin/api-keys/api-keys.spec.ts` (8): in the menu under System; the
    list's fields; making a key (name, kind, origins one per line exactly
    as typed, the limit) and the full key once with the warning; Copy key;
    the server's validation message as sent, with what was typed kept;
    Revoke asking first, Cancel sending nothing; a refused revoke in the
    dialog; origins and the limit as sent.
  - `vendor-space/vendor-space-detail/vendor-space-detail.ticket-21.spec.ts`
    (6): a tenant admin and the vendor's own vendor admin (the portal) see
    the settings; a vendor admin not linked to the vendor, an event admin,
    an archived vendor and a server without the setting don't.
  - `admin/tier-editors.ticket-21.spec.ts` (4): both editors' switch:
    listed, opened as saved, sent; its hint and the "Hidden from
    organisations" marker while `publicWebsite` is off; a tier without it
    opening off and sending false; a new custom tier starting off.
- **Changed specs:** the five in "Specs changed to match" above.
- **Revert-and-fail:** 90 mutations, each undoing one piece and running
  its specs: the public page 22 (the environment files' key setting among
  them), the settings and who sees them 30, the tier editors 8, API keys
  13, what search engines are told 17 (decision 17). 89 caught; one can't
  fail by design (below).
  - First pass, 65 (16:32 to 17:10): 62 caught. "No not-live reason"
    didn't compile and was rewritten. "Origins rewritten (a trailing slash
    dropped)" survived: the test now checks the origins exactly as typed.
    "An unlinked vendor admin sees the settings" (`canManagePage`'s
    member check removed) survived and can't fail: the vendor page already
    refuses a vendor admin not linked to it ("You don't have access to this
    vendor."). With both checks removed it is caught.
  - Second pass, 12 (17:14 to 17:23), all caught: the three above (the
    rewritten one, the origins, both member checks removed), the upgrade
    prompt and "a reason shown while live" re-aimed at the reworked code,
    and seven for the changes made after the real run's first look
    (the plan's reason said twice, the plan note not saying why, saying
    "switched on" while off, no warning look, the link preview for the
    saved name, the body margin left in place, the body margin not given
    back).
  - Third pass, 17 (18:02 to 18:11), all caught, for decision 17: the
    noindex route data back on `/v/:name`; production's noindex header
    back on `/v` and `/v/**`; `/v` no longer in `DYNAMIC_PUBLIC_PATHS`; a
    vendor that shows without `index,follow`, without the canonical link,
    or with the share link or the address as typed as the canonical link;
    the unavailable page, and a failure, without `noindex`; the tags not
    said again after the navigation's clean-up; `noindex` while loading;
    the canonical link left in place once the vendor no longer shows; the
    page still saying it after it has gone; `index` for `index,follow`,
    `nofollow` for `noindex`; the canonical link made without its id (a
    second one, never removed); the public pages losing theirs (the shared
    helper unused).
  - All three passes on mains power with the PC and screen kept awake. The
    sources checked identical afterwards: the worktree's hash after the
    first and third passes, and copies taken before the second pass still
    matching byte for byte.
- **Build:** `ng build` (production) clean, no warnings, before and after
  decision 17. The initial bundle is 388.90 kB transferred (388.38 kB
  before decision 17; Round 12: 387.53 kB); the public page is its own
  lazy chunk, 19.5 kB (6.2 kB gzipped; 18.8 kB before decision 17), with
  the shared lightbox, gallery and hours. **Typecheck:** `tsc -p
  tsconfig.spec.json --noEmit` and `tsc -p tsconfig.app.json --noEmit`
  clean, before and after decision 17.
- **Related specs after decision 17** (`vendor-public-page`,
  `crawl-files`, `robots-meta`, `seo-tags`): 4 files, 49 tests, 0
  failures.
- **Full suite** (mains power at start and end, PC and screen kept awake):
  371 files, 3810 tests, 0 failures after decision 17 (18:13 to 18:14);
  before it, 371 files, 3800 tests, 0 failures (dev: 366 files, 3750
  tests, as Round 12 reported).
- **Real run** against a local backend on backend dev's code (b6268ab, a
  detached worktree). Its test `.env` had no real keys: throwaway JWT, RSA,
  Cloudinary, Resend and Paystack values, the auth emulator stand-in,
  `FRONTEND_BASE_URL` and `ALLOWED_ORIGINS` `http://localhost:4300`, no
  `SHARE_BASE_URL`. The data was in a scratch database
  (`evelope_t21front`, the 99 migrations applied), seeded with an
  organisation on Elevate (its tier with the marketplace, the vendor
  public page and the public listing on), a tenant admin, a super admin
  and the vendor Platinum Visuals (Sandton; 2 services with hours, 5
  products with galleries of Cloudinary's demo pictures). The ticket's
  pages were built and served on `localhost:4300` and driven in headless
  Chrome. The pages reached only localhost and Cloudinary's demo
  pictures.
  - **API keys** (the super admin, 1280 and 390): a key with the origin
    `localhost:4300` was refused with the server's message as sent
    ("localhost:4300 isn't a web address, like https://www.e-velope.co.za.")
    and the form kept. The limit showed 10,000. "Website (local run)" with
    `http://localhost:4300`: the full key once, "You won't see this
    again…", Copy key copied it ("Key copied."); after "I've copied it" it
    was gone. A second key, "Old test key", revoked: the dialog first,
    nothing sent until "Revoke key". The list showed the name, prefix,
    kind, origins, limit, created (and by whom), last used ("Never", then
    "24 Dec 2026, 17:19" once the page had been read) and revoked (the
    date, or No). On a phone, API Keys is in the drawer under System, 44px
    tall.
  - **Settings** (the tenant admin, the vendor's page, 1280 and 390): the
    card shown, "Off". A kept name: "That name is kept for e-velope.
    Choose another."; an invalid one: the server's own sentence; then
    "✓ platinum-visuals is available" with the full link. Switching on
    sent `{"enabled":true,"slug":"platinum-visuals"}` and read "On: the
    page is showing.". Copy link copied `shareUrl`
    (`http://localhost:4300/v/platinum-visuals`, the app's own link, as no
    share host was set) with "Link copied." and "Copied!"; Open page opened
    it in a new tab (`noopener`). Renamed to `platinum-visuals-studio`,
    with the note about the old link.
  - **The public page** at 360, 390, 800 and 1280: `GET
    /public/v1/vendor-pages/platinum-visuals-studio` with `X-Api-Key` and
    no session headers; the hero (the cover eager, `fetchpriority` high,
    a `srcset`; every other picture lazy), the name and area; About,
    Services (2, with hours and gallery cards), Contact; Visit website;
    "Made with e-velope" linking to `https://e-velope.co.za/`; no app
    shell; the tab title "Platinum Visuals" and the description; `robots`
    `noindex` (before decision 17, which this run predates: the page now
    says `index,follow` there, with the canonical link; covered by the
    specs, not re-run in a browser). A product card opened the lightbox.
    The name lined up with the section headings and the hero started at
    the window's edge (body
    margin 0). `/v/platinum-visuals`, the old name, was replaced by
    `/v/platinum-visuals-studio` (one history entry; Back skipped the old
    name).
  - **The plan off** (17:17; the super admin's tier editor): the switch
    with its hint, saved with `vendorPublicPage: false` (in the database:
    false, with the marketplace and the public listing still on). The
    settings showed one note, "Your page is switched on but not showing
    because your organisation's plan doesn't include a vendor public
    page." with See plans, and switching off was still allowed. After the
    2-minute cache window (17:20): `/v/platinum-visuals-studio`, the old
    name and an unknown name all showed only "This site is currently
    unavailable." at 390 and 1280.
  - The database afterwards: two keys (Old test key revoked; the website
    key's `lastUsedAt` set), the vendor on as `platinum-visuals-studio`
    with `platinum-visuals` in its history, the tier's `vendorPublicPage`
    false. The plan was then switched back on and the page shot again
    after the hero fix (17:23).
  - Every page: no sideways scrolling, no tap target under 44px in the
    page's content and no console errors. Two exceptions. The desktop
    admin sidebar's entries measure 39px (groups) and 33px (entries), as
    on dev (Open items, with the toast's ×).
    Chrome also logs its own network line for the two refused requests
    (the 422 create, the unavailable page's 404); that is the browser
    reporting the server's answer, not a script error. One check of
    the plan-off settings still looked for the separate not-live line that
    decision 10 merged into the plan note; it was updated and re-run
    (`ui-after1c.log`).
  - Clean-up: the backend, the stand-in and the page server stopped, the
    scratch database dropped, the backend worktree and the frontend
    harness worktree removed. The backend's main checkout was not touched.

## Before and after

In `eventgenie-front/tmp/t21-screenshots/` (not in the repo): `before/`
(dev, ff1e41d) and `after/` (this branch), both against the real run's
local backend and database (headless Chrome), with the driver's logs
(`ui-*.log`) and `after/db-state.json`:

- **The public page at 390 and 1280:** before `before-vpage-390`,
  `before-vpage-1280` (a blank page: dev has no `/v` route, and the
  console shows NG04002 "Cannot match any routes"); after
  `after-vpage-390-top`, `after-vpage-1280-top` (the first screen),
  `after-vpage-390`, `after-vpage-1280` (the whole page),
  `after-vpage-800-top` and `after-vpage-lightbox-390`.
- **The unavailable page:** after `after-unavailable-390`,
  `after-unavailable-1280` (before: the blank page above).
- **The settings:** before `before-vendor-390`, `before-vendor-1280` (the
  vendor's page, no card); after `after-settings-off`,
  `after-settings-available` (the check and the full link),
  `after-settings-on` ("On: the page is showing.", "Copied!"),
  `after-settings-rename` (the note about the old link),
  `after-settings-390` and `after-settings-plan-off` (the one plan note
  with See plans).
- **The API keys screen:** before `before-admin-menu-system` (System
  without API Keys); after `after-api-keys-empty`,
  `after-api-keys-refusal`, `after-api-keys-created` (the key once and the
  warning; a throwaway key from the scratch database, since dropped),
  `after-api-keys-revoke-confirm`, `after-api-keys-list`,
  `after-api-keys-last-used`, `after-api-keys-390`,
  `after-admin-menu-system` and `after-admin-drawer-390`.
- **The tier editor:** before `before-tier-editor` (no switch) and
  `before-admin-menu-tiers`; after `after-tier-editor` (the switch with its
  hint).

## Open items / next

- **For Levy:** the decisions above (decision 1 is replaced by 17).
- **Search engines and vendor pages:** they are not in the sitemap, which
  lists the prerendered pages only, so search engines find them through
  links (a vendor's own site, social media). A sitemap of vendor pages
  would need the backend to list the live ones. Decision 17 is covered by
  the specs and was not re-checked in a browser against a backend.
- **The keys:** make each environment's key and put it in its file (the
  section above). Production and staging also need `publicWebsite` on and
  the backend's ticket 18 and 21 code before `/v/<name>` shows there.
- **Deploy order:** this can merge into dev now (backend dev has both).
  Ahead of the backend elsewhere, nothing breaks: the settings stay hidden
  (`/me` has no `vendorPublicPage`), an older backend ignores the new
  switch on a tier save (both tier updates pick their fields one by one),
  and the API Keys page shows the server's "Route not found".
- **Not built here:** ticket 18's own frontend pieces (the events' website
  switch, the tier switches `publicEventsOnWebsite` and
  `publicVendorListing`); editing a key (`PATCH`). The share host's `/v/`
  page (backend Round 1) wasn't part of the real run: with no
  `SHARE_BASE_URL`, `shareUrl` was the app's own link.
- **Found and not changed:**
  - The desktop admin sidebar's entries are 39px (groups) and 33px
    (entries) tall, under the 44px rule; the phone drawer's are 44px.
  - The toast's × (Dismiss) button is 11×18px.
  - The app keeps the browser's 8px body margin on its other pages.
  - On the unavailable page Chrome logs the API's 404 as a network line
    ("Failed to load resource…"), as it does for every 4xx. The page
    itself logs nothing. Removing it would need the backend to answer an
    unavailable page with a 200 (a contract change), for Levy to decide.
