# Vendor space review: feature/vender-continue (images, restore requests)

## Ticket and round

Vendor space, review and audit of a teammate's branch (Artmash, commit
efc539c "added image upload and other updates", 11 Dec). Step 1: bring the
branch up to date with `dev`. Step 2: audit against the existing patterns
(plans engine, seats, images and storage, archive and restore, naming,
safety, tests). No code changed apart from the merge.

## Branch

`feature/vender-continue` (the brief named `<vendor branch name>`; this is
the only branch with vendor work not on `dev`: one commit ahead, 41 behind.
`origin/feature/vendors` has nothing `dev` lacks). Merge commit **38bda14**
("Merge origin/dev into feature/vender-continue"), local only, not pushed.

## Status

Review done. Merge committed (38bda14), not pushed. This changelog and its
STEERING index line are not committed. **Not ready to merge into `dev`**:
see "Must fix" below.

## Brief

As given (2026-12-11), in short:

1. `git fetch`, check out the vendor branch, `git merge origin/dev`; resolve
   every conflict keeping both sides' intent (dev's work must survive);
   typecheck and the vendor tests; the merge commit is the only commit
   allowed; report each conflicted file and how it was resolved.
2. Audit without changing code: (1) plans engine, (2) seats, (3) images,
   (4) image removal and retention, (5) archive and restore against events,
   (6) patterns and naming, (7) safety, (8) tests with mutations, (9) the
   full suite against local Postgres on mains power, PC and screen awake.
3. Findings by severity (must fix before `dev`, should fix, nice to have),
   with file paths and suggested fixes, in this file, with its index line in
   STEERING (uncommitted).

## Audit summary

### Step 1: the merge

