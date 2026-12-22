# Ticket 16, UI polish: Round 4 (backend), one image per vendor record

## Ticket and round

Ticket 16, UI polish. Round 4, backend: one image per vendor space, service
and product, in single text fields (`imageUrl`, `imagePublicId`) as event
covers already are. Asked for by Levy earlier and not done until now; done
while there is little data.

## Branch

`feat/ticket-16-single-image-fields`, from `dev` (a6c5d19, up to date with
`origin/dev`, Round 1 merged).

## Status

Done, not committed. Full suite 2,290 passed, only the 2 known db-guard failures; 21
revert-and-fail mutations all caught; `npm run db:check-drift` passes.
Decisions 1 to 8 confirmed by Levy (2026-12-22). Committed and pushed;
not merged: it merges into dev together with the Round 5 frontend (the old
lists are refused). The dev and production counts await Levy.

## Brief

As given (2026-12-22), in short.

**Audit first** (report, then stop if anything doesn't fit):

1. Every model with list image fields, how each is written and read:
   uploads (`acceptUpload`, `storedFileService`), the Cloudinary retention
   job, the public vendor profile, browse, nearby and discover, the super
   admin routes and Round 1's `cardImageUrl`.
2. Counts on the local database, and a read-only SQL query Levy can run on
   dev and production: rows per model with 0, 1, and 2 or more images.
3. What happens to images beyond the first: which records they belong to,
   and whether the retention job would clean their files or orphan them.

**Build.**

4. An additive migration: nullable `imageUrl` and `imagePublicId` on each
   model, filled from the first item of each list in the same migration.
   The old lists stay, unused, to be dropped later with `maxGuestsPerEvent`
   and the priority columns.
5. Every write and read on the single fields: uploads set or replace the
   one image; replacing or removing it retires the old file through the
   stored-file and retention path; responses return `imageUrl` and
   `cardImageUrl` uses it. No code reads or writes the old lists.
6. Images beyond the first: out of every response, listed here with the
   counts, and their Cloudinary files retired as a removed image's are.
   If the existing path can't do that safely, stop and report.
7. The website: every public and tenant vendor response returns it
   (already validated, http and https only); add it where it is missing.

**Tests** (revert-and-fail): the backfill takes the first image; uploads
set or replace the image and retire the old file; removal clears it; no
response has the old lists; `cardImageUrl` uses the single field; extra
images are retired; the website where expected. Then the full suite on
mains power, kept awake (only the 2 known db-guard failures), and
`npm run db:check-drift`.

## Audit summary

**1. List image fields.** Three models, nothing else: `VendorSpace`,
`VendorService` and `Product`, each with `imageUrls String[]` and
`imagePublicIds String[]` (positional pairs, default empty).
`Product.imageUrls` is older (20260801103633, links only); the public ids
and the other four columns came with `20261213120000_vendor_restore_requests_and_media`.
(`canvas-document-validation.util.ts` has `imageUrls`/`imagePublicIds`
too, but as a parsed design document's fields, not columns: untouched.)
`Event.coverImageUrl`/`coverImagePublicId` and `InvitationDesign.imageUrl`
were already single.

- Writes: `vendor-images.service.ts`'s `planImages` (outside the
  transaction: the two arrays checked as pairs, at most 8, each new public
  id's link checked against our Cloudinary delivery URL, then
  `storedFileService.acceptUpload` for its kind, organisation, space and
  service or product) and `applyImages` (inside the save's transaction:
  `storedFileService.attach` sets the StoredFile's vendor owner columns,
  and the ids the save drops are requested for deletion with
  `storedFileService.requestDeletion`). Used by create and update of a
  space, service and product (`vendor.service.ts`), written by
  `vendor.repository.ts`.
- Signing (`requestUploadSignature`): one StoredFile per upload, its folder
  from the owner; nothing list-shaped. Unchanged.
- Retention (rule 6, `storage-retention.service.ts`):
  `findArchivedWithImages` finds archived owners whose `imagePublicIds` is
  non-empty; the claim empties the lists; `requestVendorFiles` requests
  every vendor StoredFile of that owner still kept, by its owner columns,
  not by the lists. The unsaved-uploads sweep only takes SIGNED and
  UPLOADED files.
- Reads: management responses (`GET /api/vendors`, `/mine`, `/:id`,
  create, update, archive; services and products, list, one, create,
  update, reactivate) returned whole rows, so both lists. The public
  listing (`publicListingSelect`: nearby, the event's nearby, browse,
  `GET /api/vendors/discover/:id`) selected `imageUrls` for the space, its
  services and their products, never the public ids. The super admin's
  list selected `imageUrls` only to make `cardImageUrl`; its detail,
  services and products returned whole rows. `cardImageUrl` (Round 1) was
  `imageUrls[0]`.

**2. Counts.** The local test database (`evelope_test`, the only local
one) has no vendor rows at all: 0 spaces, 0 services, 0 products, 0
vendor StoredFiles (the tests clean up). Dev and production are for Levy
to count with the read-only queries below (`BEGIN READ ONLY` is safe to
wrap them in). The first gives, per model, the rows with 0, 1 and 2 or
more images, the images beyond the first, rows whose two lists differ in
length, and archived rows with 2 or more. The second lists every image
beyond the first with its StoredFile's status (a null status: no row, so
nothing could ever delete it).

