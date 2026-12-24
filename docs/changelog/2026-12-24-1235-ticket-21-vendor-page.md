# Ticket 21, the vendor public page: Round 1 (backend)

## Ticket and round

Ticket 21: each vendor can have a public page, a small website at
`go.e-velope.co.za/v/<name>`. Round 1, backend: the plan setting, the
space's switch and name with their history, the public read, the share
host's `/v/<name>`, and the signed-in settings routes.

## Branch

`feat/ticket-21-vendor-page`, from `dev` (085959f, up to date with
`origin/dev`; ticket 16 Rounds 11 and 12 merged).

## Status

Done. Approved by Levy (2026-12-24), every decision confirmed; committed on
`feat/ticket-21-vendor-page` and merged into `dev`. The full suite passes
except the 2 known `db-guard` failures; no drift; 41 of 41 revert-and-fail
mutations caught; the migration is applied to the local `evelope_test`
only.

## Brief

As given (2026-12-24), in short. No ticket 21 text exists in the repository
or beside it, so the brief's "Decided by Levy" is the ticket.

**Decided by Levy:** a vendor's public page, laid out as a small website, is
a premium plan setting. Its address uses a readable name (e.g.
`platinum-visuals`), unique across e-velope, suggested from the vendor's name
and editable; old names redirect to the current one. Link previews show the
vendor's cover picture, name and description, and nothing while the page is
unavailable. Switched off, or the organisation's plan no longer including it
(e.g. an unpaid custom plan past its grace), the page says "This site is
currently unavailable." with no vendor details, and comes back as it was once
the plan is restored; nothing is deleted. The page reuses the event links'
share host and pattern: `go.e-velope.co.za/v/<name>` beside `/e/<token>`.

