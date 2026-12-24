# Ticket 16 UI polish, Round 12 frontend: services without pictures, product galleries

## Ticket and round

Ticket 16, UI polish, Round 12 (frontend), paired with the backend's Round
11 (`feat/ticket-16-product-gallery`, 5ae3019,
`docs/changelog/2026-12-24-0949-ticket-16-product-gallery.md`). A service
is the offer ("Graduation photoshoots") and has no picture; its products
are the work that proves it ("Graduation shoot at Wits"), each with a
gallery of up to 20 pictures in the vendor's order, the first its cover.
The two branches merge into dev together.

## Branch

`feat/ticket-16-product-gallery-frontend` (evelope-front), from `dev` at
8ce5675 (up to date with `origin/dev`, Round 10 merged), worked in the
worktree `eventgenie-front/tmp/gallery`. Started 24 Dec, 10:38 SAST.

## Status

Built and checked; not committed (the brief: "Don't commit"). Every item
has its tests and revert-and-fail mutations; the build, the spec typecheck
and the full suite are clean; a real run against the local backend on the
feature branch (real uploads to Cloudinary, scratch database) passed and
its files were deleted. Docs synced to backend
`docs/ticket-16-product-gallery-frontend` (worktree, from the backend
feature branch, not dev).

## Brief

As given (2026-12-24). Why (Levy, 24 Dec): a service is the offer; its
products are the work that proves it, each with as many pictures as it
needs. Vendors should work as a portfolio on its own.