```sql
SELECT model,
       count(*)                                                     AS rows,
       count(*) FILTER (WHERE n_urls = 0)                           AS zero_images,
       count(*) FILTER (WHERE n_urls = 1)                           AS one_image,
       count(*) FILTER (WHERE n_urls >= 2)                          AS two_or_more,
       coalesce(sum(greatest(n_urls - 1, 0)), 0)                    AS images_beyond_first,
       count(*) FILTER (WHERE n_urls <> n_ids)                      AS urls_ids_mismatched,
       count(*) FILTER (WHERE n_urls >= 2 AND "isArchived")         AS two_or_more_archived
FROM (
  SELECT 'VendorSpace' AS model, coalesce(cardinality("imageUrls"), 0) AS n_urls, coalesce(cardinality("imagePublicIds"), 0) AS n_ids, "isArchived" FROM "VendorSpace"
  UNION ALL
  SELECT 'VendorService', coalesce(cardinality("imageUrls"), 0), coalesce(cardinality("imagePublicIds"), 0), "isArchived" FROM "VendorService"
  UNION ALL
  SELECT 'Product', coalesce(cardinality("imageUrls"), 0), coalesce(cardinality("imagePublicIds"), 0), "isArchived" FROM "Product"
) t
GROUP BY model
ORDER BY model;

WITH extras AS (
  SELECT 'VendorSpace' AS model, s.id, p.public_id, p.ord FROM "VendorSpace" s, unnest(s."imagePublicIds") WITH ORDINALITY AS p(public_id, ord) WHERE p.ord > 1
  UNION ALL
  SELECT 'VendorService', v.id, p.public_id, p.ord FROM "VendorService" v, unnest(v."imagePublicIds") WITH ORDINALITY AS p(public_id, ord) WHERE p.ord > 1
  UNION ALL
  SELECT 'Product', r.id, p.public_id, p.ord FROM "Product" r, unnest(r."imagePublicIds") WITH ORDINALITY AS p(public_id, ord) WHERE p.ord > 1
)
SELECT e.model, e.id AS record_id, e.ord AS position, e.public_id, f.status AS file_status, f.kind AS file_kind
FROM extras e
LEFT JOIN "StoredFile" f ON f."publicId" = e.public_id
ORDER BY e.model, e.id, e.ord;
```

Both must be run **before** the migration is deployed: afterwards the
second query still lists the extras (the old lists stay) but their files
show `DELETE_REQUESTED` or `DELETED`.

**3. Images beyond the first.** They belong to the space, service or
product whose list holds them; each has its own StoredFile (every public
id came through `acceptUpload` and `attach`, which set the file's vendor
owner columns). Before this round:

- on an **archived** owner, the retention job already cleaned them: after
  30 days `requestVendorFiles` requests every vendor file of the owner by
  its owner columns, listed or not;
