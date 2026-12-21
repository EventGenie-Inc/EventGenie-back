# Vendor space fix round (backend): feature/vender-continue

## Ticket and round

Vendor space, fix round after the review of 11 Dec
(`2026-12-11-1840-vendor-space-review.md`): fix its "Must fix" and "Should
fix" items on Artmash's image upload and restore-request work.

## Branch

`feature/vender-continue` (confirmed by Levy, 13 Dec), on the merge commit
38bda14. Nothing committed in this round.

## Status

All steps done; not committed. Full suite passed apart from the 2 known
db-guard failures (13 Dec, before 2b; 2b's change re-tested with the vendor,
upload and storage files and the typecheck). 2b proven on a fresh database
and on a copy of dev (14 Dec). Waiting on: Levy runs 2c on dev.

## Brief

As given (2026-12-13), in short. Work only in `EventGenie-back`. Fix the
review's must fix and should fix items, in this order:

1. Security: `EVENT_VENDOR` users can't reach event or Memory Hub uploads;
   vendors sign and save only into their own vendor space's folders, in their
   own organisation. Tests: refused an event cover, an event gallery and
   Memory Hub; refused another organisation's space; allowed their own.
2. Migration: report its history and stop; propose a re-dating that is safe
   where the earlier migration ran and where it didn't; wait for Levy.
3. Images: every vendor image through `storedFileService.acceptUpload` (no
   second implementation); archiving a space, service or product sets
   `archivedAt` and is covered by the existing retention job (30 days); no
   Cloudinary calls inside the create transactions.
4. Restore: the shared limit check and wording (403, plan / free-trial /
   custom-plan wording, the `vendorMarketplace` check, the lock creating a
   space takes).
5. Refuse vendor uploads while `vendors` is off or the plan lacks the
   marketplace.
6. Emails built like custom plan requests; email the requester on approval
   or rejection; rate-limit restore requests.
7. Tenant actions out of the super admin's audit log.
8. Undo the whole-file reformatting of the 14 existing files.
9. Prisma calls from the services into repositories; remove dead code and
   the two one-off scripts if not needed.
10. Tests catching the five surviving mutations (M2 to M6), each reverted to
    see it fail; then the full suite on mains power, PC and screen awake.

Report the migration findings, every fix with file paths, tests with
revert-and-fail, the full suite and the frontend items; update this file as
the work goes; don't commit.

**Step 2 replaced (Levy, 13 Dec, mid-round).** The repository is the only
truth for every database. Dev's `_prisma_migrations` holds vendor migrations
run by hand and never committed; production is clean and must never depend
on them.

- a. `scripts/migration-drift-check` (ps1 or ts), run by Levy with the
  target URL in an environment variable (never in a file or prompt): list
  `_prisma_migrations` rows with no folder in `prisma/migrations`
  (read-only); `prisma migrate diff` from the committed migrations to the
  target with the local Postgres as the shadow, printing the SQL difference
  (read-only). Give Levy the exact commands for dev, then stop and wait.
