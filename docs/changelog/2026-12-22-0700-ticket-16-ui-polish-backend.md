# Ticket 16, UI polish: Round 1 (backend)

## Ticket and round

Ticket 16, UI polish. Round 1, backend: vendor spaces look, feel and behave
like events.

## Branch

`feat/ticket-16-ui-polish-backend`, from `dev` (b7e39e9, up to date with
`origin/dev`).

## Status

Done, not committed. Full suite 2,285 passed, only the 2 known db-guard
failures; 29 revert-and-fail mutations all caught; `npm run db:check-drift`
passes. Decisions 1 to 9 below await Levy's confirmation.

## Brief

As given (2026-12-22), in short.

**Context (decided by Levy, 22 Dec).** The event space and the vendor space
should look, feel and behave the same.

- Archiving or unarchiving a vendor space sends no email and shows no
  notification count (the count was cosmetic; there is no notification
  service). There is no unarchive request: an organisation contacts support
  and the super admin restores.
- The super admin lists every vendor space, archived ones included with
  Restore, like events, with each space's services and each service's
  products one click away.
- Vendor priority placement is removed: there's no prioritisation rule yet.
- Active event cards and vendor space cards show a picture, like archived
  event cards. Events use their cover image, else their invitation design's
  card, else the default card. Vendor spaces use their own image, else the
  default card.
- Events and vendor spaces each get a filter pill defaulting to Active.