- on an **active** owner, nothing would: once the code stopped reading the
  lists they would stay ATTACHED in Cloudinary for ever (the unsaved sweep
  only takes SIGNED and UPLOADED files, and the archive purge only runs
  for archived owners). So they are retired now, in the migration.
- A `Product.imageUrls` link from before public ids (no StoredFile) is not
  one of our files: nothing to delete, and nothing is.

The existing path can do it safely: retiring a file is only a status change
on its StoredFile (`requestDeletion`: `DELETE_REQUESTED`,
`deleteRequestedAt`, `nextDeleteAttemptAt` null, only while SIGNED,
UPLOADED or ATTACHED); the storage worker deletes it on its schedule and
retries failures. So nothing blocked the build.

**Counts of the extras on dev and production: not known yet** (no access
from here; the local database has none). Levy, please run the two queries
above on dev and production before deploying and add the results here:

| Database   | Model         | 0 | 1 | 2+ | beyond first | mismatched |
| ---------- | ------------- | - | - | -- | ------------ | ---------- |
| dev        | VendorSpace   |   |   |    |              |            |
| dev        | VendorService |   |   |    |              |            |
| dev        | Product       |   |   |    |              |            |
| production | VendorSpace   |   |   |    |              |            |
| production | VendorService |   |   |    |              |            |
| production | Product       |   |   |    |              |            |

**The website (7).** Every tenant response already had it (whole rows:
the lists, one space, `/mine`, create, update). The public listing has it
only when the space's `showWebsite` switch is on and the saved value passes
today's http/https rule (Levy, 2026-12-14 and 2026-12-15): kept as
decided, not changed. Missing only from the super admin's list
(`GET /api/admin/vendors`): added. The detail already had it. Services and
products have no website of their own; the public listing carries them
inside their space.

## Decisions

1. **The backfill pairs a public id only with its own link** (2026-12-22,
   Claude, for Levy to confirm). The first public id is taken only when the
   two lists are the same length. An older product whose links predate
   public ids keeps its first link with no public id (like a pasted cover
   link). Lists of different lengths with public ids can't come from the
   code (every save since public ids existed writes them in pairs); the
   first query's `urls_ids_mismatched` shows whether any exist.
2. **Extra images are retired in the migration, in SQL** (2026-12-22,
   Claude, for Levy to confirm): the same change `requestDeletion` makes,
   in the same transaction as the backfill, for each file that is that
   kind, that organisation's and that space's (as `applyImages` matched a
   dropped image), still kept, and not any record's image after the
   backfill. Archived owners' extras too (their 30 days would have taken
   them anyway). The worker deletes the files; nothing calls Cloudinary in
   the migration.
3. **The old lists are refused in a request** (2026-12-22, Claude, for Levy
   to confirm): a body still sending `imageUrls` or `imagePublicIds` gets
   422 `VENDOR_MEDIA_INVALID` ("A listing has one image now: send imageUrl
   and imagePublicId instead of imageUrls and imagePublicIds."), so a
   frontend not yet updated fails loudly instead of silently losing its
   images. **Deploy the frontend with this.**
4. **The request shape is the cover's**: `imageUrl` and `imagePublicId`
   together. Both strings set or replace the image; both null remove it;
   left out, it is unchanged; sent back unchanged, it isn't checked again.
   Anything else (one without the other) is 422 `VENDOR_MEDIA_INVALID`.
5. **The old lists are left out of every vendor query** (`omit`), not only
   the responses, so no code can read them and the types say so.
6. **Management responses carry `imagePublicId`** (as they carried
   `imagePublicIds`), so the vendor's own screens can send the image back
   unchanged. The public listing never does; the super admin's list only
   gives `cardImageUrl`.
7. **`VENDOR_MEDIA_MAX_IMAGES` and `VENDOR_MEDIA_TOO_MANY` removed**: one
   image can't be too many.
8. **The super admin's list gains `website`** (the brief's point 7 asks for
   public and tenant responses; this was the only vendor response without
   it).

9. **Decisions 1 to 8 confirmed** (2026-12-22, Levy). This round is paired
   with the Round 5 frontend: merged into dev together, not before.

## Changes