**Audit first** (report, then stop if anything doesn't fit): (1) the share
host end to end; (2) what `/v/<name>` needs there, and whether the app's page
is `www…/v/<name>` while the shared link is `go…/v/<name>`; (3) how plan
settings are added (ticket 18 Round 1) and how the public vendor profile is
built (Round 2, the WEBSITE audience).

**Build:** (4) `vendorPublicPage` per tier and custom tier, on for Elevate,
on `/api/config/plans`; (5) `VendorSpace.publicPageEnabled` and `pageSlug`
with `VendorPageSlugHistory`, set by tenant admins and the space's vendor
admins, audited; (6) `GET /public/v1/vendor-pages/:slug` behind the key
guard, `publicWebsite` and `vendors`, every rule on every read, `{ redirectTo
}` for an old name, 404 `VENDOR_PAGE_UNAVAILABLE` otherwise, ticket 18's
caching; (7) `/v/<name>` on the share host by `/e/`'s code path, `/e/`
unchanged; (8) signed-in routes (get and set, slug check, share URL); (9)
`docs/public-api.md`. Tests revert-and-fail; full suite on mains power, kept
awake; `npm run db:check-drift`; a test `.env` with no real keys.

## Audit summary

1. **The share host, end to end.**
   - **What answers `go.e-velope.co.za`: this backend.** The same Express app
     as the API, on the same Render service. There is no Firebase rewrite,
     Cloud Function, `firebase.json` or `render.yaml` in this repository;
     STEERING "Link previews and share links" records the set-up: a DNS
     `CNAME` from `go` (and `staging.go`, `dev.go`) to the environment's
     Render service, the host added as a Render Custom Domain (Render issues
     its certificate), then `SHARE_BASE_URL` set on that service, last.
   - **Configuration:** `SHARE_BASE_URL`, read only by
     `src/shared/utils/share-url.util.ts` (`shareBaseUrl`): blank means every
     link stays a frontend link; anything but a bare http(s) origin stops the
     app at load (`assertShareUrlConfigValid`, `src/app.ts`).
     `FRONTEND_BASE_URL` (`frontend-url.util.ts`) is where people are sent
     on. Production `https://go.e-velope.co.za`, staging
     `https://staging.go.e-velope.co.za`, dev `https://dev.go.e-velope.co.za`.
   - **The code:** `src/modules/share-preview/` (router, service,
     repository, html, types), mounted at the root in `src/app.ts`
     (`app.use('/', sharePreviewRouter)`, after `/api` and before the 404).
     `GET /r/:code` and `GET /e/:shareToken`. **No bot detection:** every
     caller, person or preview tool, gets the same small HTML page (preview
     tools read tags and run no script). Tags: `<title>`, `description`,
     `og:type` website, `og:site_name` e-velope, `og:title`,
     `og:description`, `og:url` (the link as shared), `og:image` with
     `:secure_url`, `:type`, `:width` 1200, `:height` 630, `:alt`,
     `twitter:card` summary_large_image, `twitter:title`, `:description`,
     `:image`, `:image:alt`, and `robots noindex`. The image: the design's
     card padded, else the cover cropped (only one of ours on Cloudinary),
     else the frontend's `/brand/e-velope-og-image.png`.
   - **The person is sent on** by a `<meta http-equiv="refresh"
     content="0;url=…">`, a nonce'd `location.replace(…)` script and a plain
     link; never an HTTP 3xx. `/e/<token>` goes to
     `<FRONTEND_BASE_URL>/register?token=<token>`.
   - **Unavailable** (unknown, cancelled, draft, archived, no longer public,
     `publicEvents` off): the default preview, "e-velope | Make it
     Memorable", identical for all, the same redirect (the frontend page
     answers as it does). A failed lookup is the default too, logged by the
     error's name only.
   - **Caching and safety:** `Cache-Control: public, max-age=300` (a 429:
     `no-store`), `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, a
     CSP allowing only the nonce'd script. Two limiters never refuse a
     person: 600 per IP per 5 minutes and 30 links naming nothing per IP per
     15 minutes give a 429 with the default page, still sending them on. The
     Sentry scrubber masks `/r/<…>` and `/e/<…>`.
   - **Tests:** `tests/share-preview/share-preview.test.ts` (tags, images,
     no guest data, escaping, unavailable links, redirect, cache, no secret in
     an image URL, rate limits), `tests/config/share-base-url.test.ts`,
     `tests/monitoring/share-link-scrub.test.ts`.
2. **What `/v/<name>` needs**, all of it inside the same module: a route
   beside `/e/` through the same `handle` (same limiters, same page,
   same fallback); a lookup that asks the one availability rule the public
   API uses; tags from the vendor's name, description and picture; `og:url`
   the current name's link; a redirect to the app's page; the default page
   when unavailable. **Yes:** the app's page should be
   `www.e-velope.co.za/v/<name>` (`<FRONTEND_BASE_URL>/v/<name>`, where people
   land; Firebase Hosting rewrites every path to the app, so the frontend only
   needs a `/v/:name` route), and the shared and copied link
   `go.e-velope.co.za/v/<name>` (`<SHARE_BASE_URL>/v/<name>`, falling back to
   the app's address when no share host is set, as `/e/` does).
3. **Plan settings and the public profile.** A switch is one entry in
   `PLAN_SWITCH_KEYS` (`effective-plan.util.ts`) read through
   `resolveTenantPlan` (custom tiers, grace, once-offs), columns on
   `SubscriptionTierConfig` and `CustomTier` (a migration setting each tier),
   the tier DTOs, repository and type check (audited `TIER_CONFIG_UPDATED`),
   the custom tier's label (audited `CUSTOM_TIER_UPDATED`), `/me`
   (`plan-settings.util.ts`, under its flag), left out of an event's plan
   view, `/api/config/plans` (`PUBLIC_PLAN_SWITCH_KEYS`), and the seed;
   `publicVendorListing` was the template, file for file. The public vendor
   profile is the discovery engine's `discoverVendor` with
   `toPublicListing`'s allowlist (area, rounded coordinates, opt-in contact,
   the website when shown, services with `operatingSchedule`, products with
   `images` and `coverImageUrl`); the `WEBSITE` audience only adds the plan's
   `publicVendorListing`, `publicWebsite`, and no platform-level spaces. The
   engine takes another audience without changing the app's results.

Nothing didn't fit, so the build went ahead. Two points to confirm are in
Decisions (the marketplace rule and the listing setting).

## Decisions

- 2026-12-24 · Levy · The brief's decisions above.
- 2026-12-24 · Claude (for Levy to confirm):
  - **The page has its own discovery audience, `PAGE`**: the app's rules
    (listed, not archived, organisation not archived or suspended, its plan
    with **the vendor marketplace**), plus `vendorPublicPage`, `publicWebsite`
    on, and no platform-level spaces. The brief's list of ticket 16 rules
    didn't name the marketplace; it is part of those rules, so a custom tier
    with the page and no marketplace has no page. **It doesn't need
    `publicVendorListing`** (the website's listing is a separate setting):
    the brief's "website audience" is read as the shape of the data, which
    both audiences share.
  - **The page answer** is `{ slug, url, vendor }`: `vendor` the same
    profile as `/public/v1/vendors/:id` less `latitude`, `longitude`,
    `distanceKm` and `ringKm` ("area only"); `url` the share link.
  - **An old name** answers `200 { redirectTo }` only while the page is
    available; otherwise it is the same 404 as any other name (a renamed,
    switched-off page's old name doesn't reveal the new one). The name in
    other letter case answers `{ redirectTo }` too.
  - **Names:** what is typed is trimmed and lowercased; anything else not in
    the shape is refused, never rewritten. Hyphens only between letters or
    digits. Also held by a CHECK on both tables. Reserved: 55 words
    (`RESERVED_PAGE_SLUGS`: e-velope's names and hosts, app sections such as
    `login`, `settings`, `vendors`, `events`, and words like `official`,
    `support`).
  - **The suggestion:** accents dropped, "&" as "and", anything else a
    hyphen, cut to 60; under 3 characters gets "-events" (nothing at all,
    "vendor-page"); then -2, -3, … while taken (another space's current or
    earlier name, or reserved). `GET …/page` shows it while there is no name;
    switching on takes it.
  - **A rename needs the plan too** (not only switching on), so a name can't
    be held without it. Off is always allowed; re-sending the stored value is
    never checked (as ticket 18's website switch).
  - **History:** one row per earlier name, unique; taking an own earlier name
    back removes its row (it is current again) and records the one left. So a
    name is either a space's current name or one earlier name, never both.
    All name writes run under one advisory lock, so two spaces can't take one
    name, nor one take a name another is giving up.
  - **Audit:** `VENDOR_PAGE_UPDATED` in the admin audit log (as payout and
    ticket actions by tenant admins are), against the space's organisation,
    `{ vendorSpaceId, vendorSpaceName, changes: { publicPageEnabled?,
    pageSlug? } }`, in the same transaction; nothing when nothing changed; a
    super admin's change is recorded once (no `API_WRITE` on top).
  - **Roles:** a tenant admin of the organisation, the space's own vendor
    admins (the vendor admin rule), and a super admin; an event admin 403;
    another organisation, an unlinked vendor admin or an archived space 404.
  - **No new feature flag:** the routes sit behind `publicWebsite` (signed-in
    ones too, 404 while off) and `vendors`, as the brief says; the page is
    read through the public API, so it can't show without them.
  - **The share host's `/v/`:** the same `handle` and page as `/e/`; the
    helper reading a Cloudinary cover moved into one shared function
    (`cloudinaryCoverImage`), unchanged for events. An available page adds a
    `<link rel="canonical">` (the renderer adds it only when asked, so `/r/`
    and `/e/` are byte for byte what they were). An old name answers the
    current page's preview with the current link and sends the person on
    under the current name (a meta refresh, like `/e/`; no HTTP 3xx, which
    browsers would cache for good while names can move back). Cached **60
    seconds** (not 300), matching the public API, so a page switched off or
    a lapsed plan leaves previews as fast. An unavailable name counts as a
    "named nothing" in the failure limiter, like an unknown token. No
    description: "<name> on e-velope". Vendor names are public, so the Sentry
    scrubber leaves `/v/<name>` as it is.
  - **The migration** is dated `20261224123500` (this round's start).
- 2026-12-24 · Levy · Round 1 approved; every decision above marked Claude
  confirmed.

## Changes

- **Migration** `20261224123500_ticket_21_vendor_page` (additive):
  `vendorPublicPage` on `SubscriptionTierConfig` (on for Elevate) and
  `CustomTier` (off); `VendorSpace.publicPageEnabled` (false) and `pageSlug`
  (null, unique, CHECK on its shape); `VendorPageSlugHistory` (unique `slug`,
  index on `vendorSpaceId`, CHECK, FK to `VendorSpace`). Applied to the local
  `evelope_test` on 2026-12-24 (with dev's two merged migrations it lacked,
  `20261223223000_ticket_16_service_hours` and
  `20261224100000_ticket_16_product_gallery`). Dev and production need
  `prisma migrate deploy` before this code runs there.
- **Plan setting**: `effective-plan.util.ts`, `plan-settings.util.ts`,
  `event-plan-view.util.ts`, `tier-capabilities.util.ts` (comment),
  `subscription-tier-config.{service,repository,type}.ts`,
  `custom-tier.{service,types}.ts`, `subscription-plans-public.ts`,
  `feature-config.router.ts` (comment), `prisma/seed-steps.ts`,
  `prisma/schema.prisma`.
- **`src/modules/vendor-page/`** (new): `vendor-page-slug.util.ts` (the
  shape, reserved words, the suggestion's base and suffixes),
  `vendor-page.service.ts` (settings, slug check, `resolvePublicPage`, the
  public body).
- **`src/modules/vendor/vendor-discovery.ts`**: the `PAGE` audience
  (`audienceAllows`; the app's and the website's results unchanged).
- **`src/modules/vendor/vendor.router.ts`**: `GET`/`PUT
  /api/vendors/:vendorSpaceId/page`, `GET …/page/slug-check`.
- **`src/modules/api-key/public-api.router.ts`**: `GET
  /public/v1/vendor-pages/:slug`.
- **`src/shared/utils/share-url.util.ts`**: `VENDOR_PAGE_LINK_PATH`,
  `vendorPageLinkFor`, `frontendVendorPageTarget`.
- **`src/modules/share-preview/`**: `GET /v/:value` (router; `send` and
  `handle` take a max-age, 300 by default), `forVendorPage`,
  `vendorPreviewDescription` and the shared `cloudinaryCoverImage`
  (service), `findVendorPreview` (repository), an optional canonical link
  (html, types).
- **`src/modules/admin-audit/admin-audit.types.ts`**: `VENDOR_PAGE_UPDATED`.
- Comments: `src/app.ts`, `rate-limit.middleware.ts`.
- **`docs/public-api.md`**: the route, its answers and the error code.
- **`STEERING.md`**: "Link previews and share links" (the `/v/` link and
  route), a new "Vendor public pages" section, this changelog's index line.
- **Tests changed**: `tests/vendor/helpers.ts` (`deleteVendorOrgs` removes a
  space's earlier names first), `tests/plans/ticket-14-round-7c-reads.test.ts`
  (`/api/config/plans`'s exact keys), `tests/plans/ticket-14-free-plan.test.ts`
  (the Round 2 migration's column list, less the columns added after it).
  `tests/share-preview/share-preview.test.ts` is unchanged.

## Tests

New files (46 tests), with `tests/vendor-page/helpers.ts` (an organisation
on a tier, a space with a service with hours and a product with a gallery,
each file's tier rows):

- `tests/vendor-page/vendor-page-plan-setting.test.ts` (12): the migration
  (Elevate only, custom tiers off, additive, no space switched on); no row
  off on every tier; the seed; `/me` per plan; a custom tier overriding
  its billing tier both ways, and the billing tier again after it ends; the
  tenant's plan only (an event's settings leave it out, a pass doesn't give
  it); left out of `/me` and `/api/config/plans` while `publicWebsite` is
  off; per standard tier (audited, live, 422 on a bad value), created
  without and with it; per custom tier (off unless sent, edit audited, 422);
  `/api/config/plans` per plan, a change showing.
- `tests/vendor-page/vendor-page-settings.test.ts` (17): switching on names
  the page from the space (accents and "&"), with the share link and the
  audit entry; the app's link without a share host; suggestions skipping
  taken names, earlier names and reserved words (-2, -3, `admin-2`); a name
  given with the switch; refused without the plan (switching on or naming;
  nothing stored; the organisation's own plan named, no other), off always
  allowed and a re-send saving after a lapse; custom tiers giving and taking
  it; a platform-level space never; the shape (12 bad names, non-strings,
  exactly 60, capitals lowercased); reserved words; another organisation's
  name 409; a rename keeping the old name (audited), another space refused
  it (409 and slug-check `TAKEN`), the space taking it back; same values
  recording nothing; the body; slug-check's reasons; roles (tenant admin,
  linked vendor admin, super admin recorded once; unlinked vendor admin,
  other organisation 404, event admin 403, archived 404); `publicWebsite`
  and `vendors` off 404; a rename waiting while the test holds the
  advisory lock.
- `tests/vendor-page/vendor-page-public.test.ts` (9): the answer (services
  with hours, galleries in order with the cover, opt-in contact, the website
  shown, the area only: no address, coordinates, distance or internal
  fields), `max-age=60` and `Vary`; equal to the app's profile less the
  coordinates; a page needing `vendorPublicPage`, not the listing; every
  unavailable case (unknown, malformed, off, hidden, archived, organisation
  suspended or archived, Celebrate, no marketplace, platform-level) the exact
  same 404 body with no public caching; a plan lapsing after the page was on,
  unavailable with nothing deleted, then the same answer as before once
  restored; the route gone with `vendors` or `publicWebsite` off; an earlier
  name and other letter case `{ redirectTo }`, and the same 404 once the page
  is off, hidden or off the plan; no key, a wrong key, another origin or none
  refused; the 60-second server cache (a change showing after expiry, an
  unavailable answer cached the same way, TTL 0 off).
- `tests/share-preview/vendor-page-preview.test.ts` (8): every tag (title,
  description, the cover cropped 1200 × 630, type, size, alt, Twitter),
  `og:url` and the canonical link, the refresh, script and link to
  `<FRONTEND>/v/<name>`, nothing private in the HTML, `max-age=60`,
  `noindex`; the default image without a picture of ours; the description
  cut at a word under 160, or "<name> on e-velope"; escaping; an earlier name
  and capitals giving the current page's preview and link; every unavailable
  case (off, hidden, archived, suspended, off the plan, a lapsed plan, an
  earlier name of a page off or hidden, both features off) the same HTML as
  an unknown name's, byte for byte once the name and nonce are taken out,
  never naming the vendor; a lapse and a restore; `/e/` keeping 300 seconds
  and no canonical link.

Existing tests changed: see Changes. `tests/share-preview/share-preview.test.ts`
(the `/e/` and `/r/` tests) passes unchanged.

**Revert-and-fail.** 41 mutations of the source, each applied alone and its
test files run (`mutations.mjs`, `mutate.mjs` in the scratchpad); `src`
checked identical to a snapshot afterwards, and no rows left in
`evelope_test` (no named spaces, history, audit entries, tier rows or page
organisations). 41 caught:

- M1–M7 (plan setting): not a plan switch; on `/me` under the wrong flag;
  off `/api/config/plans`; on an event's plan view; a new tier on by default;
  a tier edit ignoring it; its value unchecked.
- S1–S14 (settings): no plan check on switching on, or on a rename; the
  shape unchecked (the database's CHECK then a 500); reserved words allowed;
  earlier names not counted as taken; no history on a rename; an own earlier
  name kept in the history; the suggestion never skipping; **no lock** (the
  hold-the-lock test); not audited; both role layers open; no
  `publicWebsite` gate; capitals not lowercased; a re-send checked.
- P1–P12 (public read): the switch ignored; the listing setting in place of
  the page's; no plan check; no history lookup; **the redirect answered
  before the rules (P5)**; coordinates kept; no server cache; no cache
  headers; `publicWebsite` not required; platform-level spaces shown; the
  app's audience; an unavailable answer naming its reason.
- H1–H8 (share host): the description not cut; no canonical; `og:url` or the
  redirect under the name as given; cached 300 seconds; the cover ignored; a
  canonical link on every page (`/e/` changed); the link ignoring the share
  host.

P5 survived the first run (the earlier-name test only switched the page off,
which is checked first); a hidden page and one off the plan were added to
both files' earlier-name cases, and P5 then failed. One more candidate (the
share host showing an unavailable page's vendor) was equivalent, since no
vendor is read for an unavailable page, and was left out.

**Checks.** `npx tsc --noEmit` clean (the tests' own config reports one
existing error in `tests/public-api/api-keys.test.ts`, untouched here).
`npx prisma validate` OK. `npm run db:check-drift`: no drift. Full suite
(2026-12-24, 15:23 to 15:37 SAST, in a copy of the tree with a test `.env`
holding no real keys and a throwaway Firebase key, on mains power, kept
awake, no standby events in that window): 234 files (231 passed, 2 skipped,
1 failed), 2,523 tests: 2,511 passed, 10 skipped, 2 failed, the known
`tests/auth/db-guard.test.ts` pair. An earlier related-suites run (12:47)
was frozen by Modern Standby for 2 hours 15 minutes (no keep-awake on that
run); it was stopped and discarded, and every later run used the keep-awake
wrapper.

## Notes for the frontend

- **The app's page** is a new route, `/v/:name` (`www.e-velope.co.za/v/<name>`;
  Firebase Hosting already sends every path to the app). It calls `GET
  <API>/public/v1/vendor-pages/<name>` with the website's publishable key
  (`X-Api-Key`), as the ticket 18 website pages do:
  - `200 { data: { slug, url, vendor } }`: lay out the small website from
    `vendor` (the same shape as the Discover profile, less coordinates and
    distance: `name`, `description`, `imageUrl` as the cover, `area`,
    `isVerified`, `email`/`phoneNumber`/`website` only when present,
    `vendorServices[]` with `operatingSchedule` (the shared
    `app-service-hours` summary) and `products[]` with `images` and
    `coverImageUrl` (the `app-product-view` gallery)).
  - `200 { data: { redirectTo } }`: replace the URL with `/v/<redirectTo>`
    (`replaceUrl`) and load that.
  - `404 VENDOR_PAGE_UNAVAILABLE`: show only "This site is currently
    unavailable." (the message as sent), nothing else from the vendor, no
    retry prompt. A `404 Route not found` (the feature off) is the same
    screen.
  - Answers may be up to about 2 minutes old.
- **The settings** (vendor page in the organisation's vendor screen and the
  vendor portal; tenant admins and the space's vendor admins):
  - `GET /api/vendors/:id/page` → `{ enabled, slug, suggestedSlug, shareUrl,
    planAllows, live }`. Show the switch; disable it with the plan wording
    while `planAllows` is false (read `planSettings.vendorPublicPage` from
    `/me` too; it is missing while `publicWebsite` is off: hide the section).
    `live` false while `enabled` true means the page is on but not showing
    (hidden, plan, organisation); say so.
  - `PUT /api/vendors/:id/page` `{ enabled?, slug? }` → the same view. First
    switch-on with no name takes `suggestedSlug`; prefill the name field with
    it. Refusals: 403 `VENDOR_PAGE_NOT_ON_PLAN` (the tier wording), 422
    `VENDOR_PAGE_SLUG_INVALID`, 422 `VENDOR_PAGE_SLUG_RESERVED`, 409
    `VENDOR_PAGE_SLUG_TAKEN`, 422 `VENDOR_PAGE_INVALID` (bad body). Show the
    message as sent.
  - `GET /api/vendors/:id/page/slug-check?slug=` → `{ slug, available,
    reason: 'INVALID' | 'RESERVED' | 'TAKEN' | null, message }` for checking
    as the person types (debounced); `slug` is what will be saved
    (lowercased).
  - **Copy link** copies `shareUrl` (`go.e-velope.co.za/v/<name>`). Renaming
    warns that the old link keeps working and leads to the new name, and
    that the old name can't be used by anyone else.
- **Super admin, plans:** the standard and custom tier editors gain
  "Vendor public page" (`vendorPublicPage`); `/api/config/plans` carries it
  per plan while `publicWebsite` is on.

## Open items / next

- **Deploy:** `prisma migrate deploy` (via Render) for
  `20261224123500_ticket_21_vendor_page` on dev, staging and production
  before this code. Production keeps `publicWebsite` in `FEATURES_DISABLED`
  until ticket 18 launches, which keeps vendor pages off too.
- **Frontend round:** the `/v/:name` page and the settings (notes above).
- **Later:** whether the website's vendor listing links to a vendor's page
  when it has one (not asked this round).
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the "Vendor public pages" section.