- b. With the results: re-date the branch's vendor migration after dev's
  newest and rewrite it to be safe on any database (create, add or rename
  only what's missing: `IF NOT EXISTS`, guarded renames), so a clean
  database (production) and dev end in the same schema. Prove it on a fresh
  database built from the committed migrations and on a copy of dev's schema
  from the diff, both matching `schema.prisma`.
- c. A one-off, dev-only script removing `_prisma_migrations` rows with no
  folder in the repo; run only after (b) is proven, and only by Levy.
- d. Guardrails: npm scripts `db:check-drift` (`prisma migrate diff` from
  the migrations to `schema.prisma` with `--exit-code`) and `db:status`; a
  STEERING rule: migrations reach shared databases only through committed
  files and Render's deploy; nobody runs migrate against dev or production
  by hand; `db:check-drift` passes before merging to dev; `db:status`
  against production before every production deploy.

**Additions (Levy, 13 Dec, mid-round).** Fix the existing vendor refusals
that say "Upgrade to CELEBRATE or ELEVATE" (or name any plan): the shared
limit and upgrade wording the other limits use, no plan names, with
revert-and-fail tests that no vendor refusal names a plan. Backlog: a
platform-wide vendor count for the super admin dashboard (not now). The
Members tab stays removed (the next feature, creating a vendor admin and
assigning a space, replaces it); not rebuilt here.

## Audit summary

### Step 2: the migration

**What it is.** `prisma/migrations/20261204100000_vendor_restore_requests_and_media/migration.sql`,
added by efc539c (Artmash, 11 Dec 13:52; the only commit in any local or
remote ref that touches it). It:

- creates the enum `VendorRestoreRequestStatus` (`PENDING`, `APPROVED`,
  `REJECTED`, `CANCELLED`) if missing;
- adds `VENDOR_SPACE`, `VENDOR_SERVICE`, `VENDOR_PRODUCT` to `StoredFileKind`
  (`ADD VALUE IF NOT EXISTS`);
- creates `VendorRestoreRequest` if missing, **with a `message` column**;
- a `DO` block: if `message` exists and `requestMessage` doesn't, renames
  `message` → `requestMessage`; then adds `requestMessage` if it is still
  missing;
- adds `rejectionReason`, `resolutionNote`, `resolvedById`, `resolvedAt` if
  missing; two indexes; four foreign keys, each only if its constraint name
  is missing (space, tenant and requester `RESTRICT`, resolver `SET NULL`);
- adds `imageUrls`/`imagePublicIds` (`TEXT[]`, default empty) to
  `VendorSpace` and `VendorService`, `imagePublicIds` to `Product`;
- adds `StoredFile.vendorSpaceId`, `vendorServiceId`, `productId`,
  `vendorDraftId` with an index each (no foreign keys).

Every statement is idempotent (`IF NOT EXISTS` or guarded), so running it
twice changes nothing the second time.

**The earlier migration it refers to.** The header says
`202611281_vendor_restore_requests_and_media` "already created the restore
table/enums in some environments". It is not in the repository:

- no commit in any local or remote ref (`git log --all`) adds a folder of
  that name or mentions it, apart from this header in efc539c;
- its prefix has 9 digits (`202611281`), not Prisma's 14-digit timestamp, so
  it wasn't made by `prisma migrate dev`; it reads as 28 Nov plus a counter,
  made by hand;
- `evelope_test` has no row for it in `_prisma_migrations`; its vendor rows
  are the four from `dev` (Aug and Sep) plus `20261204100000_…`, applied
  11 Dec 18:47 in the review (`message` was created and renamed on the spot;
  the table now has `requestMessage` and no `message`).

So the most likely history: Artmash made a first version by hand on 28 Nov
in their own local database (with `message`), later renamed the column in
the schema to `requestMessage`, and wrote this migration to bring that local
database forward without a reset. "Some environments" would then be
Artmash's machine. That can't be checked from here: agents don't touch dev,
staging or prod databases. **Levy or Artmash to confirm** whether any shared
database (dev, staging, prod) has a `_prisma_migrations` row named
`202611281_vendor_restore_requests_and_media` or `20261204100000_…`, or a
`VendorRestoreRequest` table.

**What the conditional rename does.** Where the old hand-made table exists,
it keeps its rows by renaming `message` to `requestMessage`. On a fresh
database it is pure noise: the same migration creates the table with
`message` two statements earlier and renames it at once.

**Why the date matters.** `20261204100000` sorts before five migrations
already on `dev` (`20261207090000_event_calendar_setting` to
`20261209190200_ticket_14_spark_settings_row`). `migrate deploy` would still
apply it on a database that has those (it applies whatever is unapplied),
but `migrate dev` reports the history as out of order and a reviewer can't
see from the names what ran when. Dev's latest is `20261209190200`.

**The first proposal (superseded).** A re-dating with an orphan-row note was
proposed here before Levy replaced step 2 (13 Dec, see Brief); it is
replaced by 2a to 2d below. The history above stands, with one correction
from Levy: dev's `_prisma_migrations` does hold vendor migrations run by
hand and never committed (which ones is what 2a reports).

### Step 2 (as replaced): migrations

**2a. The drift check: done, waiting for Levy's run on dev.**

- `scripts/migration-drift-check.ts`, with `prisma/drift-check.config.ts`
  (a Prisma config for this check only: no dotenv, both URLs from the
  command's environment) and `scripts/drift-shadow.util.ts` (the shadow
  database). Part 1 reads `_prisma_migrations` in a `READ ONLY` transaction
  and lists the rows with no folder, failed or rolled-back rows, and
  committed folders not applied. Part 2 runs `prisma migrate diff
  --from-migrations prisma/migrations --to-config-datasource --script`: the
  migrations are replayed on a local shadow database, the target is only
  introspected. Prints host and database name, never a URL (driver and
  Prisma errors have any URL masked).
- The shadow: `evelope_drift_shadow` on the local Postgres (from
  `DATABASE_URL_TEST`'s server and login, created if missing), or
  `DRIFT_SHADOW_DATABASE_URL`. Refused unless on this machine and not the
  test database (Prisma empties it).
- Tried against `evelope_test` (local; the only database I may touch):
  part 1: 81 rows, 82 folders, no row without a folder, nothing failed,
  one folder not applied (this round's `20261213130000_vendor_archived_at`);
  part 2: exactly that migration's three `archivedAt` columns, as
  `DROP COLUMN` (the SQL from repo-built to the target). So the check sees
  both kinds of difference.
- **Levy's commands (PowerShell, in `EventGenie-back`, dev's direct URL in
  this shell only):**

  ```powershell
  $env:DRIFT_TARGET_DATABASE_URL = '<dev direct URL, e.g. the value of DATABASE_URL_DEV_DIRECT>'
  npx tsx scripts/migration-drift-check.ts *> "$HOME\Desktop\drift-dev.txt"
  Remove-Item Env:DRIFT_TARGET_DATABASE_URL
  ```

  Then send `drift-dev.txt` from the Desktop (outside the repo; no URL in it). Nothing on dev
  is written.

**2a's result on dev (Levy, 14 Dec, `drift-dev.txt`).** Part 1: 82 rows;
one with no folder, `20261128100000_vendor_restore_requests_and_media`
(28 Nov, finished, 1 step); nothing failed; one folder not applied, this
round's `20261213130000_vendor_archived_at`. Dev also has a row for this
branch's `20261204100000_…`, which no code on dev or main contains (run by
hand from the branch). Part 2: only the three `archivedAt` columns (not yet
applied) and `Product.imageUrls`, which has `DEFAULT ARRAY[]::TEXT[]` on dev
and none in the repository.

**2b. Re-date and rewrite the vendor migration: done (14 Dec).**

- `20261204100000_vendor_restore_requests_and_media` is now
  `20261213120000_vendor_restore_requests_and_media`: after dev's newest
  committed migration (`20261209190200`) and before this round's
  `archivedAt` one. The old folder is gone (it only ever existed on this
  branch).
- Rewritten, every statement still guarded: the table is created with
  `requestMessage` (no more create-then-rename on a fresh database); the
  rename from `message` runs only where the first hand-made table exists;
  header records the history and the two dev rows.
- The repository now matches dev's `Product.imageUrls` default (Levy, 14
  Dec): `schema.prisma` has `@default([])`, and the migration does `ALTER
  COLUMN "imageUrls" SET DEFAULT ARRAY[]::TEXT[]` (a no-op on dev).