`git merge origin/dev` (dev at 9087840: Ticket 9, the events calendar,
Ticket 14 rounds 1 to 3b). Two files conflicted; everything else merged
cleanly, including `prisma/schema.prisma`, `vendor.repository.ts` and
`vendor.service.ts` (dev's SPARK → FREE comment edits in both survive).

| File | Cause | Resolution |
|---|---|---|
| `src/app.ts` | The branch reformatted the whole file (double quotes, wrapped imports, CRLF in the working copy), so every line differed from dev's. Its one real change: `import vendorAdminRouter` and `app.use("/api/admin", vendorAdminRouter)` after `adminConsoleRouter`. | Took dev's file, then re-added that import (after `vendorRouter`) and the mount (after `adminConsoleRouter`), in dev's style. `git diff origin/dev` on the file shows only those two lines. |
| `src/modules/admin-audit/admin-audit.types.ts` | Same reformatting. Real change: twelve `VENDOR_*` audit actions after `EVENT_MEDIA_PURGED`. | Took dev's file and re-added the twelve actions in the same place. The diff against dev is only those twelve lines. |

After the merge:

- `npx prisma validate`: valid. `npx prisma generate` was needed (the client
  was stale; before it, `tsc` reported the new models missing).
- `tsc --noEmit -p tsconfig.json`: clean. `tsc --noEmit -p
  tsconfig.test.json`: clean.
- The branch's migration `20261204100000_vendor_restore_requests_and_media`
  was the only one missing from `evelope_test`; applied there with
  `NODE_ENV=test npx prisma migrate deploy` (additive on that database: every
  statement is `IF NOT EXISTS`).
- Vendor tests (14 files: `tests/vendor`, both `tests/tenant-scope` vendor
  files, `tests/plans/ticket-14-seats.test.ts`, custom tier plan and internal
  organisation, tier capability settings, payments-off wording, `/me` plan
  settings, both feature-flag guard files, team roles, admin console, user
  create requires tenant): **14 files, 139 tests passed.**

### What the branch does (in short)

- **Images** for vendor spaces ("listing"), services ("gallery") and products:
  `imageUrls` and `imagePublicIds` arrays on `VendorSpace`, `VendorService`
  and `Product`; three new `StoredFileKind`s (`VENDOR_SPACE`,
  `VENDOR_SERVICE`, `VENDOR_PRODUCT`) and `StoredFile.vendorSpaceId`,
  `vendorServiceId`, `productId`, `vendorDraftId`. Signed through the
  existing `POST /api/upload/signature` (new purposes) and
  `storedFileService.signUpload`; saved through a new
  `vendor-media.service.ts` (its own `validate`, `attach*`, `releaseRemoved`)
  on the vendor create and update routes.
- **Restore requests**: archiving stays the tenant's (`DELETE
  /api/vendors/:id`); restoring is now a request (`POST
  /api/vendors/:id/restore-request`, cancel, eligibility) that a super admin
  approves or rejects (`/api/admin/vendor-restore-requests…`, new
  `vendor-admin.router.ts`), or a super admin reactivates directly (both
  `POST /api/vendors/:id/reactivate` and `POST
  /api/admin/vendors/:id/reactivate`). New table `VendorRestoreRequest`,
  enum `VendorRestoreRequestStatus`, one email to admin@e-velope.co.za per
  new request, twelve new audit actions.
- Tests: `tests/vendor/vendor-media-folders.test.ts` (5 unit tests of the
  folder function). No changelog, no STEERING change.

### 1. Plans engine

- **No new plan setting.** The only plan value the branch reads is the
  existing `maxVendorSpaces`, through `resolveTenantPlan`
  (`vendor-restore.service.ts`, `eligibilityFor`), so standard tiers, custom
  tiers and the no-config-row fallback resolve as for every other tenant
  check. Grants and Event Passes don't apply (vendor spaces are
  tenant-scoped, as before). The super admin edits `maxVendorSpaces` on the
  tier and custom tier forms as before (`TIER_CONFIG_UPDATED`,
  `CUSTOM_TIER_UPDATED`); nothing new to audit there.
- **The restore check doesn't reuse the shared limit check.** Creation uses
  `assertVendorSpaceCreatable` (`vendor-tier-enforcement.util.ts`): the
  `vendorMarketplace` gate, then `countActiveSpacesForTenant` against
  `maxVendorSpaces`, 403 with `tierRefusalMessage` (plan, payments-off and
  custom-tier wording). The restore path (`eligibilityFor` /
  `assertCapacity`) instead: skips the `vendorMarketplace` gate, counts with
  its own query (the same rule today), refuses with **409**
  `VENDOR_SPACE_LIMIT_REACHED` and its own sentence ("Restoring this space
  would give you N active vendor spaces, but your tier allows M."), so
  payments-off and custom-tier wording never appear, and an organiser is told
  about "tiers". The event limit's restore check (`assertEventRestorable`) is
  the model: same assert, same lock, same wording as at publish.
- **The count is the event limit's shape** (active = not archived, checked at
  create and at restore), and `/me`'s `vendorSpaceLimit` uses the same count,
  so the UI and the write agree. But only restore takes a lock (`SELECT …
  FROM "Tenant" … FOR UPDATE`, the team lock's row); creation takes none
  (pre-existing), so a create and a restore at once can pass the limit.
- **Plan names**: nothing new hard-coded. Pre-existing on `dev`:
  `vendor-tier-enforcement.util.ts` lines 65, 112, 137 say "Upgrade to
  CELEBRATE or ELEVATE", which names plans in a refusal and is now wrong
  whenever SPARK (paid since Round 2) or a custom tier has the marketplace.
- Hard-coded, not plan settings: 8 images per listing (`MAX_MEDIA`,
  `vendor-media.service.ts`) and 5 MB per image (`VENDOR_MEDIA_MAX_BYTES`).
  The size is a safety limit like the other upload constants; the image
  count may be a product decision.

### 2. Seats

- The branch adds **no path that creates, reactivates or changes the role of
  a user** (checked: no `user.create/update`, `userRepository.*`,
  `withinSeatLimit` or `EVENT_VENDOR` role write in its diff). Vendor admins
  still come only through `POST /api/users`, reactivate and role change, all
  inside `withinSeatLimit` since Round 3b; linking a user to a space
  (`assignVendorUser`) changes no count, as Round 3b decided.
- Archiving or restoring a space doesn't touch its users, so no seat is freed
  or taken by it (consistent with D-R3b: listings are never seats).
- Pre-existing, unchanged: the super admin's whole-organisation reactivation
  (`tenant.service.ts` `reactivate`) is Round 4's.

### 3. Images: storage, folders, validation, size

| | Events (existing) | Vendor (branch) |
|---|---|---|
| Folder | `<env>/t/<tenantId>/e/<eventId>/<kind>/<uuid>`; before the owner exists, `<env>/t/<tenantId>/<kind>/<uuid>` | `<env>/t/<tenantId>/vendor-spaces/<spaceId>/listing/<uuid>`, `…/<spaceId>/services/<serviceId>/gallery/<uuid>`, `…/services/<serviceId>/products/<productId>/<uuid>`; drafts `…/vendor-spaces/drafts/<draftId>/listing`, `…/services/drafts/<draftId>/gallery`, `…/products/drafts/<draftId>` |
| public_id | `<folder>/<uuid>`, server-chosen | the same (`signUpload`) |
| Tags | none | none |
| Signing | `storedFileService.signUpload` | the same (good) |
| Saving | `storedFileService.acceptUpload` (row of this owner, SIGNED/UPLOADED, delivery URL tied to the id, size from the notification or `explicit`, quota, conditional attach, 422 `UPLOAD_NOT_FOUND`, nothing deleted on refusal) | its own `vendorMediaService.validate` + `attach*`: folder check, `isCloudinaryDeliveryUrlFor`, StoredFile owner/kind/tenant/uploader/status, then one `explicit` per image (always, ignoring a notification), size and format from Cloudinary; its own codes (`VENDOR_MEDIA_*`) |
| Size | per-kind constant from Cloudinary's figure | 5 MB, jpg/jpeg/png/webp, from Cloudinary (good) |

- Not in STEERING's shape: the vendor path nests three owners deep and puts
  the id before the kind, and each level has its own draft folder. A product
  path has no kind segment (`…/products/<productId>/<uuid>`). The event-shaped
  equivalent would be `<env>/t/<tenantId>/v/<spaceId>/<kind>/<uuid>` with
  kinds `listing`, `service-gallery`, `product` and the owner ids on the
  StoredFile row, as events do.
- `validate` also accepts a "legacy" folder (`…/tenants/…`, a rewrite of
  `/t/`) that no code ever signed into.
- An invalid owner id throws a bare `Error` in `vendorMediaFolder` (a 500 by
  the global handler), not an `HttpError`.

### 4. Image removal and retention

- **One image removed** (an update that leaves it out):
  `releaseRemoved` marks its StoredFile `DELETE_REQUESTED` with its own
  `updateMany` (not `storedFileService.requestDeletion`), in the update's
  transaction; the storage worker deletes it within a minute. No
  `deleteNow`. Covered by the existing worker; fine apart from bypassing the
  service.
- **Unsaved uploads** (vendor kinds, SIGNED/UPLOADED): swept after 24 hours by
  the existing storage sweep (they aren't in `SEVEN_DAY_KINDS`). Covered.
- **A space, service or product archived**: nothing. `archiveSpace`,
  `archiveService`, `archiveProduct` (`vendor.repository.ts`) only set
  `isArchived`. No `archivedAt`, no deletion request (not even the unsaved
  uploads an event's archive requests), no countdown, no reminder. The
  retention sweeps (`media-retention`, `storage-retention`) know nothing of
  vendor kinds. **Every saved image of an archived space, service or product
  stays in Cloudinary indefinitely, still public at its URL.** Nothing is ever
  hard-deleted, so "deleted" means archived here.
- The weekly reconciliation will list them as normal ATTACHED rows (they have
  StoredFiles), so they are not orphans, just never released.

### 5. Archive and restore, against events

| | Events | Vendor spaces (branch) |
|---|---|---|
| Fields | `isArchived`, `archivedAt` (the retention clock), `updatedBy` (no `archivedBy` column anywhere) | `isArchived`, `updatedBy` only; no `archivedAt` |
| Who archives | organisers (`DELETE /api/events/:id`) | tenant admin or a member vendor (`requireVendorSpaceOwner`), unchanged |
| Who restores | super admin only, `POST /api/events/:id/reactivate`, held to the event limit under the event-limit lock | tenant admin, event admin or member vendor **requests**; super admin approves/rejects; or super admin reactivates directly (two routes for the same thing). Held to `maxVendorSpaces` under the Tenant row lock |
| Linked users / listings | n/a | memberships kept; services and products untouched (hidden with the space in discovery, still not archived themselves) |
| What stays visible | organisers read an archived event (`?archived=true`); guests get 410/404 | tenant list `?includeArchived=true` (unchanged); `/mine` hides archived spaces, so a member vendor can't see a space they can still request to restore; discovery hides it |
| Media | unsaved uploads requested at archive; saved media purged 30 days later after a reminder; restore before then brings it all back | nothing (see 4) |
| Audit | `EVENT_RESTORED` (super admin) | archive: none for a tenant user (a super admin's gets the catch-all `API_WRITE`); restore request created/cancelled/approved/rejected, `VENDOR_SPACE_REACTIVATED` (twice per approval: approved + reactivated), `VENDOR_SPACE_LIMIT_REFUSED` (refusals are not recorded elsewhere), and every image add/remove by a tenant user (`VENDOR_*_MEDIA_ADDED/REMOVED`) |
| Emails | purge reminder to organisers | one email per new request to admin@e-velope.co.za (hard-coded, sent with `eventSenderAddress()`, naming only ids, no organisation name); nothing to the requester on approve or reject |
| Error codes | `EVENT_LIMIT_REACHED` 403 | `VENDOR_SPACE_LIMIT_REACHED` 409, `VENDOR_SPACE_NOT_ARCHIVED` 409, `VENDOR_SPACE_NOT_FOUND` 404 (other vendor 404s still have no code), `VENDOR_RESTORE_REQUEST_*`, all inline strings |

- Restore sets `isActive: true` as well as `isArchived: false`, overriding a
  space the owner had switched off before archiving.
- The old self-service restore (`vendorService.reactivateSpace`,
  `vendorRepository.reactivateSpace`) and the new
  `vendorRestoreService.reactivateTenantSpace` are no longer routed: dead
  code.
- Before this branch a tenant admin restored directly with **no** limit
  check (`dev`'s `reactivateSpace`); the branch closes that, which is right.

### 6. Patterns and naming: every difference found

- **Whole-file reformatting** (Prettier-style double quotes, wrapped lines)
  of 14 existing files the change only touched in a few lines: `app.ts`,
  `admin-audit.types.ts`, `storage.router.ts`, `stored-file.repository.ts`,
  `stored-file.service.ts`, `upload-constants.ts`, `upload-folders.ts`,
  `upload.router.ts`, `upload.service.ts`, `upload.types.ts`,
  `vendor.repository.ts`, `vendor.router.ts`, `vendor.service.ts`,
  `vendor.types.ts`. The repo uses single quotes. This caused both merge
  conflicts and hides the real change in review (e.g. `app.ts`: 375 lines
  changed for 2 real ones).
- **Prisma in services and routers' neighbours**: `vendor-restore.service.ts`
  and `vendor-media.service.ts` query `prisma` directly throughout;
  `upload.service.ts` gained direct `prisma.vendorSpace/vendorService/product
  /tenant` lookups; `vendor.service.ts` imports `prisma` for transactions
  (that part is the existing pattern). STEERING §2: Prisma calls belong in
  the repository.
- **Files**: `vendor-restore.service.ts` and `vendor-admin.router.ts` have no
  repository or types file of their own (compare
  `custom-tier-request.service.ts` with `custom-tier.types.ts`'s
  `CUSTOM_TIER_REQUEST_ERROR_CODES`); `vendor-media.service.ts` is a second
  saving path beside `storedFileService.acceptUpload`.
- **Error codes** are inline strings, not a constants object (as
  `STORAGE_ERROR_CODES`, `CUSTOM_TIER_REQUEST_ERROR_CODES`).
- **Status**: the tier limit at restore is 409 (STEERING: tier limits are
  403).
- **Wording**: own sentence instead of `tierRefusalMessage`; "your tier".
- **Routes**: `POST /:id/cancel-restore-request` (a verb in the path; a
  `DELETE /:id/restore-request` would match the rest), and two routes for the
  super admin's direct restore (`/api/vendors/:id/reactivate`,
  `/api/admin/vendors/:id/reactivate`). `vendor-admin.router.ts` isn't behind
  `requireFeature('vendors')` (harmless for a super admin, but the custom
  tier admin router does put its flag on).
- **Audit actions**: `VENDOR_SPACE_REACTIVATED` where the event's is
  `EVENT_RESTORED`; tenant users' routine edits and refusals written to the
  super admin's audit log.
- **Database**: `VendorRestoreRequestStatus` enum where custom tier requests
  keep their statuses as strings; `StoredFile.vendorDraftId` beside the
  existing `draftId` (a wizard draft) with a different meaning; the new
  `StoredFile` owner columns have no foreign keys (events' `eventId` has
  one). Table and column names are otherwise in the house style.
- **Migration**: `20261204100000_…` is dated before five migrations already
  on `dev` (`20261207090000` to `20261209190200`), so it sorts out of order;
  it says another migration, `202611281_vendor_restore_requests_and_media`,
  already ran "in some environments", but that migration isn't in the repo;
  and it renames a column (`message` → `requestMessage`) where that older
  shape exists.
- **Scripts**: `scripts/inspect-vendor-schema.ts` and
  `scripts/smoke-vendor-routes.ts` are one-off checks that open the app's
  Prisma client against whatever `DATABASE_URL` is set (dev, by default).
- **Changelog**: none for the branch; no STEERING index line; no frontend
  notes.

### 7. Safety

- **Migrations**: additive on a fresh database (all `IF NOT EXISTS`), but see
  6: an unrecorded earlier migration, a conditional `RENAME COLUMN`, and an
  out-of-order timestamp. `ALTER TYPE … ADD VALUE` inside `migrate deploy`'s
  one transaction is fine on Postgres 12+ (the values aren't used in the
  same migration).
- **Tenant isolation**:
  - Restore requests: `getTenantSpace` 404s another tenant's space and, for a
    vendor, a space they aren't a member of; super admin routes use
    `requireSuperAdminHidden`. Fine.
  - Vendor media signing (`requestVendorMediaSignature`) and saving
    (`validate`) check tenant, space, service and product ownership. Fine.
  - **Widened**: `POST /api/upload/signature` and `POST
    /api/storage/files/release` now admit `EVENT_VENDOR`
    (`requireEventAdminOrVendor`). The cover and Memory Hub paths look the
    event up with the caller's role, and `resolveEventScope` scopes an
    `EVENT_VENDOR` by tenant only (the assignment lock binds only
    `EVENT_ADMIN`). **Confirmed by a probe test** (written, run, deleted): an
    `EVENT_VENDOR` gets a signed upload into another event's cover folder
    (`…/e/<eventId>/cover`) in their organisation; the Memory Hub path is the
    same code. Vendors can also learn which event ids exist (404 or not).
  - Vendor purposes aren't refused while `vendors` is off (no
    `requireFeature` on the upload router, no `isFeatureEnabled` in the
    service), nor checked against `vendorMarketplace`.
  - An `EVENT_ADMIN` can sign vendor media but can't save it
    (`requireVendorSpaceOwner` refuses that role): orphans for the sweep.
  - Pre-existing (STEERING "The assignment lock" already lists it): services
    and products are looked up by tenant, not by the URL's space, so a member
    vendor can act on another space's service or product in the same
    organisation; `GET /api/vendors` gives a vendor the whole organisation's
    spaces.
- **Input**: no rich text or SVG accepted anywhere (images are jpg, png and
  webp, the format read from Cloudinary), so DOMPurify and the allowlist
  don't apply. Restore texts are plain, control characters stripped, 500
  characters at most. The space's own text fields still have no length or
  type validation (pre-existing). The owner can still set `isVerified` on
  their own space through `PUT /api/vendors/:id` (pre-existing).
- **Rate limits**: there are no public (unauthenticated) vendor endpoints.
  Restore requests have no limiter; cancel-and-request again sends a new
  email to admin@e-velope.co.za every time. Signatures stay behind
  `uploadSignatureLimiter`.
- **Cloudinary inside a transaction**: on create (space, service, product)
  `validate` runs inside `prisma.$transaction` and makes one Cloudinary
  `explicit` call per image (up to 8) while the transaction is open (Prisma's
  default interactive timeout is 5 s). Updates validate first, outside.
- `GET /api/admin/vendor-restore-requests` resolves each row's plan and count
  separately (about three queries per row, up to 100 rows).

### 8. Tests

- Covered: the folder function only (`tests/vendor/vendor-media-folders.test.ts`,
  5 tests). The existing vendor files (membership, tenant scope, seats, plan
  settings) still pass after the merge.
- Not covered at all: signing vendor media (roles, tenant, space, service,
  product, flag), saving it (owner, kind, tenant, uploader, status, URL tie,
  size, format, count, reuse), removal (`releaseRemoved`), the restore
  workflow (eligibility, request, idempotence, cancel, approve, reject, the
  limit, the lock, membership, cross-tenant 404s), the emails, the audit
  entries, archiving.

Mutations (each applied to the merged branch, the 6 vendor-related files run:
`tests/vendor`, `vendor-viewer-membership`, `tenant-scope`,
`ticket-14-seats`, `tenant-me-plan-settings`, `internal-organisation`; 39
tests; the file put back byte for byte, SHA-256 checked):

| # | Mutation | Result |
|---|---|---|
| M1 | owner ids may contain `/` (`vendorSafeSegment`) | **caught**: 1 failed (`rejects unsafe IDs…`) |
| M2 | restore and approve ignore the limit (`assertCapacity`) | survived: 39 passed |
| M3 | media `validate` ignores the file's kind and tenant | survived: 39 passed |
| M4 | vendor signature skips the space's tenant check | survived: 39 passed |
| M5 | restore request skips the vendor's membership | survived: 39 passed |
| M6 | archiving a space no longer archives it | survived: 39 passed |

So revert-and-fail would catch only the folder-id check; none of the
important paths.

### 9. Full suite

`npm test` on the merged branch (38bda14) against local Postgres
(`evelope_test`, with the branch's migration applied), 11 Dec, 18:56 to
19:08 SAST (751 s), on mains power (battery at 100%, status 2), with the PC
and screen kept awake (`SetThreadExecutionState` 0x80000003):
**2 failed, 1987 passed, 10 skipped (1999); 201 files (1 failed, 198
passed, 2 skipped).** Only the 2 known `tests/auth/db-guard.test.ts`
failures ("refuses to run when DATABASE_URL_TEST equals DATABASE_URL" and
"… equals DATABASE_URL_DEV"). Against Round 3b's run on `dev` (1982 passed,
200 files), the difference is exactly the branch's one file and five tests.
No sleep or power events in the System log during the run (506, 507, 42);
no vitest left running afterwards.

## Decisions

- 2026-12-11 (Claude, for Levy to confirm): the vendor branch is
  `feature/vender-continue`; the brief left it as a placeholder, and it is
  the only branch with vendor work `dev` lacks.
- 2026-12-11 (Claude): both conflicts resolved by taking `dev`'s file and
  re-adding the branch's real change in `dev`'s style, rather than keeping the
  branch's reformatted file, so every line `dev` changed survives.
- 2026-12-11 (Claude): the branch's migration applied to `evelope_test` (the
  only migration missing there; additive on that database), so its tests and
  the suite could run.

## Findings

### Must fix before merging into dev

1. **Vendors can sign uploads into events.** `src/modules/upload/upload.router.ts`
   and `src/modules/storage/storage.router.ts` now use
   `requireEventAdminOrVendor`; `upload.service.ts`'s cover and Memory Hub
   paths resolve the event with the vendor's role (tenant-only scope).
   Confirmed by a probe. Fix: keep `requireEventAdmin` on the event purposes
   (refuse `EVENT_VENDOR` before any event lookup, the same 404 as an unknown
   event), and admit vendors only for the vendor purposes; a test for each
   purpose as a vendor.
2. **Archived vendor images are never removed.** `vendor.repository.ts`
   `archiveSpace`/`archiveService`/`archiveProduct`: no `archivedAt`, no
   deletion request, not in any retention sweep; the images stay public in
   Cloudinary forever. Fix: follow "Archived events: Memory Hub retention":
   `archivedAt` on `VendorSpace` (and on services and products, or treat them
   with their space), unsaved uploads requested in the archive's transaction,
   saved images purged N days after archiving through the storage worker,
   with the owner's reminder and the "never without a full countdown" rule;
   restore before then brings them back. Decide N with Levy (events use 30).
3. **The restore limit check is not the shared one.**
   `vendor-restore.service.ts` `eligibilityFor`/`assertCapacity`: 409, own
   wording, no `vendorMarketplace` gate. Fix: an `assertVendorSpaceRestorable`
   in `vendor-tier-enforcement.util.ts` beside `assertVendorSpaceCreatable`
   (same gate, same count, 403, `tierRefusalMessage` so payments-off and
   custom tiers read right), taken under one lock that creation takes too
   (as `lockEventCreation` does for events).
4. **Saving bypasses `storedFileService.acceptUpload`.** `vendor-media.service.ts`
   re-implements it (and `releaseRemoved` re-implements `requestDeletion`).
   STEERING "Storage": a new kind "signs through `signUpload` and saves
   through `acceptUpload`; it never signs its own". Fix: extend
   `acceptUpload`'s `belongsTo` for the vendor owners and call it per image;
   use `requestDeletion` for removed images. This also brings the
   notification-first size and one place to test.
5. **The migration.** `prisma/migrations/20261204100000_vendor_restore_requests_and_media`:
   re-date it after `20261209190200` (it must sort after what `dev` has
   already applied); find out where `202611281_vendor_restore_requests_and_media`
   ran (dev's database?) and how it got there without being in the repo;
   drop the conditional rename unless that environment really needs it (then
   it's a human's call, not an additive migration). Agents don't touch dev,
   staging or prod databases.
6. **Tests.** Mutations M2 to M6 all survive. Fix: tests for signing and
   saving vendor media (each refusal), the restore workflow (each state, the
   limit with its wording, the lock held by the test, cross-tenant and
   non-member 404s), archive (with the retention once built), and the
   `EVENT_VENDOR` refusal on event uploads; each reverted to see it fail.
7. **Changelog and STEERING.** The branch has no changelog; its routes,
   codes, emails and decisions need one (with the frontend notes), and the
   storage section of STEERING needs the vendor kinds, folders and retention
   once settled.

### Should fix

8. **Undo the reformatting** of the 14 existing files (list in 6), keeping
   only the real changes in the repo's style, so the diff can be reviewed
   and future merges don't conflict.
9. **Repository layer**: move the Prisma calls out of
   `vendor-restore.service.ts`, `vendor-media.service.ts` and
   `upload.service.ts` into `vendor.repository.ts` (or a
   `vendor-restore.repository.ts`), STEERING §2.
10. **Cloudinary calls inside a transaction**: in `vendor.service.ts`
    `createSpace`/`createService`/`createProduct`, validate before opening
    the transaction, as the update paths do.
11. **Vendors flag and plan on uploads**: refuse vendor purposes with
    `vendors` off (422 before anything else, as other switched-off features)
    and check `vendorMarketplace` before signing.
12. **Emails**: build the admin email in a util like
    `custom-tier-email.util.ts` (organisation and space names, sanitised,
    not ids); email the requester when approved or rejected (with the
    reason); add a limiter on `POST /api/vendors/:id/restore-request` (cancel
    and re-request sends a new email each time).
13. **Audit log scope**: don't write tenant users' image edits
    (`VENDOR_*_MEDIA_*`) or refusals (`VENDOR_SPACE_LIMIT_REFUSED`) to the
    super admin's audit log (STEERING: refusals are not recorded); one entry
    per approval, not two; name the action `VENDOR_SPACE_RESTORED` like
    `EVENT_RESTORED`. Levy to confirm whether tenant restore requests belong
    in it at all (custom tier requests are logged on the super admin's side
    only).
14. **Folder shape**: `<env>/t/<tenantId>/v/<spaceId>/<kind>/<uuid>` with the
    service and product on the StoredFile row; drop the never-signed
    "legacy" `/tenants/` folder from `validate`; an `HttpError` (422) for a
    bad owner id instead of a bare `Error`.
15. **Restore keeps `isActive`**: restore only `isArchived`, as before, rather
    than forcing `isActive: true`.
16. **Remove dead code**: `vendorService.reactivateSpace`,
    `vendorRepository.reactivateSpace`,
    `vendorRestoreService.reactivateTenantSpace`, and one of the two direct
    super admin restore routes.
17. **The two scripts** (`scripts/inspect-vendor-schema.ts`,
    `scripts/smoke-vendor-routes.ts`): remove, or move into a test.
18. **Error codes** in a constants object; a code on every vendor 404 or on
    none.

### Nice to have

19. `POST /:id/cancel-restore-request` → `DELETE /:id/restore-request`.
20. Let a member vendor see their archived spaces (`/mine` hides them), or
    don't offer them the request.
21. Batch the plan resolution in `GET /api/admin/vendor-restore-requests`.
22. `requireFeature('vendors')` on `vendor-admin.router.ts`, as the custom
    tier admin router does.
23. Whether "8 images per listing" should be a plan setting (Levy).
24. Foreign keys on the new `StoredFile` owner columns; a clearer name than
    `vendorDraftId` beside `draftId`.

### Pre-existing on dev (not this branch; flagged, not for this merge)

- `vendor-tier-enforcement.util.ts` (lines 65, 112, 137): refusals say
  "Upgrade to CELEBRATE or ELEVATE", naming plans; wrong now SPARK is paid
  and custom tiers exist. The refusals also have no code.
- Vendor space creation takes no lock, so two creates at once can pass
  `maxVendorSpaces`.
- Services and products aren't held to the URL's space, and `GET
  /api/vendors` shows a vendor the whole organisation's spaces (STEERING
  "The assignment lock" lists this).
- The space's owner can set `isVerified` (`vendor.repository.ts`
  `updateSpace`).
- No length or type validation on vendor text fields.

## Changes

- Merge commit 38bda14 (the two conflict resolutions above). Nothing else
  committed.
- This file and its STEERING index line (not committed).
- `evelope_test`: `20261204100000_vendor_restore_requests_and_media` applied
  (additive there). The generated Prisma client regenerated
  (`node_modules`).
- A probe test (`tests/vendor/zz-audit-probe.test.ts`) written, run once and
  deleted; six mutations applied and reverted, every file checked by hash.

## Tests

See Audit summary 8 (mutations) and 9 (full suite). Step 1's vendor tests:
14 files, 139 passed. Typecheck clean (`src` and `tests`).

## Open items / next

- **Levy:** confirm the branch (`feature/vender-continue`); decide N days for
  archived vendor images, whether restore requests and image edits belong in
  the super admin's audit log, and whether the image count is a plan setting;
  find where `202611281_vendor_restore_requests_and_media` was applied.
- **Teammate (Artmash):** the must-fix list, then the should-fix list; push
  the merge (38bda14) or redo it on the branch after the reformatting is
  undone.
- **Frontend (`evelope-front`, branch vendor-continue, dev merged at 9b7f9fb,
  local):** once the backend is fixed, the restore refusal becomes 403 with
  the plan's wording (show the server's message), and vendor users lose
  access to event cover and Memory Hub uploads. The frontend session's own
  audit (its changelog to follow) reports, against this backend:
  - no screen links a vendor admin to a space any more (the Members tab was
    removed; `POST /api/vendors/:id/users` and its client calls are unused),
    so vendor admins can be created (`POST /api/users`, a seat) but not given
    a space;
  - no `VENDOR_*` code is handled, `VENDOR_SPACE_LIMIT_REACHED` included;
  - no service image upload, although the backend signs `VENDOR_SERVICE`;
  - the client sends `tenantId` in the signature body. The backend already
    ignores it for tenant roles (`upload.service.ts` takes the session's
    organisation; only a super admin's is read from the body), so this is
    harmless, but the client should stop sending it.