- `prisma/migrations/20261222200000_ticket_16_single_image_fields/migration.sql`
  (new): the six nullable columns, the backfill, the retirement.
- `prisma/schema.prisma`: `imageUrl` and `imagePublicId` on `VendorSpace`,
  `VendorService` and `Product`; the lists kept, marked unused.
- `src/modules/vendor/vendor-images.service.ts`: `planImage` and
  `applyImage` (one image; the old lists refused) replace `planImages` and
  `applyImages`.
- `src/modules/vendor/vendor.repository.ts`: `VendorImage`; writes the
  single fields; `OLD_IMAGE_LISTS` omitted from every space, service and
  product read and write; the public listing selects `imageUrl` for the
  space, its services and their products; `vendorCardImageUrl` is
  `imageUrl`; the retention read and claims use the single fields.
- `src/modules/vendor/vendor-admin.repository.ts`, `vendor-admin.service.ts`:
  the list selects `imageUrl` (for `cardImageUrl`) and `website`; the
  detail, services and products omit the old lists.
- `src/modules/vendor/vendor.service.ts`, `vendor.types.ts`,
  `vendor.router.ts`, `src/modules/upload/upload-constants.ts`: the calls,
  DTOs, comments and the removed constant and code.
- `documentation-generator/api-doc.cjs`, `erd-doc.cjs`: the product's image
  fields.

## Tests

New:

- `tests/vendor/ticket-16-single-image-backfill.test.ts`: the migration's
  own data statements (read from the file), run on records that still hold
  the old lists, inside a transaction rolled back at the end. Checks: the
  first image of a space (three images), a service (two, plus a third that
  is a sibling service's image) and a product (two); an older product's
  links with no public ids keep the first link and no public id; a space
  with no images stays empty; the old lists are left as they were; the
  first images' files stay ATTACHED; every other one is `DELETE_REQUESTED`
  with `deleteRequestedAt` set and `nextDeleteAttemptAt` null; the
  sibling's image and another organisation's file named in a space's list
  are not touched; after the rollback the database is as it was.
- `tests/vendor/vendor-images.test.ts`, "one image per space, service and
  product": a space's image set, replaced (old file retired, new one
  ATTACHED to the space) and removed (retired, both fields null); the same
  for a service (created with its image) and a product (created with its
  image, replaced with one signed for it); the old lists, an empty pair of
  lists, the lists beside the new fields, and every half image (one field
  only, or one null) refused with 422 `VENDOR_MEDIA_INVALID`, nothing saved
  and the upload untouched; 16 tenant, vendor and super admin responses
  (lists, `/mine`, one space, updates, services, products, the admin list,
  detail, services and products) with no `imageUrls` or `imagePublicIds`
  and not the old list's image, each with the single field (the admin
  list as `cardImageUrl`), and every space response with its website.

Changed to the single fields: `ticket-16-vendors.test.ts` (the cards: the
old lists hold a different first image, so `cardImageUrl` must be the
single field's; the admin list's keys gain `website`),
`vendor-admins.test.ts` and `vendor-public-profile.test.ts` (the public
listing's keys are `imageUrl` for the space, its services and products;
the old lists set with a marker that must never appear),
`vendor-archive-retention.test.ts` (rule 6 clears the single fields) and
the earlier saving tests in `vendor-images.test.ts` (the 8-image test
removed with the limit). `tests/vendor/helpers.ts`' `createSpace` takes
`imageUrl`/`imagePublicId`, and `oldImageLists` for those tests.

**Revert-and-fail: 21 mutations, all caught** (each applied alone, its
test files run, the file restored):