Read the backend changelog first (its frontend notes), and audit the
service and product dialogs, every place a service or product picture
shows (the vendor page, the vendor portal, the Discover profile, the super
admin's services and products), the image uploader and Round 5's
lightbox; stop and report if anything doesn't fit.

1. Services: no image uploader in the service dialog and no service
   picture anywhere. Service cards show name, category, description and
   hours.
2. The product dialog's gallery editor: pick or drag in several pictures
   at once, each uploading with its own progress and a Cancel; thumbnails
   in a grid in gallery order, the first with a "Cover" badge; reorder by
   dragging and by "Move left" / "Move right" (keyboard and touch); remove
   each; a counter ("7 of 20"), and adding past 20 stopped before upload
   with a clear message. The save sends `images`, the whole ordered list
   of `{ url, publicId }`; an untouched gallery leaves `images` out; never
   `imageUrl` or `imagePublicId`. The server's errors shown as sent
   (`VENDOR_MEDIA_LIMIT`, `VENDOR_MEDIA_INVALID`, `UPLOAD_NOT_FOUND`,
   `VENDOR_MEDIA_TOO_LARGE`); on 409 `VENDOR_MEDIA_CHANGED`, offer to
   reload the product and keep the dialog's other edits.
3. Showing products: cards show `coverImageUrl` (or the default card) with
   a small picture count past one; opening a product shows its gallery as
   a grid; the lightbox moves with arrows, swipe and ← →, shows "3 / 12",
   closes on Escape, keeping Round 5's focus handling. On the vendor page,
   the vendor portal, the Discover profile and the super admin's products
   page (which showed no pictures before).
4. Every use of the old single product and service image fields removed.

Rules: existing components and shared wording; 44px tap targets, visible
focus; 360, 390 and 1280px with no sideways scrolling and no console
errors. Tests: revert-and-fail for each item; the full suite with 0
failures on mains power with the PC and screen kept awake; the build and
spec typecheck clean; a real run against a local backend on the feature
branch (test `.env`, scratch database), its uploaded files cleaned up.
Backend sync as usual, the docs branch based on the backend feature
branch. Report with before and after screenshots at 390px. Don't commit.

## Audit summary

- **The backend contract** (its changelog, "Notes for the frontend"):
  products read `images: [{ url, publicId, position }]` (management) or
  `[{ url, position }]` (discovery, the profile) and `coverImageUrl`; a
  save sends `images` whole, `[]` clears, left out keeps; an older link
  comes back as `publicId: null` and is sent back as it came; the old
  single fields on a product are a 422; the limit is 20; `GET
  …/products/:id` exists; the save answers with the product. Signing a
  `VENDOR_SERVICE` upload is now a 422; a service save's image fields are
  ignored.
- **The dialogs** (`vendor-space-detail`): the service and the product
  dialogs each had one `app-file-upload` (a single picture, replace or
  remove), sending `imageUrl`/`imagePublicId`.
- **Where pictures showed:** the service picture on the vendor page (also
  the vendor portal, which reuses `VendorSpaceDetail`) and on the Discover
  profile, each zoomable in the lightbox; a product thumbnail on the
  vendor page and the profile; the super admin's products page showed
  none. The Discover results and the admin lists use the vendor's own
  picture (`imageUrl`/`cardImageUrl`), which stays.
- **The uploader** (`app-file-upload`) holds one file. Memory Hub's
  multi-file upload is the precedent for a queue built on the service layer
  (`UploadsService.requestSignature`, `cloudinaryUploadForm`,
  `StorageService.release`, `injectUnsavedUploads`).
- **The lightbox** (Round 5, `app-media-lightbox`) already had arrows,
  swipe, ← →, "i / n", Escape and focus back to the opener.
- **One mismatch, reported and worked around** (decision 2): the backend's
  upload signature limiter allows 10 signatures per 5 minutes per person,
  so a 20-picture gallery can't be filled in one go. Not a stop: the
  editor handles a 429 cleanly, and the backend can lift the limit for
  product pictures. (Done after review: backend 1127e05 gives product
  pictures their own limit, 60 per 5 minutes per user; the rest stay at 10.)

## Decisions

1. **The editor is its own component** (`app-product-gallery-editor`),
   on the upload service layer as Memory Hub's queue is; the shared
   `app-file-upload` stays a single-file control for the vendor's own
   picture.
2. **One upload at a time; a 429 or 403 stops the queue.** The signature
   endpoint is limited per person (10 per 5 minutes); sending in parallel
   would only fire refused requests. On a 429 (or the plan's 403) the
   waiting pictures stop with the server's words ("Too many upload
   requests. Please wait a few minutes and try again.") and a Retry. The
   real run met the old limit (10) twice (below); backend 1127e05 has since
   raised it to 60 for product pictures, and the 429 handling stays for
   when it is reached.
3. **Past 20: what fits is added, the rest refused before anything is
   sent**, with "A product can have up to 20 pictures, so 1 of the 17 you
   picked wasn't added."; at 20 exactly, "This product already has 20
   pictures, the most it can have. Remove one to add another." Wrong
   formats and files over 5MB are refused on their own tile (they don't
   count).
4. **`images` only when the gallery changed** (by link and public id, in
   order); never the old fields. A failed or cancelled picture is never
   sent. While a picture is still on its way, Save waits: "Wait for the
   pictures to finish uploading, or cancel them."
5. **Unsaved uploads are released.** A cancelled or removed new picture is
   released at once; closing the dialog unsaved releases the rest; after a
   save they are the product's. The editor is created with each opening of
   the dialog (`@if` around it): projected content lives as long as the
   page, so without it product A's new pictures showed in product B and
   nothing was released on close (found while building; a spec covers it).
6. **409 `VENDOR_MEDIA_CHANGED`:** the dialog says "Someone else changed
   this product's pictures just now. Reload them to see the latest; what
   you've typed stays." with "Reload pictures", which reads the product
   (`GET …/products/:id`), keeps the name, description and price as typed
   and the pictures added here (after the saved ones, within 20); an order
   or removal made before the reload is gone and can be redone.
7. **Server words** for `VENDOR_MEDIA_LIMIT`, `VENDOR_MEDIA_INVALID`,
   `UPLOAD_NOT_FOUND`, `VENDOR_MEDIA_TOO_LARGE` and `VENDOR_MEDIA_CHANGED`
   on a product save; other codes keep the vendor pages' existing wording
   (409 `UPLOAD_ALREADY_USED`: "This was already saved. Refresh the page
   to see it.").
8. **One product view for all four screens** (`app-product-view`): name,
   price, description, "7 pictures" and the grid; a picture opens the
   shared lightbox over it. The lightbox now keeps its keys to itself
   (Escape closes only it, not the product view under it) and sits above
   modals (z-index 1100).
9. **The card** (`app-product-cover`) is the shared `app-card-picture`
   (16:9, the default card with none) as a button when there are pictures
   ("View Graduation shoot at Wits, 7 pictures"), with the count in a pill
   past one; with none it is not a button (nothing to open).
10. **Old fields stripped on read** (`withoutOldImages`): a service or
    product never carries `imageUrl`/`imagePublicId` (or the older lists)
    into the app, so nothing can read or send them back. The vendor's own
    `imageUrl`/`imagePublicId` stay.
11. **The save's answer replaces the local copy** (no reload of the list).

## Changes

### 1. Services without pictures

- `vendor-space-detail.html/.ts/.css`: the service dialog's Image section
  and its `app-file-upload` removed; service cards show name, category,
  description and hours, no picture; the service zoom removed.
- `public-profile.html/.ts/.css`: no service picture.
- `upload.model.ts`: `VENDOR_SERVICE` no longer an upload purpose.

### 2. The gallery editor

- New `vendor-space/product-gallery/product-gallery-editor.ts/.html/.css`
  as above; in the product dialog's new "Pictures" section ("Optional —
  the work that shows what this product is. Up to 20."), with the 409
  alert and "Reload pictures".
- `vendor-space-detail.ts`: `saveProduct` (waits while busy, `images` only
  when changed, `committed()` on success, the answer replaces the local
  copy, the 409 flag, the server's words), `reloadGallery()`.
- `vendor.service.ts`: `getProduct`; create and update map the answer.
- `vendor-images.ts`: `productSaveErrorMessage`, `isGalleryChanged`,
  `galleryItems`, `galleryThumb`, `pictureCount`.

### 3. Showing products

- New `product-cover.ts` (the card's picture and count) and
  `product-view.ts/.html/.css` (the gallery and the lightbox).
- On the vendor page and portal (`vendor-space-detail`), the Discover
  profile (`public-profile`) and the super admin's products
  (`admin-vendor-products.ts/.html`, `admin-vendors.css`): product cards
  with the cover and count, opening the product view.
- `media-lightbox.ts`: z-index 1100; its keys stop at it.

### 4. The old fields

- `vendor.model.ts`: `imageUrl`/`imagePublicId` gone from `VendorService`,
  `Product`, their DTOs and the public profile's services and products;
  `ProductImage`, `ProductImageInput`, `PRODUCT_IMAGE_LIMIT`; products have
  `images` and `coverImageUrl`.
- `vendor.service.ts`: `withoutOldImages`, `productGallery` (sorted by
  position, renumbered, cover from the server or the first),
  `normalizeProduct`; the public listing without public ids.
- `vendor-admin.service.ts`: the super admin's services and products the
  same way.

## Tests

- **New specs** (37 tests):
  - `vendor-space/product-gallery/product-gallery-editor.spec.ts` (13):
    several picked go one at a time with their own progress, and more
    picked while one is on its way still wait; Cancel stops it, releases
    its file and takes it off; thumbnails in order, Cover on the first,
    Move left/right with focus following (to the button still usable at
    an end) and the live text; dragging onto another; removing a saved
    and an uploaded picture; an untouched gallery unchanged (an older link
    kept with `publicId: null`); at 20 and past 20 before anything is
    sent; wrong format and size refused on their tile; a 429 stopping the
    queue with the server's words and Retry; closing releases unsaved
    uploads, and after a save none; a reload keeping the added ones; every
    control named, the picker multiple with the accepted formats.
  - `vendor-space/vendor-space-detail/vendor-space-detail.round-12.spec.ts`
    (16): a service card with name, category, description and hours and
    no picture even if an older answer has one; the service dialog with no
    upload and a save with no image field; product cards (cover, count,
    the default card, an older `imageUrl` not read); the product view's
    grid in order and the lightbox with arrows, keys and swipe, "3 / 12",
    Escape closing only it; creating with the whole ordered list and the
    answer replacing the local copy; no pictures, no `images`; untouched
    left out, reordered sent whole; an older link kept and removing the
    last sends `[]`; closing unsaved releases its uploads and the next
    product opens with only its own pictures; Save waits for uploads; the
    server's words for each of the four codes; 409 `VENDOR_MEDIA_CHANGED`
    and Reload pictures keeping what was typed and the new uploads.
  - `vendor-discovery/public-profile/public-profile.round-12.spec.ts` (3):
    no service picture; product cards; the gallery and the lightbox.
  - `core/services/vendor.service.gallery.spec.ts` (4): the gallery
    sorted and renumbered, public ids kept (null for an older link), the
    cover from the server or the first; the old fields stripped from an
    organisation's, the public and the super admin's reads.
  - `admin/vendors/admin-vendors.spec.ts` (1 new): the super admin's
    products with the cover and count, opening the gallery into the
    lightbox.
- **Changed specs:** `vendor-helpers.spec.ts` (an upload error with
  `images`; services without a picture and products with `images: []`;
  the source scan allows the stripping helper),
  `vendor-space-detail.round-5.spec.ts` and `vendor-space-detail.spec.ts`
  (the service and single product image tests removed),
  `public-profile.spec.ts` (Round 5's zoom now the vendor's picture only).
- **Related specs** (vendor space, discovery, portal, admin vendors,
  vendor services, the lightbox, tap targets, modals): 28 files, 344
  tests, all pass.
- **Revert-and-fail:** 47 mutations, each undoing one piece, all caught:
  services (the card's picture, the dialog's image field, the profile's
  picture); the editor (one at a time, also when picking during an
  upload; Cancel's stop and release; Cover; Move and its focus; the ends;
  drag; removal's release; the counter; the 20 limit and its message;
  format and size; the 429 stop; `changed`; release on close; the reload
  keeping new uploads; marked saved after a save); the dialog (`images`
  only when changed; never `imageUrl`; waiting while busy; the answer
  replacing the local copy; the server's words, and each of
  `VENDOR_MEDIA_INVALID`, `UPLOAD_NOT_FOUND`, `VENDOR_MEDIA_TOO_LARGE`
  kept out of the plain wording; the 409 alert; Reload pictures; the
  editor made with each opening); showing (the count, the cover, each of
  the four screens, the lightbox's start, Escape staying in it, the arrow
  keys, sorting, the cover's fallback, no public ids in the public
  listing, an older link's `null`); the old fields (stripped on read, the
  super admin's too). Five were first not proven: two needed stronger
  tests (picking during an upload; focus at the end of the row), two
  needed a mutation that compiles, and one was aimed at a code whose
  plain wording is the server's anyway (re-aimed at the three that
  differ). The sources checked identical afterwards. Run on mains power
  with the PC and screen kept awake.
- **Build:** `ng build` (production) clean, no warnings. **Spec
  typecheck:** `tsc -p tsconfig.spec.json --noEmit` clean.
- **Full suite** (mains power, kept awake): 366 files, 3750 tests, 0 failures
  (dev before this branch: 362 files, 3719 tests at Round 10).
- **Browser, mocked** (headless Chrome, before on dev and after, the same
  fixtures) at 360, 390 and 1280px: the vendor page's products, the
  dialog, the gallery, the lightbox, services, the Discover profile, the
  portal and the super admin's products. After: no sideways scrolling,
  nothing past the edge, no target under 44px; tiles 122px at 360 and
  137px at 390; keyboard focus shows a 3px ring; one Cover; "7 of 20";
  the lightbox "3 / 7", → "4 / 7", ← ← "2 / 7", a swipe "3 / 7", Escape
  closing only it and focus back on "View picture 3 of 7"; at 20 the
  notice; no service pictures. No console errors (one development-mode
  warning, below).
- **Real run** against a local backend on `feat/ticket-16-product-gallery`
  (5ae3019, a detached worktree; a test `.env` with throwaway Firebase,
  JWT, Paystack and Resend values and only the Cloudinary keys real; a
  scratch database `evelope_r12_scratch` with the migrations applied;
  the auth emulator stand-in), the real pages in Chrome at 390px by
  touch, real PNG and JPG files, uploads to Cloudinary. Only localhost
  and Cloudinary were reached.
  - A: a new product with five pictures picked at once: sent one at a
    time ("uploading, queued ×4"), five `VENDOR_PRODUCT` signatures with
    the space and service; "5 of 20", Cover on the first. Picture 3 moved
    left and picture 1 right (focus followed: "Move picture 2 left"), the
    4th removed ("4 of 20"), saved: `images` sent as the ordered list of
    `{ url, publicId }` (3, 1, 2, 5), no `imageUrl`/`imagePublicId`; the
    database rows in that order at positions 0–3; the removed upload
    released and already deleted by the storage worker; the card showed
    picture 3 and "4"; reopened in the same order with Cover on the
    first; saving it untouched left `images` out.
  - B: 17 more picked with 4 saved: "A product can have up to 20
    pictures, so 1 of the 17 you picked wasn't added." and "20 of 20"
    before anything was sent; 16 signatures asked for, each with the
    product; after five the limiter answered 429 (the account's 10 per 5
    minutes) and the queue stopped, every waiting picture saying "Too many
    upload requests. Please wait a few minutes and try again." with Retry,
    and no further signature asked for; saving kept the 9 that were in.
  - C (the backend restarted to reset its limiter, twice: ten fresh
    signatures were again not enough for the next eleven): filled to "20 of
    20"; one more picked: "This product already has 20 pictures, the most
    it can have. Remove one to add another." and no signature asked for;
    the last picture moved to the front by Move left; saved; the
    database: 20 rows at positions 0–19 in the dialog's order, every file
    attached to the product; the card's cover and "20"; the gallery "20
    pictures" in order; picture 3 opened the lightbox at "3 / 20" with the
    full picture from Cloudinary; → "4 / 20", ← ← "2 / 20", a swipe "3 /
    20"; Escape closed only the lightbox and focus went back to "View
    picture 3 of 20"; a second Escape closed the gallery; the Discover
    profile showed the cover and "20"; no sideways scrolling.
  - D: reopened, the 20 in the database's order with Cover on the first
    only; the super admin's products page (signed in as a super admin)
    showed the cover and "20", its gallery in the database's order and the
    lightbox at "12 / 20".
  - Clean-up: the 21 uploaded files deleted from Cloudinary through the
    backend's own client (20 deleted and the one already gone; nothing
    left under the run's folder), the backend and stand-in stopped, the
    scratch database dropped, the backend worktree removed. The backend's
    main checkout was not touched.

## Before and after

In `eventgenie-front/tmp/r12-screenshots/` (not in the repo), `before/`
(dev, 8ce5675) and `after/` from the same mocked responses (headless
Chrome; numbered placeholder pictures), each with `report.json`, and
`real/` from the real run:

- **The product dialog at 390:** before `dialog-390` (one "Image" upload,
  Replace and Remove); after `dialog-390` ("7 of 20", the grid, Cover,
  Move left/right and remove on each), `dialog-focus-390` (keyboard focus
  ring), `dialog-full-390` ("20 of 20" and the notice).
- **A gallery at 390:** before `products-390` (a small thumbnail above
  each product, zooming its one picture); after `products-390` (the cover card
  with "7") and `gallery-390` (the product view's grid).
- **The lightbox at 390:** before `lightbox-390` (the single product
  image zoomed); after `lightbox-390` ("3 / 7", arrows, over the gallery).
- Also at 360 and 1280: `products-*`, `dialog-*`, `lightbox-*`,
  `services-*` (before: the service picture; after: none), `profile-*`,
  `admin-products-*` (before: no pictures; after: cover and count),
  `portal-products-390`; after only: `profile-view-390`, `admin-view-390`.
- **Real run** (`real/`, 390px, the local backend and Cloudinary):
  `A1`–`A5` (five uploading one at a time, uploaded, reordered and one
  removed, the card, reopened), `B1`–`B2` (17 picked: 1 not added; the
  limiter's 429 on its tiles), `C1`–`C6` (20 of 20 and the notice,
  reopened, the card, the gallery, the lightbox at "3 / 20", the Discover
  profile), `D1`–`D3` (reopened against the database, the super admin's
  products and its lightbox), with `ui-A.log` to `ui-D.log`.

## Open items / next

- **Backend (done):** the upload signature limiter (10 per 5 minutes per
  person) was below the 20-picture gallery; backend 1127e05 (on
  `feat/ticket-16-product-gallery`, after this real run) gives
  `VENDOR_PRODUCT` signatures their own limit, 60 per 5 minutes. The real
  run above was against 5ae3019, before it.
- In development builds Angular warns (NG0913) when a lazy-loaded card
  picture is the largest thing on the screen, which a product cover now
  often is (`app-card-picture` loads lazily everywhere). Angular
  only makes this check in development builds; a warning, not an error. Unchanged here.
- Dragging to reorder is covered by the specs (HTML drag events) and was
  not driven in the real run, which used Move left/right by touch.
- Merge into dev together with the backend's `feat/ticket-16-product-gallery`.