- `vendorDraftId` stays: dev has it, the drift check shows no difference,
  and dropping it would be a destructive change nobody asked for. No code
  reads or writes it; removing it is a follow-up for Levy to decide.
- **Proof, on local scratch databases only** (same server as the test
  database; dropped afterwards; script
  `…\scratchpad\prove-2b.mts`, outside the repo):
  - *Fresh database:* `migrate deploy` of the repo's 82 migrations, then
    `migrate diff` database → `schema.prisma`: empty. The drift check
    against it: no stray rows, nothing unapplied, part 2 empty. The re-dated
    migration run a second time (`db execute`): diff still empty.
    `npm run db:check-drift`: no drift.
  - *Copy of dev:* HEAD's 81 migrations (dev's committed ones plus
    `20261204100000`), plus `Product.imageUrls`' default and a
    `20261128100000_…` row as on dev. Checked against the old migrations:
    the only difference is that default, so it is dev's state as the drift
    check reported it. With the new repository the drift check then gives
    dev's picture: two stray rows (`20261128100000`, `20261204100000`), two
    folders unapplied, part 2 only the three `archivedAt` columns. `migrate
    deploy` (what Render does) applied both new folders with the stray rows
    present; drift check part 2 empty. The cleanup listed exactly the two
    rows, `--apply` deleted them; drift check clean; `migrate status` "up to
    date"; a second `deploy`: "No pending migrations".
  - *First hand-made shape:* dev's migrations without the vendor one, then
    a hand-made `VendorRestoreRequest` with `message` and a row. `deploy`
    renamed the column and kept the row (`requestMessage` = the old text);
    diff to `schema.prisma` empty.
