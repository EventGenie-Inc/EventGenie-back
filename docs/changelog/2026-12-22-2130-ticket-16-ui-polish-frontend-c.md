# Ticket 16 UI polish, Round 5 frontend C: one vendor image, Create Vendor, Discover cards, image zoom, Visit website, Round 3's accessibility findings

## Ticket and round

Ticket 16, UI polish, Round 5 (frontend C), paired with the backend's
Round 4 (`2026-12-22-2004-ticket-16-single-image-fields.md`, branch
`feat/ticket-16-single-image-fields`, pushed, not merged): spaces, services
and products have one image each (`imageUrl`, `imagePublicId`), "Create
Vendor" wording, Discover cards cut down to the cover, name, location and
description, a zoom view on every vendor image, the "Visit website" link,
and the four accessibility findings Round 3 left open. The two branches
merge into dev together.

## Branch

`feat/ticket-16-ui-polish-frontend-c` (evelope-front), from `dev` at
255bf34 (up to date with `origin/dev`, Round 3 merged), worked in the
worktree `eventgenie-front/tmp/t16c`. Built against the backend branch at
9da9b0f. Started 22 Dec, 21:30 SAST.

## Status

Done, not committed; decisions await Levy. 10 tests in 1 new spec file, 12 spec files updated; revert-and-fail caught by all 49 mutations; a real create, replace and remove of a space, service and product image against the backend branch passed (19 checks); full suite 3,582 passed, 0 failed; build and spec typecheck clean.

## Brief

As given (2026-12-22). Work in `evelope-front` only, apart from the backend
sync at the end. Read the backend's Round 4 changelog on its branch first
(fetched, not checked out in the main backend checkout); audit the vendor
forms and uploaders, the Vendors page header, Discover, the vendor detail
views, every place that shows a vendor image or website, the shared
toggle, the sidebar's locked entries and the admin lists' name and
organisation links; stop and report if anything doesn't fit.

1. Single images: `imageUrl` and `imagePublicId` (string or null) on
   spaces, services and products; one file per record, replace and remove;
   both sent together (both null removes, both left out keeps); nothing
   sends or reads `imageUrls` / `imagePublicIds` (the backend refuses them
   with 422 `VENDOR_MEDIA_INVALID`).
2. "Create Vendor" for "Create Vendor Space" everywhere (header button,
   empty state, form title); "Edit Vendor" for "Edit Vendor Space"; on
   phones "Discover vendors" left and "+ Create Vendor" right on one row,
   checked at 360px.
3. Discover cards: only the cover (`cardImageUrl` or `imageUrl`, the
   default card when none), the name, the location and the description
   clamped to a few lines; no services or products; a click opens the
   vendor's detail as now.
4. Image zoom: every vendor, service and product image in the detail views
   opens the full image fitted to the screen; Esc, a close button or a tap
   outside closes it; focus trapped, then returned; alt text from the
   item's name; an existing dialog component if there is one.
5. Website: "Visit website" on the detail when a vendor has one (on public
   views only with `showWebsite` on), a new tab, `rel="noopener
   noreferrer"`, only http and https; also on the super admin vendor list,
   which now has `website`.
6. Round 3's accessibility findings: the toggle's off track 3:1 against
   white; locked sidebar entries keep their text at full contrast; the lock
   shown by the icon or a badge, not opacity; the admin lists' name and
   organisation links 44px tall.

Rules: existing components and shared wording; 44px tap targets and
visible focus; 360, 390 and 1280px with no sideways scrolling and no
console errors. Tests: revert-and-fail for each item; the full suite with
0 failures (mains power, PC and screen kept awake); the build and spec
typecheck clean; a real create, edit and remove of a space, service and
product image against a local backend on the feature branch. Backend sync
based on the backend feature branch, not dev. Before and after screenshots
at 390px. Don't commit.

## Audit summary

Nothing stopped the round; everything fitted the backend's contract.

