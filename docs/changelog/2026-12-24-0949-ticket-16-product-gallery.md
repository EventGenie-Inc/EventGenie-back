# Ticket 16, UI polish: Round 11 (backend), services without pictures, product galleries

## Ticket and round

Ticket 16, UI polish. Round 11, backend: a service takes no picture; a
product has a gallery of pictures. Paired with the Round 12 frontend: the
branch is pushed and merges into dev only when the frontend is ready (an old
frontend's single product image is refused).

## Branch

`feat/ticket-16-product-gallery`, from `dev` (d524e20, up to date with
`origin/dev`).

## Status

Done. Pushed, not merged (waits for the Round 12 frontend). 21 revert-and-fail
mutations caught, 1 equivalent; `npm run db:check-drift` passes; full suite
2,461 passed, only the 2 known db-guard failures. Decisions await Levy.
Follow-up (same day): product pictures have their own upload signature
limit, 60 per 5 minutes per user (decision 11).

## Brief

As given (2026-12-24), in short.

**Decided by Levy (24 Dec).** A service is the offer ("Graduation
photoshoots") and takes no picture. A product is an item under a service
("Graduation shoot at Wits") and has a gallery of up to 20 pictures (5 MB
each, the existing upload rules), in an order the vendor sets; the first is
the product's cover. Production has no vendor data; dev has test data.

**Audit first** (report, then stop if anything doesn't fit):

1. Where service images (`VendorService.imageUrl`, `imagePublicId`, Round 4)
   and product images (`Product.imageUrl`, `imagePublicId`) are written,
   read and retired, and how the upload flow (`acceptUpload`,
   `storedFileService`, retention) works for one image.
2. Every response carrying service or product images: tenant, discovery,
   public listing (`/public/v1`), profile, super admin, `cardImageUrl`.
3. Counts on the local database, and a read-only SQL query for Levy to run
   on dev: service rows with an image, product rows with an image.

**Build.**

4. Additive migration: a `ProductImage` table (id, productId, url,
   publicId, position, createdAt), indexed on (productId, position); each
   product's single image copied in at position 0; every service image's
   file retired through the stored-file path, as Round 4 retired extras; the
   old columns stay unused, dropped in the later clean-up.
5. Services: create and edit no longer accept an image; the image fields
   are ignored like unknown keys; no response carries them.
6. Products: create and edit take an ordered list of images (`{ url,
   publicId }` from the upload flow, at most 20); a save adds new ones,
   keeps existing ones, retires removed ones and stores the order; more than
   20, or an image that isn't an accepted upload for this vendor, is a 422.
   Responses carry `images: [{ url, position }]` sorted by position plus
   `coverImageUrl` (the first); the old single fields go. The old single
   `imageUrl` or `imagePublicId` on a product is a 422.
7. Discovery, the public API and the profile carry each product's images and
   `coverImageUrl`. The vendor's own image and `cardImageUrl` are unchanged.
8. Retention: archiving or deleting a product retires all its images; the
   existing retention job covers `ProductImage`.
9. `docs/public-api.md` for the new product shape.

**Tests** (revert-and-fail): the backfill to position 0; service images
retired, ignored on save and absent from responses; adding, re-ordering and
removing product images, removed files retired; the 20 limit and foreign
uploads refused; the old single fields refused with a 422; `coverImageUrl`;
discovery, public and profile shapes; retention on archive. Then the full
suite on mains power with the PC and screen kept awake (only the 2 known
db-guard failures), and `npm run db:check-drift`, with a test `.env` holding
no real keys.

## Audit summary

**1. Writes, reads and retirement (before this round).** One image each on
`VendorSpace`, `VendorService` and `Product` (`imageUrl`, `imagePublicId`;
Round 4), all through `vendor-images.service.ts`:

- *Signing* (`POST /api/uploads/signature`, purpose `VENDOR_SPACE`,
  `VENDOR_SERVICE` or `VENDOR_PRODUCT`): `requestUploadSignature` checks the
  vendors flag, the role, the space (own organisation; a vendor admin only
  their linked spaces), the plan (`assertVendorImagesAvailable`) and, for a
  product, its service (and product, if named), then
  `storedFileService.signUpload` writes a `StoredFile` row (SIGNED, kind,
  tenant, space, service, product) before anything reaches Cloudinary. The
  folder is `<env>/t/<tenant>/v/<space>/<listing|service|product>`.
- *Saving*: `planImage`, outside any transaction, refuses the old lists
  (422), keeps an unchanged image, removes on both null, else checks the URL
  is our Cloudinary delivery URL for exactly that public id and calls
  `storedFileService.acceptUpload` (the row must be this tenant's, this kind,
  SIGNED or UPLOADED, signed for this space and this service or product or
  none yet; Cloudinary's own size, an oversized file requested for deletion,
  5 MB for vendor kinds). `applyImage`, inside the save's transaction,
  `attach`es the new file (ATTACHED, owner columns set; 409 if used
  meanwhile) and `requestDeletion`s the replaced or removed one
  (DELETE_REQUESTED; the storage worker deletes the Cloudinary file).
  Callers: `vendor.service.ts` create and update of a space, a service and a
  product.
- *Retirement on archive*: archiving a space, service or product sets
  `archivedAt` and requests its unsaved uploads at once
  (`requestUnsavedForArchive`); its saved images stay 30 days. Storage
  retention rule 6 (`storage-retention.service.ts` `claimVendorImagesDue`,
  `vendor.repository.ts` `findArchivedWithImages` and the
  `claimArchived*Images` functions) then finds owners with an
  `imagePublicId` on themselves or below them, clears the columns under a
  re-check that it is still archived from that moment, and
  `requestVendorFiles` every vendor file of the owner. There is no product
  delete route: `DELETE …/products/:id` archives.

**2. Responses carrying service or product images.**

- Tenant and vendor admin (`vendor.repository.ts`): `GET /api/vendors/:id`
  (services with products), `GET …/services`, `GET …/services/:id` (with
  products), `GET …/products`, `GET …/products/:id`, and the create, update
  and reactivate answers: `imageUrl` and `imagePublicId` on services and
  products. Space lists (`GET /api/vendors`, `/mine`) carry services but no
  products.
- Discovery (`vendor-discovery.ts`, one select): browse, nearby, an event's
  nearby, `GET /api/vendors/discover/:id` (the profile), and Ticket 18's
  `GET /public/v1/vendors` and `/vendors/:id` (the same engine, `WEBSITE`
  audience): `imageUrl` on each service and product (never a public id).
- Super admin (`vendor-admin.repository.ts`/`.service.ts`):
  `GET /api/admin/vendors/:id` (services with products),
  `…/services`, `…/services/:serviceId/products`: `imageUrl` and
  `imagePublicId` on services and products.
- `cardImageUrl` (tenant lists, `/mine`, the super admin list and detail) is
  the space's own `imageUrl` only: no service or product picture feeds it.

**3. Counts.** The only local database is the test one, `evelope_test`: 0
services and 0 products (so 0 with an image), 0 kept `VENDOR_SERVICE` or
`VENDOR_PRODUCT` files. (It also lacks dev's merged
`20261223223000_ticket_16_service_hours`, so this round ran on a scratch
database; see Tests.) The read-only query for dev, checked against the local
database:

```sql
-- Ticket 16, Round 11 audit: read-only. Service and product rows with an
-- image, and the vendor files the migration would retire or keep.
BEGIN READ ONLY;

SELECT 'VendorService' AS model,
       count(*) AS rows_total,
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL OR "imagePublicId" IS NOT NULL) AS with_image,
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL AND "imagePublicId" IS NOT NULL) AS link_and_public_id,
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL AND "imagePublicId" IS NULL) AS link_only,
       count(*) FILTER (WHERE "imageUrl" IS NULL AND "imagePublicId" IS NOT NULL) AS public_id_only,
       count(*) FILTER (WHERE "isArchived" AND ("imageUrl" IS NOT NULL OR "imagePublicId" IS NOT NULL)) AS archived_with_image
FROM "VendorService"
UNION ALL
SELECT 'Product',
       count(*),
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL OR "imagePublicId" IS NOT NULL),
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL AND "imagePublicId" IS NOT NULL),
       count(*) FILTER (WHERE "imageUrl" IS NOT NULL AND "imagePublicId" IS NULL),
       count(*) FILTER (WHERE "imageUrl" IS NULL AND "imagePublicId" IS NOT NULL),
       count(*) FILTER (WHERE "isArchived" AND ("imageUrl" IS NOT NULL OR "imagePublicId" IS NOT NULL))
FROM "Product";

-- Vendor files still kept, by kind and status (every VENDOR_SERVICE one here
-- is retired by the migration).
SELECT "kind", "status", count(*) AS files
FROM "StoredFile"
WHERE "kind" IN ('VENDOR_SERVICE', 'VENDOR_PRODUCT')
  AND "status" IN ('SIGNED', 'UPLOADED', 'ATTACHED')
GROUP BY "kind", "status"
ORDER BY "kind", "status";

ROLLBACK;
```

`public_id_only` products get no gallery row (there is no link to show);
`link_only` ones get a row with no public id.

Nothing in the audit contradicted the brief, so the build went ahead.

## Decisions

All 2026-12-24, by Claude within the brief unless marked; for Levy to
confirm.

1. **The management reads carry each picture's `publicId` too**
   (`images: [{ url, publicId, position }]`): the organisation's, the vendor
   admin's and the super admin's. A save keeps a picture by sending it back,
   and the existing single image already carried `imagePublicId` there.
   Discovery, the profile and the public API carry `{ url, position }` only,
   as the brief says (never a public id in the public listing).
2. **A save sends the whole gallery** as `images` (create and edit); left out
   on an edit, the gallery is kept; `[]` removes every picture. A kept
   picture is matched by its `publicId` and must come back with its own
   `url` (else 422). Kept pictures keep their rows; positions are rewritten
   0, 1, 2 … in the order sent.
3. **An older product's link with no public id** (copied from
   `Product.imageUrl` with a null `imagePublicId`) is kept by sending
   `{ url, publicId: null }` back; a bare link that isn't already on the
   product is refused. Removing it retires nothing (it isn't one of our
   files).
4. **Error codes.** 422 `VENDOR_MEDIA_LIMIT` for more than 20 (new code, so
   the frontend can word it); 422 `VENDOR_MEDIA_INVALID` for the old single
   fields or lists, a list that isn't `[{ url, publicId }]`, a picture twice,
   or a link that isn't the upload's own; 422 `UPLOAD_NOT_FOUND` (the
   existing upload refusal) for an upload that isn't this product's (another
   organisation's, another service's, the listing's, another product's
   saved picture); 422 `VENDOR_MEDIA_TOO_LARGE` over 5 MB, as before. Every
   shape check runs before anything is measured.
5. **A gallery changed between a save's checks and its write is a 409
   `VENDOR_MEDIA_CHANGED`**, nothing saved: the save re-reads the rows under
   the product row's lock and compares. Without it two saves at once could
   each keep a picture the other removed (its file then retired while still
   shown).
6. **Signing a `VENDOR_SERVICE` upload is refused** (422
   `VENDOR_UPLOAD_INVALID`, "A service doesn't take a picture. Add pictures
   to its products instead."), checked after the space and plan checks, so
   another organisation's space is still a 404. Nothing could save one, and
   an unsaved upload would only wait for the unsaved-upload sweep. (Beyond
   the brief's words; follows from "takes no picture".)
7. **The migration retires every kept `VENDOR_SERVICE` file**, saved or not
   (SIGNED, UPLOADED, ATTACHED), not only those named by a service's
   `imagePublicId`, guarded so a file some product or space shows is never
   touched. The service columns keep their (now unused) values until the
   clean-up, like Round 4's lists.
8. **`ProductImage` rows are hard-deleted** when a save leaves them out and
   when retention purges an archived owner (a documented exception in
   STEERING "Soft delete", like `Attendance`); the FK cascades from
   `Product`, which is never deleted by product code (test fixtures are).
   No unique index on `publicId` (a backfill of dev's hand-set data must not
   fail on a shared link); `acceptUpload` already lets a file be attached
   once.
9. **Retention.** Archiving a product keeps its gallery for 30 days (a
   restore brings it back), as Round 4's images; then rule 6 deletes its
   rows and requests every vendor file of it. An archived space or service
   takes its products' galleries with it. Rule 6 no longer looks at a
   service's own image (there is none) or a product's old single fields.
   The claim's row lock is an update writing `archivedAt` as it is (it used
   to clear the image columns).
10. **`docs/public-api.md`** also loses the stale `operatingDays` and
    `operatingHours` (gone since Round 8) for `operatingSchedule`.
11. **Upload signature limit for product pictures** (follow-up, asked by
    Levy). The signature limit, 10 per 5 minutes per user, stopped a vendor
    filling a 20-picture gallery. `POST /api/uploads/signature` with
    `purpose: 'VENDOR_PRODUCT'` now counts against its own budget, 60 per 5
    minutes per user (a full gallery plus retries); every other kind keeps
    the 10, on a budget of its own, so filling a gallery never uses it up.
    Both numbers are in `rate-limit.middleware.ts` with the other limits
    (`PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN`,
    `UPLOAD_SIGNATURES_PER_5_MIN`). Only that route picks by purpose: the
    event cover's and logo's routes using `uploadSignatureLimiter` never read
    one, so a purpose in their body changes nothing.

## Changes

- `prisma/schema.prisma`, migration
  `20261224100000_ticket_16_product_gallery`: the `ProductImage` table and
  index, the backfill, the service-file retirement (see the migration's
  header). Comments on the unused columns.
- `src/modules/vendor/vendor.repository.ts`: `OLD_SERVICE_FIELDS` now omits
  a service's image too; `OLD_PRODUCT_FIELDS`; `PRODUCT_IMAGE_LIMIT`,
  `productImagesInclude`, `withProductImages` (images and
  `coverImageUrl`) on every product read; `findProductImageRows`,
  `replaceProductImages`; service and product writes no longer take an
  image; rule 6's queries and claims on galleries.
- `src/modules/vendor/vendor-images.service.ts`: `planProductImages` and
  `applyProductImages`; `VENDOR_SERVICE` signing refused; header updated.
  `planImage`/`applyImage` now serve spaces only.
- `src/modules/vendor/vendor.service.ts`: services drop image fields
  (`withoutServiceImage`); products save their gallery and answer with it.
- `src/modules/vendor/vendor.types.ts`: DTOs (`images`, no service image),
  `VENDOR_MEDIA_LIMIT`, `VENDOR_MEDIA_CHANGED`.
- `src/modules/vendor/vendor-discovery.ts`: products' `images` (url,
  position) and `coverImageUrl`; no service `imageUrl`.
- `src/modules/vendor/vendor-admin.repository.ts`, `vendor-admin.service.ts`:
  the super admin's products with their galleries.
- `src/modules/storage-retention/storage-retention.service.ts`: rule 6's
  comment.
- `docs/public-api.md`, `STEERING.md` (the hard-delete exception, the index
  line).
- Follow-up: `src/shared/middleware/rate-limit.middleware.ts`
  (`UPLOAD_SIGNATURES_PER_5_MIN`, `PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN`,
  `productImageUploadSignatureLimiter`, `uploadSignatureLimiterByPurpose`)
  and `src/modules/upload/upload.router.ts` (the signature route picks its
  limiter by purpose).
- Tests: `tests/vendor/ticket-16-product-gallery.test.ts` (new);
  `vendor-images.test.ts` (Round 4's service and product single-image tests
  moved here, the response check now expects no picture on a bare service and
  a product cover), `vendor-admins.test.ts` and
  `vendor-public-profile.test.ts` (the listing's product shape).

## Tests

**New:** `tests/vendor/ticket-16-product-gallery.test.ts`, 13 tests: the
migration's own data statements in a rolled-back transaction (backfill to
position 0, an older link with no public id, archived products, none, an
existing gallery skipped, run twice; every kept service file retired, product
and listing files untouched); a service ignores image fields on create and
edit and no tenant, vendor admin, super admin or discovery answer carries
them; service signing refused; add, keep (same rows), re-order, remove
(retired), left out keeps, `[]` clears, `coverImageUrl`; an older link kept
and dropped, a bare new link refused; 20 taken and 21 refused on create and
edit with nothing measured; foreign uploads (another organisation, another
service, the listing, another product's picture), a mismatched link, a kept
picture's link changed, duplicates and bad shapes refused; the old single
fields and lists refused on create and edit; the 409 when the gallery changed
meanwhile; the gallery's shape in the profile, browse, nearby, the public list
and the public profile (url and position only, no public id), with the space
image and `cardImageUrl` unchanged, and the management reads with
`publicId`; retention at 29 and 31 days for an archived product and with an
archived space.

**Revert-and-fail** (each mutation in the no-keys copy, the new file run):
M1 backfill at position 1, M2 backfill skips link-only products, M3 only
ATTACHED service files retired, M4 service responses carry `imageUrl`, M6
service signing allowed, M7 removed files not retired, M8 order not stored,
M9 no 20 limit, M10 new pictures not checked as uploads, M11 old single fields
accepted, M12 cover is the last picture, M13 public listing shows
`publicId`, M14 public listing without `coverImageUrl`, M15 retention
ignores galleries, M16 retention keeps gallery rows, M17 space retention
skips galleries, M18 no changed-meanwhile check, M19 duplicates accepted:
all caught. M5 (the service save writes a sent image, in the service layer
only) was **equivalent**: the repository writes named fields only, so the
other layer still held. M5b and M5c remove both layers (edit and create):
both caught.

**Suites:** vendor, public API, storage and storage retention, 16 files, 277
passed. `npm run db:check-drift`: no drift.

**Full suite** in a copy of the tree with a test `.env` holding no real
keys, on a fresh scratch database (`evelope_test_r11`, every migration
deployed; the shared `evelope_test` lacks dev's merged
`20261223223000_ticket_16_service_hours` and was left as it is), on mains
power (100%), kept awake (SetThreadExecutionState took): 229 files (226
passed, 1 failed, 2 skipped), 2,461 tests passed, 2 failed, 10 skipped,
12.7 minutes. The 2 failures are the known `tests/auth/db-guard.test.ts`
ones. No sleep events (506/507/42) during the run (one standby ended at 10:03,
before it started at 10:07).

**Follow-up, the product picture limit:**
`tests/vendor/product-image-signature-limit.test.ts` (new, 4 tests, in
order): the two limits are 60 and 10; 21 product signatures in a row
succeed; 10 listing signatures succeed and the 11th is a 429, with the product
budget untouched; product signatures succeed up to 60 and the 61st is a 429,
while another user still gets one. Revert-and-fail: the route back on the
shared limiter fails at product signature 11; every purpose on the product
budget fails the listing's 429. Both caught, the restored code passes. Suites
run after it (the same no-keys copy and scratch database): `tests/vendor`,
`tests/storage` and every file calling an upload signature route (feedback
logo, invitation design and canvas, starters, custom tiers, media retention,
Memory Hub guest uploads, registration approval, archived invites): 24 files,
377 passed. `tsc --noEmit` clean.

## Notes for the frontend (Round 12)

- **Services:** no picture anywhere. Drop the service image upload, field
  and display. Signing `purpose: 'VENDOR_SERVICE'` is now a 422
  `VENDOR_UPLOAD_INVALID`; a service save that still sends `imageUrl` or
  `imagePublicId` is accepted and the fields ignored.
- **Products, saving:** send `images`, the whole ordered list, on create
  and edit: `[{ url, publicId }]`, at most 20. Upload each new picture as
  today (`purpose: 'VENDOR_PRODUCT'`, `vendorSpaceId`, `vendorServiceId`,
  and `vendorProductId` when editing an existing product), then put its
  `{ url, publicId }` in the list. To keep a picture, send back the
  `{ url, publicId }` the product's read gave you (an older link comes with
  `publicId: null`; send it as it is). To remove one, leave it out; `[]`
  removes all. Leave `images` out to keep the gallery as it is. Order is
  the list's order; the first is the cover.
- **Never send** `imageUrl`, `imagePublicId`, `imageUrls` or
  `imagePublicIds` on a product: each is a 422 `VENDOR_MEDIA_INVALID`.
- **Errors to show as the server words them:** 422 `VENDOR_MEDIA_LIMIT`
  (over 20), `VENDOR_MEDIA_INVALID`, `UPLOAD_NOT_FOUND`,
  `VENDOR_MEDIA_TOO_LARGE`; 409 `UPLOAD_ALREADY_USED`; 409
  `VENDOR_MEDIA_CHANGED` (someone else changed the pictures: reload the
  product and let the vendor save again).
- **Products, reading:** every product (tenant, vendor admin, super admin)
  has `images: [{ url, publicId, position }]` sorted by position and
  `coverImageUrl` (the first `url`, or `null` for the default). Discovery,
  the profile and the public API give `images: [{ url, position }]` and
  `coverImageUrl`. `imageUrl`/`imagePublicId` are gone from products and
  services.
- **Upload limit:** product picture signatures allow 60 per 5 minutes per
  user (the rest stay at 10). A 429 reads "Too many upload requests. Please
  wait a few minutes and try again."; show it as it is.
- **Unchanged:** the vendor's own `imageUrl`/`imagePublicId` and
  `cardImageUrl`.
- The save's answer (201 or 200) is the product with its gallery: replace
  the local copy with it.

## Open items / next

- Levy: run the audit SQL on dev before the merge (production has no vendor
  data), and confirm decisions 1 to 11.
- Merge into dev together with the Round 12 frontend.
- The later clean-up drops `VendorService.imageUrl`/`imagePublicId`,
  `Product.imageUrl`/`imagePublicId` and the older lists on all three
  models.