- `evelope_test`: the re-dated migration applied (`migrate deploy`), and
  its stale `20261204100000` row removed with the cleanup script (local; it
  listed only that row). Prisma client regenerated; typecheck clean (src
  and tests); `tests/vendor`, `tests/storage-retention`, `tests/upload`,
  `tests/storage`: 6 files, 111 tests passed.

**2c. The dev cleanup script: written, not run.**
`scripts/dev-remove-uncommitted-migration-rows.ts`. Lists the
`_prisma_migrations` rows with no folder (default), and deletes exactly
those with `--apply`, in one transaction, rows locked; tables untouched.
Refuses a URL equal to `DATABASE_URL_PROD`/`_PROD_DIRECT`, a host or
database name containing "prod", and any listed row that failed or never
finished. URL from `DEV_CLEANUP_DATABASE_URL` in the shell only. Tried in
listing mode on `evelope_test`: none listed, nothing deleted. For Levy only,
after 2b is proven (it is, 14 Dec). On dev it should list exactly
`20261128100000_…` and `20261204100000_…`. It can run before or after this
branch reaches dev: `migrate deploy` was proven to work with the two rows
present and after they are gone. Run it from this branch's working tree
(the script compares with the local `prisma/migrations`).

**2d. Guardrails: done.**

- `npm run db:check-drift` (`scripts/db-check-drift.ts`): `prisma migrate
  diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma
  --script --exit-code` on the local shadow; touches no shared database.
  Now: exit 0, "no drift". Revert-and-fail: with
  `20261213130000_vendor_archived_at` moved out of the folder, it failed
  with "DRIFT" and printed the three missing `ADD COLUMN "archivedAt"`
  statements; moved back.
- `npm run db:status`: `prisma migrate status` through the app's own config,
  so `NODE_ENV=production` reads `DATABASE_URL_PROD_DIRECT` (read-only).
- STEERING "Project rules": the new rule (committed files and Render's
  deploy only; no migrate by hand on dev or production; `db:check-drift`
  before a merge into dev; `db:status` against production before every
  production deploy; the drift check run by Levy).

## Decisions

- 2026-12-13 (Levy): branch confirmed: `feature/vender-continue`.
- 2026-12-13 (Levy): archived vendor images are deleted 30 days after
  archiving, through the existing retention job, the same as events.
- 2026-12-13 (Levy): tenant restore requests, image edits and refusals stay
  out of the super admin's audit log.
- 2026-12-13 (Levy): the 8-images-per-listing cap stays fixed in code, not a
  plan setting.
- 2026-12-13 (Levy, mid-round): the three decisions above confirmed.
- 2026-12-13 (Levy, mid-round): step 2 replaced (see Brief): the repository
  is the only truth for every database; dev's hand-run, uncommitted vendor
  migrations are found with a drift check Levy runs, the branch's migration
  is re-dated and made safe on any database, dev's stray history rows are
  removed by a script only Levy runs, and the guardrails are
  `db:check-drift`, `db:status` and a STEERING rule. Replaces the first
  proposal in Audit summary.