- Models, services and forms used `imageUrls` / `imagePublicIds` (arrays)
  on all three records, reading the first and sending one-item lists.
- The uploader (`app-file-upload` through `vendor-images.ts`) was already
  one file per record with Replace and Remove; only the fields it maps to
  changed.
- Vendors header: "+ Create Vendor Space" before "Discover vendors"; at
  390px they were not on one row. The empty state, the
  form's title and submit, the detail's edit button and the route titles
  said "Vendor Space".
- Discover (Browse and Nearby): cards showed the Verified and category
  badges, contact details and every service with its products, and no
  picture.
- Images in the detail views: the tenant detail showed the cover, service
  and product images, none clickable; the public profile showed product
  images only. The shared `app-media-lightbox` (Memory Hub) exists: a
  full-screen dialog with Esc and a close button, but no focus trap, no
  focus return and no close on the backdrop.
- Website: the public profile showed the raw address as a link, or as
  plain text when it wasn't http(s); the tenant detail showed none; the
  admin vendor list had no website.
- The super admin service and product pages show no images (unchanged).
- Toggle off track `--eg-border` (#E4E6EF), 1.25:1 against white.
- Locked sidebar entries: `opacity: 0.7` on the row, which lowers the
  text contrast, with the Upgrade badge; no lock icon.
- Admin lists: the organisation link (`.eg-con__link`) and the events
  console's name link (`.eg-con__name`) were inline text links, under 44px tall;
  the vendor list's name is plain text, not a link.

## Decisions

- 2026-12-22 (Claude): the single-image fields are normalised in one
  place, `singleImage()` in `vendor.service.ts` (both the tenant and the
  super admin services): the old lists are dropped from every response and
  each field is a non-empty string or null. The public listing reads only
  `imageUrl`.
- 2026-12-22 (Claude): an older image with no public id (saved before
  public ids) is left out of a save, so it stays; a save with it removed
  sends both null.
- 2026-12-22 (Claude): the wording is three shared labels in
  `vendor-labels.ts` (`CREATE_VENDOR_LABEL`, `EDIT_VENDOR_LABEL`,
  `VISIT_WEBSITE_LABEL`), used by the header, empty state, form, detail
  and route titles ("Create Vendor | e-velope", "Edit Vendor | e-velope").
- 2026-12-22 (Claude): on phones (up to 640px) the header's two buttons
  share one row, Discover left and Create right, with 16px side padding
  and no wrapping inside a label; one row at 320, 360 and 390px.
- 2026-12-22 (Claude): Discover cards (Browse and Nearby) show the shared
  `app-card-picture` (the record's `imageUrl`, the e-velope default card
  when null), the name, the location (Nearby keeps the distance beside the
  name, as part of where the vendor is) and the description clamped to 3
  lines. The Verified and category badges go with the rest: the brief
  lists only those four parts. The detail is unchanged.
- 2026-12-22 (Claude): the zoom is the shared `app-media-lightbox` with
  one item (`zoomItem()`: the full-view Cloudinary size, w_1280, the item's
  name as alt text and dialog label). The lightbox now traps Tab, returns
  focus to what opened it, closes on a tap outside the picture, and hides
  the "1 / 1" count for one item; these apply to the Memory Hub too.
- 2026-12-22 (Claude): the public profile now shows the space's cover and
  each service's image as well as product images, all zoomable, as the
  tenant detail does.
- 2026-12-22 (Claude): "Visit website" is one shared component
  (`app-vendor-website-link`): only an http or https address (through the
  existing `vendorWebsiteHref`) shows the link; anything else shows
  nothing, not plain text. The public profile's contact section shows only
  when there's an email, phone or a showable website. The tenant detail
  shows it whatever `showWebsite` says (the vendor's own page); public
  views show it when the server sends it (it leaves it out while
  `showWebsite` is off).
- 2026-12-22 (Claude): the super admin vendor list shows "Visit website"
  whatever `showWebsite` says, as the backend sends it.
- 2026-12-22 (Claude): the toggle's off track is `--eg-line-strong`
  (#6E7384, 4.7:1 against white).
- 2026-12-22 (Claude): locked entries drop the opacity (text `--eg-ink-soft`
  at full strength, at least 4.5:1) and show a padlock on the item's icon
  (rail and drawer, so it shows when collapsed too) and before a child's
  label, with the Upgrade badge kept.
- 2026-12-22 (Claude): the admin console's name and organisation links are
  44px tall (`a.eg-con__name`, `a.eg-con__link`: inline-flex, min-height
  44px), which covers every admin list that uses them.

## Changes

Item 1, one image:
- `core/models/vendor.model.ts`, `core/models/admin-vendor.model.ts`:
  `imageUrl` / `imagePublicId` on spaces, services and products (the
  public profile: `imageUrl` only); the admin list item's `website`.
- `core/services/vendor.service.ts`: `singleImage()` and
  `publicImageUrl()`; every normaliser uses them.
  `features/admin/services/vendor-admin.service.ts`: the same.
- `features/vendor-space/vendor-images.ts`: `imageOf` and `imageFields`
  on the single fields; `zoomItem()`.

Item 2, wording and header:
- `vendor-labels.ts`: the three labels. `vendor-space-list.html` / `.ts` /
  `.css`: the actions row (Discover first), the labels, the phone rules.
  `vendor-space-form.ts` / `.html`, `vendor-space-detail.ts` / `.html`,
  `vendor.routes.ts`: the labels and titles.

Item 3, Discover cards:
- `vendor-discovery/browse/browse.html` / `.ts` / `.css`,
  `vendor-discovery/nearby/nearby.html` / `.ts` / `.css`: the card is the
  picture, name, location and clamped description; the badges, contact and
  services markup and their styles removed.

Item 4, zoom:
- `shared/components/media-lightbox/media-lightbox.ts`: the focus trap,
  focus return, backdrop close, dialog label and focus outline.
- `vendor-space-detail.ts` / `.html` / `.css` and
  `vendor-discovery/public-profile/public-profile.ts` / `.html` / `.css`:
  each image is a button ("View the image of …", 44px at least) that opens
  the lightbox; the public profile's cover and service images.

Item 5, website:
- New `features/vendor-space/vendor-website-link/vendor-website-link.ts`
  ("Visit website", new tab, `rel="noopener noreferrer"`, named "Visit
  website: <name> (opens in a new tab)", 44px, focus outline).
- Used in `vendor-space-detail.html`, `public-profile.html` and
  `features/admin/vendors/admin-vendors.html` / `.ts`.

Item 6, accessibility:
- `shared/components/toggle/toggle.ts`: the off track.
- `features/tenant-shell/tenant-sidebar/tenant-sidebar.html` / `.css`: the
  padlocks, no opacity.
- `features/admin/console/console.css`: the 44px links.

## Tests

New spec: `vendor-space-detail.round-5.spec.ts` (10 tests): a service's
image created, replaced and removed and a product's replaced and removed,
as the requests send them; the old lists never read; the space, service
and product images open the zoom (the full-view w_1280 address, the item's
name as alt text and label), which closes on Escape and on a tap outside
but not on the picture, traps Tab and returns focus to the image; "Visit
website" (new tab, `rel="noopener noreferrer"`) and nothing for a non-http
address; "Edit Vendor" and the two route titles.

Updated (12 files, 26 tests added, 8 replaced): `vendor-helpers.spec.ts`
(`imageFields` / `imageOf` on the single fields; the normalisers drop the
old lists; createSpace sends the single fields; a source scan finds no
`imageUrls` / `imagePublicIds` outside `singleImage()`),
`vendor-space-form.listing.spec.ts` (an image kept, replaced, removed, an
older image without a public id, the old lists not read; Create Vendor and
Edit Vendor titles), `vendor-space-list.views.spec.ts` (the wording; the
phone header: Discover first, one row, no wrapping),
`vendor-discovery.listing.spec.ts` (Browse and Nearby cards: only the
picture, name, location and description, each shown as sent; the default
card when there's no image; the 3-line clamp; the old lists never read),
`public-profile.spec.ts` (the cover, service and product images and their
zoom; "Visit website" only when sent and only for http(s), never as text,
also beside an email), `admin-vendors.spec.ts` (Visit website),
`tap-targets.ticket-16.spec.ts` (the toggle's off track at least 3:1, from
the `styles.css` tokens; locked entries without opacity, `--eg-ink-soft`
at least 4.5:1, a padlock on a standalone and a child entry, expanded and
collapsed; the admin links 44px), and the fixtures of
`vendor.service.numbers.spec.ts`, `vendor-profile.guard.spec.ts`,
`vendor-space-detail.spec.ts`, `vendor-space-form.leave.spec.ts` and
`vendor-space-form.website.spec.ts`.

- Spec typecheck (`tsc -p tsconfig.spec.json`) and the production build:
  clean, no warnings (an NG8107 warning on the lightbox's label was fixed
  with a computed `dialogLabel`).
- Revert-and-fail: 49 mutations, each undoing one piece and running its
  spec; all 49 caught (item 1: 9, 2: 9, 3: 7, 4: 12, 5: 7, 6: 5). Five
  first passed and were followed up: 1e (the uploader reading the old
  list) ran against the form spec, and the helpers spec catches it; 4l (no
  cover on the public profile) didn't compile and was rewritten; 3g (no
  description on Browse), 5g (a non-http website shown as text beside an
  email) and 6d (no padlock on a standalone locked entry) found gaps in
  the tests, which were added, and all three are now caught.
- Real run against a local backend on `feat/ticket-16-single-image-fields`
  (9da9b0f, the local `evelope_test` database, real signed uploads to the
  dev Cloudinary folder), replaying the frontend's requests: 19 checks, all
  passed. Space: created with an image (StoredFile ATTACHED, served by
  Cloudinary), replaced (the old file DELETE_REQUESTED, the new ATTACHED),
  sent back unchanged (kept), removed (both null, retired); the old lists
  refused with 422 `VENDOR_MEDIA_INVALID`. Service and product: created,
  replaced and removed the same way; the product list has the single image
  and no lists; every row ends with both fields null and the old lists
  empty. The storage worker then deleted every test file from Cloudinary
  (16 DELETED); the seeded rows were removed after.
- Browser check of the built app with mocked responses (headless Chrome),
  before (dev) and after, at 360, 390 and 1280px: Vendors (header, empty
  state), the form, the tenant detail and its zoom, Browse, Nearby, the
  public profile and its zoom, the admin vendor list, the toggle and the
  menu with locked entries. After: no sideways scrolling and no console
  errors on any page; the header on one row at 320, 360 and 390px,
  Discover left; the zoom fits the screen, gets focus and closes 44×44;
  "Visit website" 44px on the detail, profile and admin list; the admin
  organisation link 44px; the toggle's off track rgb(110, 115, 132)
  (before rgb(228, 230, 239)); locked Calendar at full colour with a
  padlock and the Upgrade badge (before: faded).
- Full suite on mains power with the PC and screen kept awake:
  353 files, 3,582 passed, 0 failed. (Mains power dropped during the
  mutation run, which finished on battery; the suite waited for it to come
  back.)

## Open items / next

- Found and not changed:
  - The backend answers `POST /api/vendors` without a latitude with a 500
    (Prisma's "Argument `latitude` is missing"), not a 422. The form never
    sends one without a location, so users don't see it; found in the real
    run.
  - The super admin service and product pages show no images.
  - Decisions above await Levy.