| # | Mutation | Caught by |
| - | -------- | --------- |
| 0 | the space backfill takes the 2nd item | backfill test |
| 1 | the product backfill writes null | backfill test |
| 2 | extras' files left ATTACHED | backfill test |
| 3 | a service's extras never listed | backfill test |
| 4 | the "some record's image now" guard dropped | backfill test (the sibling's file) |
| 5 | the organisation and space match dropped | backfill test (the other organisation's file) |
| 6 | a replaced or removed image's file not requested | 4 tests in vendor-images |
| 7 | a replacement keeps the old file | 3 tests |
| 8 | a removal keeps the old file | 4 tests |
| 9 | a new image not attached | 7 tests |
| 10 | the old lists accepted silently | the refusal test |
| 11 | half an image taken as a removal | the refusal test |
| 12 | the image not written | 5 tests |
| 13 | `cardImageUrl` from the old list | 2 tests in ticket-16-vendors |
| 14 | the old lists back in a space's detail | the responses test |
| 15 | the old lists back in a product list | the responses test |
| 16 | the old lists back in the admin's products | the responses test |
| 17 | `website` missing from the admin list | 2 tests |
| 18 | the public listing without `imageUrl` | 2 tests (public profile, search) |
| 19 | the archived purge leaves the image | rule 6 test |
| 20 | the archived purge never finds the image | rule 6 test |

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly). The migration was applied to `evelope_test`
with `prisma migrate deploy`.

**Full suite** (2026-12-22, 20:21 to 20:39 SAST, on mains power, kept awake;
no sleep events 506, 507 or 42 in that window): 217 files (214 passed, 1
failed, 2 skipped), 2,302 tests: 2,290 passed, 10 skipped, 2 failed, the
known `tests/auth/db-guard.test.ts` pair (`DATABASE_URL` unset locally).

## Notes for the frontend (the new field names)

- **Space, service, product (tenant and vendor screens):** `imageUrl`
  (string or null) and `imagePublicId` (string or null) replace
  `imageUrls` and `imagePublicIds`. Responses no longer carry the lists.
- **Saving:** send `imageUrl` and `imagePublicId` together (from the
  upload's signature and Cloudinary's answer, as before); both null to
  remove the image; leave both out to keep it. Sending `imageUrls` or
  `imagePublicIds` is now a 422 `VENDOR_MEDIA_INVALID`. One upload per
  record: the uploader should take one file, not several.
- **Public listing** (nearby, event nearby, browse, discover/:id): the
  space, each service and each product has `imageUrl` (string or null)
  instead of `imageUrls`; still no public ids.
- **Cards:** `cardImageUrl` is unchanged in name and meaning (the space's
  image, else null).
- **Super admin:** the list items gain `website`; detail, services and
  products have `imageUrl`/`imagePublicId` instead of the lists.
- `VENDOR_MEDIA_TOO_MANY` no longer exists.

## Follow-up: dev's hand-added single columns (2026-12-22)

Levy found that dev already has `imageUrl` and `imagePublicId` (text) on
`VendorSpace` and `Product`, added by hand with data in them: VendorSpace
7 rows, 2 with `imageUrl` set; Product 4 rows, all 4 with `imageUrl` set.
`VendorService` has neither column. Production has no vendor data (ignored).
As first written, the migration would have failed on dev (`ADD COLUMN` of
an existing column) and its backfill would have overwritten those values.

**Decisions (Levy, 2026-12-22)**, added to decisions 1 to 9, replacing none:

10. **Existing single values win**: a row whose `imageUrl` or
    `imagePublicId` is already set is never overwritten; only a row with
    both empty is filled from its lists.
11. **A row whose single image differs from its lists**: everything in the
    lists that isn't the single image is an extra and is retired. The file
    the single field points to is never retired (matched by its public id,
    or by the public id inside its URL, for a hand-set link with no public
    id).
12. **A single `imagePublicId` with no StoredFile row** is left alone:
    nothing is created or deleted for it. It is listed for Levy to decide
    (see the query: `single_has_stored_file = false`).

**Changes.** The migration: `ADD COLUMN IF NOT EXISTS` (checked: the three
statements succeed where the columns already exist and change nothing);
each backfill `UPDATE` only where `imageUrl` and `imagePublicId` are
both null; the retirement also skips any file whose public id appears
inside some record's `imageUrl`. No StoredFile row is ever inserted. The
code is unchanged.

**For Levy, on dev, before deploying (read-only).** The first query
compares, per row, the existing single image with the first list item
(`same`, `different`, `list empty`, or `single empty`, which the
migration fills) and says whether the single public id has a StoredFile
row and its status. The second lists what the migration will retire: each
list image, whether it is the row's single image (kept), and its file's
status (only SIGNED, UPLOADED or ATTACHED files are requested).

```sql
-- Read-only, for dev BEFORE the Round 4 migration (VendorSpace and Product only:
-- dev's VendorService has no single columns yet). Per row: the existing single
-- image against the first list item, and the single public id's StoredFile.
SELECT r.model, r.id,
       r."imageUrl", r."imagePublicId",
       r."imageUrls"[1]       AS first_list_url,
       r."imagePublicIds"[1]  AS first_list_public_id,
       coalesce(cardinality(r."imageUrls"), 0) AS list_count,
       CASE
         WHEN coalesce(cardinality(r."imageUrls"), 0) = 0 THEN 'list empty'
         WHEN r."imageUrl" IS NULL AND r."imagePublicId" IS NULL THEN 'single empty (filled from the list)'
         WHEN r."imageUrl" IS NOT DISTINCT FROM r."imageUrls"[1]
          AND r."imagePublicId" IS NOT DISTINCT FROM r."imagePublicIds"[1] THEN 'same'
         ELSE 'different'
       END AS single_vs_first,
       CASE WHEN r."imagePublicId" IS NULL THEN NULL ELSE f."id" IS NOT NULL END AS single_has_stored_file,
       f."status" AS single_file_status
FROM (
  SELECT 'VendorSpace' AS model, "id", "imageUrl", "imagePublicId", "imageUrls", "imagePublicIds" FROM "VendorSpace"
  UNION ALL
  SELECT 'Product', "id", "imageUrl", "imagePublicId", "imageUrls", "imagePublicIds" FROM "Product"
) r
LEFT JOIN "StoredFile" f ON f."publicId" = r."imagePublicId"
ORDER BY r.model, r.id;

-- Read-only: what the migration will retire on dev, per list image. A list
-- image is kept when it is the row's single image (its public id, or inside
-- its URL); otherwise its StoredFile, if it has one and it is still kept, is
-- requested for deletion.
SELECT r.model, r.id, l.public_id, l.ord AS position,
       (l.public_id IS NOT DISTINCT FROM r."imagePublicId" OR strpos(coalesce(r."imageUrl", ''), l.public_id) > 0) AS is_single_image,
       f."status" AS file_status
FROM (
  SELECT 'VendorSpace' AS model, "id", "imageUrl", "imagePublicId", "imagePublicIds" FROM "VendorSpace"
  UNION ALL
  SELECT 'Product', "id", "imageUrl", "imagePublicId", "imagePublicIds" FROM "Product"
) r
CROSS JOIN LATERAL unnest(r."imagePublicIds") WITH ORDINALITY AS l(public_id, ord)
LEFT JOIN "StoredFile" f ON f."publicId" = l.public_id
ORDER BY r.model, r.id, l.ord;
```

**Single public ids with no StoredFile row on dev: not known from here**
(no access to dev). The first query's `single_has_stored_file = false`
rows are the list; nothing in the migration touches them.

**Tests.** `ticket-16-single-image-backfill.test.ts` gains "keeps an
existing single image that differs from its lists, and retires the list
images": a space whose single image (its own file) differs from its two
list images keeps it, its file stays ATTACHED and both list files are
DELETE_REQUESTED; a product with a hand-set `imageUrl` only, equal to its
second list image, keeps it (public id still null) and that file stays
ATTACHED while the first list image is retired; a space whose single
public id has no StoredFile row keeps it, gets no row created, and its list
image is retired. Three more mutations, all caught: the space backfill
overwriting a single image; the product backfill overwriting one; the
"public id inside a single image's URL" guard dropped. `db:check-drift`:
no drift. Vendor and storage suites: 153 passed. The full suite was not
rerun: only the migration's SQL and one test changed, no application code.

## Open items / next

- Levy: run the two audit queries and the two follow-up queries on dev
  **before** deploying (production has no vendor data), and decide on any
  single public id with no StoredFile row.
- Deploy with the frontend change (decision 3).
- The later clean-up: drop `imageUrls` and `imagePublicIds` from the three
  tables, with `maxGuestsPerEvent` and the priority columns.