- 2026-12-13 (Levy, mid-round): vendor refusals name no plan ("Upgrade to
  CELEBRATE or ELEVATE" goes); they use the shared limit and upgrade wording.
- 2026-12-13 (Levy, mid-round): the Members tab stays removed; the next
  feature (create a vendor admin and assign a space) replaces it. Not rebuilt
  in this round.
- 2026-12-13 (Levy, after the round): older vendor images (a link with no
  public id) exist only in dev's test data, since vendor spaces were never live
  in production. Replacing or removing an image may drop them, as built: no
  special handling. Closes the open item. (The frontend sends neither array
  while images are untouched; its edit dialog shows only the first image.)
- 2026-12-14 (Levy): the repository takes dev's default for
  `Product.imageUrls` (`ARRAY[]::TEXT[]`), in the rewritten vendor migration.
- 2026-12-14 (Claude): the vendor migration is re-dated to
  `20261213120000`, before this round's `archivedAt` migration;
  `vendorDraftId` is kept (on dev, unused; dropping it is Levy's call).
- 2026-12-13 (Claude): this round's `archivedAt` columns are a separate,
  additive migration, `20261213130000_vendor_archived_at`, dated after dev's
  newest, so they don't wait for 2b; it gives rows already archived the
  migration's time, so their images get the full 30 days.
- 2026-12-13 (Claude): the "event gallery" in the brief's step 1 tests: there
  is no event gallery upload purpose; the event-owned uploads a vendor could
  reach through the widened routes are the cover (existing event, and a new
  event's) and Memory Hub (photo and video). The other event uploads
  (invitation designs, feedback logos) sit on routers behind
  `requireEventAdmin` that the branch never widened; tested anyway.

## Changes

### Step 1: a vendor reaches only their own space's uploads

- `src/modules/upload/upload.router.ts`: `requireUploadRole` admits vendors
  (`requireVendor`) for the vendor purposes only; every other purpose is
  `requireEventAdmin` again, as on dev.
- `src/modules/upload/upload.service.ts`: vendor purposes go to
  `vendorImagesService.requestUploadSignature`; any other purpose from an
  `EVENT_VENDOR` is 403 before any event is looked up.
- `src/modules/vendor/vendor-images.service.ts` (new; replaces the deleted
  `vendor-media.service.ts`), signing: tenant admins sign for their own
  organisation's spaces and a new listing; vendors only for spaces they are a
  member of, in their own organisation (404 otherwise, the same as a missing
  space); a super admin for any space with an organisation. A vendor can't
  sign a new listing (403). A service or product must belong to the space (404).
- `src/modules/storage/storage.router.ts`: release is open to vendors too
  (`requireEventAdminOrVendor`), still only for the caller's own uploads.

### Step 3: images through acceptUpload, archivedAt, 30 days

- `src/modules/upload/upload-constants.ts`, `upload-folders.ts`,
  `upload.types.ts`: 5MB, jpg/jpeg/png/webp, at most 8 (fixed in code);
  folders `<env>/t/<tenant>/v/<space>/<listing|service|product>` and
  `<env>/t/<tenant>/vendor-listing` for a new space's listing.
- `src/modules/storage/stored-file.service.ts`, `stored-file.repository.ts`:
  the vendor kinds signed with their space, service and product ids;
  `acceptUpload` accepts a vendor file only of this kind, this organisation,
  no event, signed for this space (a new listing's: no space yet) and this
  service or product (or none yet); `attach` writes the owner;
  `requestVendorFiles` for the retention rule.
- `vendor-images.service.ts`, saving: `planImages` (outside any transaction)
  validates the pairs, the cap and duplicates, checks every link is the
  upload's own, then accepts each new image (an oversized one refused,
  measured by Cloudinary, and requested for deletion); `applyImages` (inside
  the save's transaction) attaches them and requests the deletion of the
  images the save drops. No Cloudinary call inside a transaction.
- `src/modules/vendor/vendor.service.ts`: spaces, services and products
  create/update through plan/apply; archiving runs in a transaction that sets
  `archivedAt` and requests the unsaved uploads at once; products take only
  uploaded images (a bare `imageUrls` list is no longer saved).
- `prisma/schema.prisma` and
  `prisma/migrations/20261213130000_vendor_archived_at/migration.sql`:
  `archivedAt` on VendorSpace, VendorService and Product (guarded
  `ADD COLUMN IF NOT EXISTS`; rows already archived get the migration's time).
- `src/modules/storage-retention/storage-retention.service.ts`, `.types.ts`:
  rule 6, archived vendor images 30 days after `archivedAt`
  (`VENDOR_IMAGE_RETENTION_DAYS`, at most 100 owners a run), behind
  `storageRetention` and the resume floor; each owner claimed with a
  conditional clear of its images (and its children's), so a restore first
  keeps them. The sweep's result gains `vendorImagePurges`.

### Step 4: restore through the shared check, wording and lock

- `src/modules/vendor/vendor-tier-enforcement.util.ts` (rewritten): one check
  for creating and restoring (`assertVendorSpaceCreatable`,
  `assertVendorSpaceRestorable(tenantId, 'tenant' | 'superAdmin')`): the
  marketplace gate, then `maxVendorSpaces`, 403 `VENDOR_SPACE_LIMIT_REACHED`;
  `vendorSpaceRestoreCheck` answers the same check for the eligibility read and
  the admin list.
- `src/modules/vendor/vendor.repository.ts`: `lockVendorSpaces` (advisory
  lock `vendor-space:<tenantId>`), taken by create, request, cancel, approve
  and direct restore, each re-checking under it; `restoreSpace` is
  conditional, clears `archivedAt` and leaves `isActive` alone.
- `src/modules/vendor/vendor-restore.service.ts` (rewritten),
  `vendor-restore.repository.ts` (new): request (one pending per space, the
  pending one returned with 200), cancel (a vendor only their own), list,
  detail, approve, reject (reason required), direct restore (approves a
  pending request with it).

### Step 5: the flag and the plan

- Vendor signatures refused with `vendors` off (422
  `VENDOR_UPLOADS_UNAVAILABLE`, never for a super admin) and on a plan
  without the marketplace (403, `assertVendorImagesAvailable`).
- `src/modules/vendor/vendor-admin.router.ts`: behind `requireFeature('vendors')`.

### Step 6: emails and the rate limit

- `src/modules/vendor/vendor-restore-email.util.ts` (new), built like the
  custom plan request emails: the request to `LAUNCH_CONTACT_EMAIL`, reply-to
  the person asking, button to `/admin/vendor-restore-requests`; the decision
  (approved or rejected, with the note or reason) to the person who asked.
  A failed email never undoes anything; responses say `adminNotified` /
  `requesterNotified`.
- `src/shared/middleware/rate-limit.middleware.ts`:
  `vendorRestoreRequestLimiter`, 5 an hour per person.

### Step 7: the audit log

- `src/modules/admin-audit/admin-audit.types.ts`: the vendor actions are
  `VENDOR_RESTORE_REQUEST_APPROVED`, `_REJECTED` and `VENDOR_SPACE_RESTORED`,
  one entry per decision; nothing for tenants' requests, cancellations,
  image edits or refusals.

### Steps 8 and 9: dev's formatting back, dead code out

- The 14 reformatted files restored from `origin/dev` and the real changes
  made again in dev's style (upload, storage and vendor modules).
- Repositories for the new data access (`vendor-restore.repository.ts`,
  the vendor repository's lock, claims and restore).
- Deleted: `vendor-media.service.ts`, `scripts/inspect-vendor-schema.ts`,
  `scripts/smoke-vendor-routes.ts`, `tests/vendor/vendor-media-folders.test.ts`
  (it tested the deleted folder helper); `POST /api/vendors/:id/reactivate`
  removed (restoring is the super admin's: `/api/admin/vendors/:id/reactivate`).

### Refusals name no plan (Levy, mid-round)

- Every vendor refusal uses the shared wording through `tierRefusalMessage`:
  "The Elevate plan doesn't include the vendor marketplace. Upgrade your plan
  to …", "The Elevate plan allows a maximum of N active vendor space(s).
  Archive … or upgrade your plan to …"; the super admin's restore is worded
  for the organisation; payments off gives the free-trial wording. Only the
  organisation's own plan is named. (Out of scope, noted: Memory Hub and guest
  export refusals still say "Upgrade to CELEBRATE or ELEVATE".)

### Steps 2a to 2d (see Audit summary)

- `scripts/migration-drift-check.ts`, `scripts/drift-shadow.util.ts`,
  `prisma/drift-check.config.ts`, `scripts/db-check-drift.ts`,
  `scripts/dev-remove-uncommitted-migration-rows.ts`; `package.json`
  `db:check-drift` and `db:status`; the STEERING rule.

## Tests

New, in `tests/vendor/` (`helpers.ts` for the fixtures):

- `vendor-images.test.ts` (19): a vendor refused an existing event's cover, a
  new event's cover, Memory Hub photo and video, invitation design and
  feedback logo signatures, with no StoredFile written; an event admin refused
  vendor images; a vendor and a tenant admin refused another organisation's
  space (404, even a vendor who is a member of it); a vendor refused a
  non-member space of their organisation (404) and a new listing (403); their
  own space signed into `/t/<tenant>/v/<space>/listing`; a tenant admin's new
  listing always in their own organisation; flag off 422; no marketplace 403
  in the shared wording; saving: attach, kept on resend, removal requested;
  an event cover, another organisation's and a sibling space's image refused
  (422 `UPLOAD_NOT_FOUND`); a link that isn't the upload's own; 9 images; over
  5MB (requested for deletion); a new space with images; a product's images
  only from its own service.
- `vendor-archive-retention.test.ts` (6): archiving records `archivedAt`,
  requests unsaved uploads and keeps saved images; services and products
  too; the sweep deletes at 31 days, keeps at 29, keeps a space restored
  before its 30 days, and deletes nothing with `storageRetention` off.
- `vendor-restore.test.ts` (16): one pending request, one admin email,
  dedupe; not archived 409; a member vendor asks, a non-member 404 (M5);
  another organisation 404; at the limit eligibility 200 `canRestore:false`
  and the request 403 with the same words; cancel rules; no tenant audit
  entries; the rate limit (429 on the 6th); approve (archivedAt cleared,
  `isActive` untouched, one audit entry, the asker emailed); approve refused at
  the limit (M2); the lock held by the test, approve waiting for it and
  counting the space created under it; reject needs a reason, one entry,
  emailed; direct restore held to the limit, approving the pending request;
  no refusal names a plan to buy (create, restore, search, payments off).
- `tests/storage-retention/storage-retention.test.ts`: the skipped sweep's
  result includes `vendorImagePurges: []`.

Revert-and-fail: 28 mutations, each undoing one fix, each run against its
test file and the code restored byte for byte (hash checked); every one
fails at least one test:

| Mutation | Result |
|---|---|
| vendor reaches event uploads (router widened and service guard off) | caught: 1 failed |
| M4 signing skips the organisation check | caught: 1 failed |
| signing skips the vendor's membership | caught: 1 failed |
| a vendor signs a new listing | caught: 1 failed |
| flag off still signs | caught: 1 failed |
| plan without the marketplace still signs | caught: 1 failed |
| M3 accept ignores kind and tenant | caught: 1 failed |
| accept ignores the space | caught: 1 failed |
| images saved without acceptUpload | caught: 7 failed |
| dropped images not requested for deletion | caught: 1 failed |
| no 8-image cap | caught: 1 failed |
| M6 archiving no longer archives | caught: 1 failed |
| archivedAt not recorded | caught: 1 failed |
| unsaved uploads kept on archive | caught: 1 failed |
| retention rule 6 not run | caught: 1 failed |
| 28 days instead of 30 | caught: 1 failed |
| M2 approve ignores the limit | caught: 2 failed |
| direct restore ignores the limit | caught: 1 failed |
| request ignores the limit | caught: 4 failed |
| M5 request skips the vendor's membership | caught: 1 failed |
| approve without the lock | caught: 1 failed |
| restore forces isActive | caught: 1 failed |
| asking again makes a second request | caught: 1 failed |
| no rate limit | caught: 1 failed |
| the asker not emailed on approve | caught: 1 failed |
| a tenant's request audited | caught: 5 failed |
| the marketplace refusal says "Upgrade to CELEBRATE or ELEVATE" | caught: 2 failed |
| the restore limit names ELEVATE | caught: 1 failed |
| the create limit names Celebrate | caught: 1 failed |

Runs: the 3 new files 41 passed; with the affected existing files
(tenant-scope, storage, storage-retention, media-retention, template-uploads,
feature-flags, tier-capability-settings, tenant-me-plan-settings,
ticket-14-seats, admin) 28 files, 304 passed. `tsc` clean for src and tests.
`db:check-drift` passes (and reports DRIFT with the archived_at folder moved
out). Full suite (13 Dec, 20:01-20:12, on mains power with the PC and screen kept awake,
no sleep events, no vitest left over): 203 files, 2023 passed, 10 skipped,
2 failed: the 2 known `tests/auth/db-guard.test.ts` failures (local env), as
expected.

## Frontend

For the frontend peer (evelope-front), the contract as it stands:

- Codes: `VENDOR_SPACE_LIMIT_REACHED` (403, show the message as it is),
  `VENDOR_SPACE_NOT_ARCHIVED` (409), `VENDOR_UPLOADS_UNAVAILABLE` (422),
  `VENDOR_UPLOAD_INVALID` (422), `VENDOR_MEDIA_INVALID` /
  `_TOO_MANY` / `_TOO_LARGE` (422), `VENDOR_RESTORE_REQUEST_INVALID` (422),
  `VENDOR_RESTORE_REQUEST_NOT_FOUND` (404),
  `VENDOR_RESTORE_REQUEST_ALREADY_RESOLVED` (409). Saves also return
  acceptUpload's `UPLOAD_NOT_FOUND` (422), `UPLOAD_ALREADY_USED` (409) and
  `UPLOAD_NOT_READY` (503). A missing space, service, product, another
  organisation's space or a non-member space is a plain 404 with no code. A
  plan without the marketplace is a 403 without a code. The rate limit is 429.
- Images: `imageUrls` and `imagePublicIds`, the same length, url i for id i;
  both left out means unchanged, both empty means all removed. Services take
  images too. Products only uploaded images.
- Signing: `purpose` plus `vendorSpaceId` / `vendorServiceId` /
  `vendorProductId` when they exist; a new listing signs `VENDOR_SPACE`
  without a space id. No `vendorDraftId`. Never `tenantId`, except a super
  admin's new listing.
- Restore: `GET /api/vendors/:id/restore-eligibility` is 200 with
  `canRestore`, `activeVendorSpaces`, `maximumVendorSpaces`,
  `resultingActiveVendorSpaces` and `message` (the same words as the 403);
  `POST /restore-request { message? }` is 201 new (with `adminNotified`) or 200
  the pending one; `POST /cancel-restore-request`. `POST
  /api/vendors/:id/reactivate` is gone (the super admin's is
  `/api/admin/vendors/:id/reactivate`). Restoring no longer sets `isActive`.
  The super admin's approve and reject return `requesterNotified`.
- The Members tab is not rebuilt in this round.
## Open items / next

- **Levy:** run 2c on dev (list, then `--apply`), then the drift check
  again: part 1 should list only `20261213120000_…` and
  `20261213130000_…` as not applied (until the branch reaches dev), part 2
  only the three `archivedAt` columns.
- **Levy to decide:** drop the unused `StoredFile.vendorDraftId` in a later
  migration, or keep it.
- **Backlog (Levy, 13 Dec):** a platform-wide vendor count endpoint for the
  super admin dashboard. Not in this round.
- The review changelogs (`2026-12-11-1840-…` and `-1841-…`) and their
  STEERING lines are still uncommitted (the brief describes them as
  committed).