**Audit first** (report, then stop if anything doesn't fit):

1. The vendor space archive and unarchive flow: the request endpoint, the
   automatic email, and what feeds the notification count.
2. The super admin's vendor endpoints, and how the event equivalents list
   everything (archived included) with Restore.
3. Every use of vendor priority placement: the setting, ranking, and the
   data screens receive.
4. Whether the tenant's event list and vendor space list return what the
   picture cards need.
5. Whether both lists can be filtered by state on the server.

**Build.**

6. Remove the unarchive request: the endpoint, the automatic email and the
   notification count, and anything only they use. Archiving still works.
   The super admin restores an archived space directly, with an audit entry.
7. Super admin vendor list: every space, archived ones included,
   filterable by state; each space's services and each service's products
   readable by the super admin.
8. Remove vendor priority placement from the settings, ranking and
   responses. Leave the database column (dropped later, like
   `maxGuestsPerEvent`).
9. Add what the picture cards and the state filters need.

Additive migrations only. Tests (revert-and-fail) for each point, then the
full suite on mains power with the PC and screen kept awake (expected: only
the 2 known db-guard failures), and `npm run db:check-drift`.

## Audit summary

1. **Archive and unarchive.** Archiving (`DELETE /api/vendors/:id`) sent no
   email itself. Unarchiving was a request: `POST /api/vendors/:id/restore-request`
   (with `GET /:id/restore-eligibility` and `POST /:id/cancel-restore-request`,
   rate-limited 5 an hour), which emailed the admin addresses
   (`buildVendorRestoreRequestEmail`). A super admin approved or rejected it
   under `/api/admin/vendor-restore-requests` (the requester emailed either
   way), or restored directly (`POST /api/admin/vendors/:id/reactivate`,
   which also approved and emailed a pending request). The notification
   count was `GET /api/admin/vendor-restore-requests/pending-count`, a count
   of `VendorRestoreRequest` rows in `PENDING`; nothing else fed it (the
   console's `/api/admin/stats` doesn't).
2. **The super admin's vendor endpoints** were the request pages above,
   `GET /api/admin/vendors/:id` (one space with every service and product,
   but coordinates and prices as strings) and the direct restore. There was
   no list: the closest was `GET /api/vendors` as a super admin (every
   space, `includeArchived=true` for archived ones, no paging, no
   organisation, no state). Events: the console's `GET /api/admin/events`
   lists every event (templates aside), archived included, filterable by
   `status` (DRAFT, LIVE, FINISHED, CANCELLED, ARCHIVED), paged; Restore is
   `POST /api/events/:id/reactivate` (super admin, held to the plan,
   `EVENT_RESTORED`).
3. **Priority placement** (`vendorPriorityPlacement`): a switch on
   `SubscriptionTierConfig` and `CustomTier` (accepted, stored and returned
   by the tier screen and custom tiers; in `PLAN_SWITCH_KEYS`, the tier
   capabilities with an ELEVATE no-row default, `/api/tenants/me`'s
   `planSettings` and every plan's `values`); ranking in
   `vendor.repository.ts` (nearby: the whole kilometre first, then
   priority, then distance; browse: priority first, then name), via
   `plansWithCapability` / `tiersWithCapability` and
   `vendor-priority.util.ts`; `isPriority` on every discovery listing
   (nearby, browse, the public profile, the event-scoped search). The seed
   wrote it on all three tiers.
4. **Picture cards.** The event list (`GET /api/events`) returns whole
   `Event` rows, so `coverImageUrl` is there, but nothing of the invitation
   design (the card image lives on `InvitationDesign`: an UPLOAD's
   `imageUrl`, a CANVAS design's rendered card `pngStoredFileId`). Missing:
   the design's card. The vendor list returns `imageUrls`, so the space's
   own image was there (no field naming the card's picture).
5. **State filters.** Events: only `?archived=true|false` (archived or not);
   draft, published, completed and cancelled weren't filterable on the
   server (the console's statuses were, for the super admin only). Vendor
   spaces: only `?includeArchived=true` (everything or not archived); no
   archived-only and no listed/hidden (`isActive`).

Nothing in the audit stopped the build.

## Decisions

2026-12-22, Levy (the brief): the context above.

2026-12-22, my choices, within the brief (confirm or change):

1. **What goes with the restore request.** The three tenant routes, the
   rate limiter, both emails (to the admin addresses and to the requester),
   the admin request list, detail, approve, reject and pending count, the
   eligibility check worded for the tenant, the three `VENDOR_RESTORE_REQUEST_*`
   error codes and the 500-character text limit. Files deleted:
   `vendor-restore.service.ts`, `vendor-restore.repository.ts`,
   `vendor-restore-email.util.ts`.
   - **Kept:** the `VendorRestoreRequest` table and enum (no destructive
     migration; old rows stay, read by nothing; a later clean-up can drop
     them), and the audit action names `VENDOR_RESTORE_REQUEST_APPROVED` /
     `_REJECTED` (no longer written, kept so entries already in the log
     still read).
   - Old `PENDING` rows are left as they are: nothing shows or counts them.
     A restore no longer approves one or emails anyone.
2. **The super admin's restore** stays `POST /api/admin/vendors/:id/reactivate`,
   held to the organisation's plan like an event's restore (marketplace,
   then `maxVendorSpaces`, 403 worded for the organisation), under the
   vendor-space lock, `isActive` left as it was, one `VENDOR_SPACE_RESTORED`
   entry, now with `vendorSpaceName` and `activeCountBefore`. It returns
   the space's detail (below), no longer the bare row.
3. **The super admin's vendor routes** (all under `/api/admin`, the vendors
   flag, super admin only, everyone else the global 404), in a new
   `vendor-admin.service.ts` / `vendor-admin.repository.ts`:
   - `GET /vendors?state&search&tenantId&page&pageSize`: paged like the
     console's events (the same paging and search parsers, now exported
     from `admin-console.service.ts`), newest first. No `state` means ALL,
     as the console's event list shows every event; the frontend's pill
     sends `state=ACTIVE` by default. Search matches the name or email.
     Each item: `id, name, email, area, isActive, isArchived, isVerified,
     archivedAt, createdAt, updatedAt, tenant {id, name} | null, state,
     cardImageUrl, serviceCount` (active services); never the address,
     coordinates, users or public ids.
   - `GET /vendors/:id`: as before (archived or not, its organisation, its
     vendor admins, every service with every product) plus `state`,
     `cardImageUrl`, each service's and product's `state` (ACTIVE or
     ARCHIVED), `canRestore` and `restoreRefusal` (the 403's words when it
     wouldn't fit); coordinates and prices now numbers;
     `pendingRestoreRequest` gone.
   - `GET /vendors/:id/services`: every service, archived ones included,
     with `state` and `productCount` (active products).
   - `GET /vendors/:id/services/:serviceId/products`: every product,
     archived ones included, with `state`, prices as numbers; a service of
     another space is a 404.
4. **A space's state.** `ACTIVE` = not archived (the default, as the lists
   always were); within it `LISTED` (`isActive`, in the marketplace) and
   `HIDDEN` (switched off by its owner); `ARCHIVED`; `ALL`. Every space in a
   list carries its own state, `LISTED`, `HIDDEN` or `ARCHIVED`. The same
   rule (`vendorSpaceStateWhere`) for the tenant's list, a vendor admin's
   and the super admin's.
5. **The tenant's vendor list**: `GET /api/vendors?state=` (any case;
   unknown 400). The older `includeArchived=true` still means ALL when no
   state is sent. Each space adds `state` and `cardImageUrl` (its first
   image, else null for the default card).
6. **The event list's states**: `GET /api/events?state=ACTIVE|DRAFT|PUBLISHED|COMPLETED|CANCELLED|ARCHIVED|ALL`
   (any case; ACTIVE by default = not archived, the list as it was). The
   statuses are the ones each event in the list carries (COMPLETED once
   its last day has ended), so the pill filters on what a card shows; the
   console's names for the same rule are LIVE and FINISHED. The rule
   itself is shared with the console (`event-state-where.util.ts`, moved
   out of `admin-console.repository.ts`). `?archived=true` still means
   ARCHIVED; `state` and `archived` together, or an unknown value, are 400.
7. **An event card's picture**: each event in the list adds `cardImageUrl`
   and `cardImageSource` (`COVER`, `INVITATION_DESIGN` or null): the cover
   as stored; else an UPLOAD design's `imageUrl`; else a CANVAS design's
   rendered card while its file is ATTACHED, as a JPEG at most 800px wide
   (`f_jpg,q_auto,w_800,c_limit`, from its public id in our cloud, as
   emails and link previews build it); else null. Designs count only while
   `invitationDesigns` is on. The design itself is never sent with the
   list. Archived events carry it too.
8. **Priority placement** is removed from: `PLAN_SWITCH_KEYS`, the tier
   capabilities (and their ELEVATE no-row default), `plansWithCapability`,
   `tiersWithCapability`, `vendor-priority.util.ts` (deleted), the tier and
   custom tier DTOs, labels and writes, `planSettings`, the seed, and every
   discovery response (`isPriority` gone). The tier and custom tier rows
   leave the column out like `maxGuestsPerEvent` (never returned; sent, it
   is ignored). Ranking: nearby is nearest first by the exact distance
   (the name breaking a tie), the response still in whole kilometres;
   browse is by name.
9. **No migration.** Nothing in the schema changes.

## Changes

Removed:

- `src/modules/vendor/vendor-restore.service.ts`,
  `vendor-restore.repository.ts`, `vendor-restore-email.util.ts`,
  `vendor-priority.util.ts`.
- `vendor.router.ts`: the three restore-request routes;
  `rate-limit.middleware.ts`: `vendorRestoreRequestLimiter` and
  `VENDOR_RESTORE_REQUESTS_PER_HOUR`; `vendor.types.ts`: the three request
  error codes and `RESTORE_REQUEST_TEXT_MAX_LENGTH`.

New:

- `src/modules/vendor/vendor-admin.service.ts`,
  `vendor-admin.repository.ts`: the super admin's list, detail, services,
  products and restore.
- `src/modules/event/event-state-where.util.ts` (the shared status rule),
  `event-list-state.util.ts` (the list's states and their parsing),
  `event-card-image.util.ts` (the card's picture).

Changed:

- `vendor-admin.router.ts`: the five super admin routes above.
- `vendor.repository.ts`: `VENDOR_SPACE_STATES`, `vendorSpaceStateWhere`,
  `vendorSpaceStateOf`, `vendorCardImageUrl`; the lists by state with
  `state` and `cardImageUrl`; priority out of the listing select, the
  response and the ranking.
- `vendor.service.ts`, `vendor.router.ts`: the state on the lists; the
  discovery calls without priority.
- `vendor-tier-enforcement.util.ts`: `assertVendorSpaceRestorable(tenantId, db?)`
  and `vendorSpaceRestoreCheck(tenantId)`, the organisation's wording only.
- `event.repository.ts` (`findList`), `event.service.ts` (`getAll` by
  state, with the card's picture), `event.router.ts` (`?state=`).
- `admin-console.repository.ts` (the shared status rule),
  `admin-console.service.ts` (paging and search parsers exported).
- `admin-audit.types.ts`: comments (the request actions kept for old
  entries; `VENDOR_SPACE_RESTORED`'s details).
- Priority out of `effective-plan.util.ts`, `tier-capabilities.util.ts`,
  `plan-settings.util.ts`, `subscription-tier-config.{type,repository,service}.ts`,
  `custom-tier.{types,repository,service}.ts`, `prisma/seed-steps.ts`.

## Tests

New:

- `tests/vendor/ticket-16-vendors.test.ts` (replaces
  `tests/vendor/vendor-restore.test.ts`):
  - archiving emails nobody, makes no request and no audit entry; the super
    admin's restore emails nobody, even with an old pending request row;
  - the request routes are 404 for a tenant admin and a vendor (asking,
    eligibility, cancelling), and the admin request list, detail,
    approve, reject and pending count are 404 for the super admin; nothing
    changes;
  - the restore: archivedAt cleared, isActive kept, the response's state,
    one `VENDOR_SPACE_RESTORED` entry with the space, its name and the
    count before; 409 when not archived; 403 at the limit in the
    organisation's wording (and the detail's `canRestore: false` with the
    same words), nothing audited; payments off: the free-trial wording;
    holding the vendor-space lock in the test, the restore waits, then
    counts the space created under the lock (403); a tenant admin gets 404;
  - the list: every space of every organisation with archived ones
    (no state: ALL), newest first; each item's keys exactly, its state,
    organisation, card picture (first image) and active service count;
    ACTIVE, LISTED, HIDDEN, ARCHIVED, ALL, search, organisation and paging;
    400 for an unknown state; a tenant admin and a vendor get 404;
  - services and products of an archived space, archived ones included,
    each with its state, prices as numbers, and in the detail too; another
    space's service, an unknown space: 404; the organisation's tenant admin
    and vendor: 404;
  - priority gone: with Elevate's column switched on, two spaces in the
    same whole kilometre come nearest first (the Elevate one further and
    alphabetically first), browse by name, and no `isPriority` in nearby,
    browse or the public profile; the tier screen ignores and never returns
    the setting (the column unchanged), nor does a custom tier, nor `/me`;
  - the organisation's list by state (ACTIVE default, LISTED, HIDDEN,
    ARCHIVED, ALL, `includeArchived=true`, 400), each space's state and
    picture; a vendor admin's list by state, their linked spaces only;
  - creating at the limit is still the shared 403.
- `tests/event/ticket-16-event-list.test.ts`: the cover first (the design
  never sent); an UPLOAD's image; a CANVAS card's JPEG URL; a card no
  longer ATTACHED, no design, or designs switched off: null; archived
  events too; the list by each state, `archived=true|false`, and 400s.

Updated (the removed pieces): `custom-tier-plan.test.ts` and its fixtures
(the whole-tier-versus-merge tests now use `guestExportEnabled`, switched
off on Elevate inside the test, in place of priority); `tier-capability-settings.test.ts`
(the priority test now shows the column does nothing); `tenant-me-plan-settings.test.ts`;
`vendor-public-profile.test.ts` and `vendor-admins.test.ts` (no
`isPriority` in the listing's keys; the eligibility check replaced by a
list check); `ticket-14-sms-fulfilment.test.ts` (the restore email gone
from the admin-email builders and the file list).

The changed and new files: 13 files, 165 tests, all passed.

Revert-and-fail: 29 mutations, each applied to the source with its test
file run and the file put back, all caught in the end:

- M1 the restore sends an email; M2 the restore-request route back; M3 the
  pending count back; M4 no audit entry on restore; M5 restore without the
  vendor-space lock; M6 restore not held to the plan;
- M7 the admin list's default leaves archived out; M8 the admin list
  ignores the state; M9 admin services hide archived; M10 admin products
  hide archived; M11 the admin vendor routes not super-admin only; M12 a
  product list reachable through another space;
- M13 `isPriority` back in the listing; M14 nearby banded by the whole
  kilometre then name; M15 tier rows return the setting; M16 the tier
  update writes it; M17 custom tiers return it; M18 `/me` carries it;
- M19 the design before the cover; M20 a CANVAS card shown whatever its
  file's status; M21 designs shown with the feature off; M22 no CANVAS
  card at all;
- M23 the event list defaults to ALL; M24 PUBLISHED and COMPLETED swapped;
  M25 `archived=true` ignored;
- M26 the tenant vendor list defaults to ALL; M27 a space's picture from its
  last image; M28 HIDDEN means listed; M29 a vendor admin's list ignores
  the state.

M27 first survived: the tenant list's space had one image, so first and
last were the same. It now has two, and the mutation is caught. M23's first
run exited failing with every test skipped (not a real catch); run again by
hand, it fails on the right assertion (the archived event in the default
list).

Full suite (2026-12-22, 10:22 to 10:35, on mains power, kept awake with
`SetThreadExecutionState(0x80000003)`, confirmed set): 216 files (213
passed, 1 failed, 2 skipped), 2,297 tests: 2,285 passed, 10 skipped, 2
failed, both the known `tests/auth/db-guard.test.ts` failures (`DATABASE_URL`
unset locally). No standby during the run (System 506/507 only at 10:20:39,
before it started; no event 42).

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly; this round adds no migration).

## Open items / next

- **Frontend** (next round), from this API:
  - Remove the vendor space "Request restore" flow (the eligibility read,
    the request and cancel buttons), the super admin's restore requests
    page (`/admin/vendor-restore-requests`), its menu entry and its pending
    count badge. An archived space can say to contact support.
  - The super admin's vendor list: `GET /api/admin/vendors` (send
    `state=ACTIVE` for the pill's default; `items`, `page`, `pageSize`,
    `total`), each with Restore when `state` is ARCHIVED
    (`POST /api/admin/vendors/:id/reactivate`, which returns the detail;
    403 has the words to show; `canRestore` / `restoreRefusal` on the
    detail say so before clicking). Services: `GET /api/admin/vendors/:id/services`;
    products: `GET /api/admin/vendors/:id/services/:serviceId/products`.
  - The detail's coordinates and product prices are now numbers (they were
    strings); `pendingRestoreRequest` is gone.
  - Remove every priority placement switch (tier screen, custom tier form,
    any "priority" badge on vendor cards); `isPriority` and
    `vendorPriorityPlacement` are no longer sent.
  - Picture cards: events use `cardImageUrl` (null: the default card),
    vendor spaces `cardImageUrl` (null: the default card).
  - Filter pills: `GET /api/events?state=` (ACTIVE default; DRAFT,
    PUBLISHED, COMPLETED, CANCELLED, ARCHIVED, ALL) and
    `GET /api/vendors?state=` (ACTIVE default; LISTED, HIDDEN, ARCHIVED,
    ALL). `?archived=true` and `?includeArchived=true` still work.
- **Later clean-up**: drop the `vendorPriorityPlacement` columns (with
  `maxGuestsPerEvent`), the `VendorRestoreRequest` table and its enum.
- **STEERING**: the "Admin email addresses" project rule still lists
  "vendor restore requests" among admin notifications; that email no
  longer exists. Left as it is (rules change only by a new line); worth a
  line when the rules are next tidied.
- The marketplace refusal when a super admin restores a space on a plan
  without the marketplace still reads "Upgrade your plan to restore a
  vendor space." (unchanged from before): worded for the organisation, not
  the super admin.
