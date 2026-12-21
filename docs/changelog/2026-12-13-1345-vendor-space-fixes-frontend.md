# Vendor space fix round (frontend)

## Ticket and round

Vendor space, fix round after the review of 11 Dec (`2026-12-11-1841-vendor-space-review-frontend.md`), the frontend half of `2026-12-13-1348-vendor-space-fix-round.md`.

## Branch

`vendor-continue` (evelope-front), on the merge commit 9b7f9fb. Nothing committed in this round.

## Status

Built and tested, not committed. Aligned with the backend's final contract of 13 Dec (its changelog's "Frontend" section): the refusal codes, the image save shape, signing without `vendorDraftId`.

## Brief

As given (2026-12-13), in short. Fix the review's must fix and should fix items, plus the nice-to-haves.

Must fix:
1. Restore dev's API URL.
2. Delete `src/app.zip` and the backend route notes.
3. Make every spec compile.
4. The dashboard's vendor card: platform-wide counts, or hidden.
5. Undo the reformatting.
6. The shared see-plans rule.
7. The restore refusal at the limit.
8. The 360px layout breaks.

Should fix:
9. Confirm archive and Approve.
10. Archived spaces like archived events.
11. Retry's URL.
12. `/admin/vendors/:id` and unused code.
13. No `tenantId` on upload requests.
14. Service images.
15. The bell's count on open and after a decision.

Nice to have:
16. Naming, plain words, dates, prices, dashes, tap targets, no nested buttons.

Tests:
17. Specs for the three uncaught mutations and items 1 to 15; revert-and-fail; layout at 360, 390 and 1280px; the full suite.

Sync this file to the backend's `feature/vender-continue` (STEERING.md and `docs/changelog/` only). Don't commit.

## Audit summary

The review's findings, by number, and what this round did:

| # | Finding | Now |
|---|---|---|
| 1 | Dev build pointed at localhost | Fixed: dev's URL restored. |
| 2 | `src/app.zip` and a 1,671-line backend spec committed | Fixed: both deleted (working tree). |
| 3 | No spec compiled | Fixed: the members spec is replaced by `vendor-space-detail.spec.ts`. |
| 4 | Dashboard card fired requests and showed this organisation's counts | Fixed: card hidden, dashboard identical to dev; the platform-wide count is a backend item. |
| 4a | Reformatted files broke `design-editor.source.spec` | Fixed: every reformatted hunk reverted. |
| 5 | No way to put a vendor admin on a space | Decision: the next feature replaces it (see Decisions). |
| 6 | Plan wording outside the see-plans rule | Fixed. |
| 7 | Dead Send button at the limit | Fixed: the server's message, see-plans, Close only. |
| 8 | Three 360px breaks | Fixed; checked in the browser. |

## Decisions

- 2026-12-13 (Levy): the super admin dashboard's vendor card is hidden for now (item 4); a platform-wide count is a later backend item.
- 2026-12-13 (Levy): the Members tab stays removed; the next feature (create a vendor admin and assign them a space) replaces it. Not rebuilt in this round.
- 2026-12-13 (Levy): no vendor screen names a plan in its wording (for example "Upgrade to Celebrate or Elevate"); they show the server's message and the shared see-plans rule. A spec checks it.
- 2026-12-13 (Claude): reformatting was undone hunk by hunk against `origin/dev`: hunks equal once whitespace, quote style and trailing commas are ignored were reverted, and real changes were kept. Dev itself isn't Prettier-clean, so running Prettier would have reformatted dev's own lines too. Each touched file now differs from dev only by real changes.
- 2026-12-13 (Claude): dev's coordinates notice on the vendor form is restored; the branch had removed it with no replacement.
- 2026-12-13 (Claude): the sidebar keeps "Vendor Space" next to "Event Space", and the guard specs pin it. The section's own page and tab title say "Vendors".
- 2026-12-13 (backend peer, final contract): `vendorDraftId` is gone everywhere (signatures and the create DTOs). A signature sends `purpose` plus the vendor ids that exist; a new space signs `VENDOR_SPACE` with none. Never `tenantId` (the console has no super admin listing create). `imageUrls` and `imagePublicIds` are the same length; both empty removes every image; both left out leaves them as they are.
- 2026-12-13 (Claude, checked with the backend): older images (saved before this round, with `imageUrls` but no `imagePublicIds`) are kept only while the person leaves the image alone. Then the save sends neither list, the backend's one way to leave images as they are.
  - If the person removes the image, both lists go empty. If they upload a new one, only the new pair is sent. **Either way, every older image is dropped from the record.** Nothing is deleted from storage: older images have no stored file.
  - The dialog shows only the first image, so a product with several older images loses the others when its image is replaced. No warning is shown.
  - A save never sends lists of different lengths.
  - Closed by Levy's decision below.
- 2026-12-13 (Levy, relayed by the backend session): older vendor images may be dropped, as built, with no special handling. They exist only in dev's test data (vendor spaces were never live in production). Replacing or removing an image may drop them all, including the ones the dialog doesn't show.
- 2026-12-13 (Claude): vendor saves retry while the upload isn't ready (`retryWhileUploadNotReady`, as event saves do).
- 2026-12-13 (Claude): unused code added by the branch is removed (`reactivateVendorSpace`, `cancelRestoreRequest`, `reactivateFallback`, `openDetail`, the `vendors/:id` admin route). Dev's own `assignVendorUser`, `addSpaceMember` and `removeSpaceMember` stay for the next feature.

## Changes

Paths are under `eventgenie-front/src/`.

**Must fix**
1. `environments/environment.development.ts`: dev's API URL.
2. Deleted `app.zip` and `../VENDOR_RESTORE_AND_UPLOAD_BACKEND_ROUTES.md`.
3. `app/features/vendor-space/vendor-space-detail/vendor-space-detail.members.spec.ts` is deleted; `vendor-space-detail.spec.ts` replaces it.
4. `app/features/admin/console/console-dashboard.ts` and `console.css` are dev's again: no vendor card, no extra requests.
5. Reformatting undone in:
   - `app/features/admin/admin.routes.ts` (now dev plus the two restore routes);
   - `core/models/upload.model.ts`;
   - `core/services/uploads.service.ts`;
   - `shared/components/file-upload/file-upload.ts`;
   - `app/features/admin/admin-shell/admin-shell.ts`, `.html` and `.css`;
   - `app/features/vendor-space/vendor-space-form/*`.
6. The see-plans rule:
   - `vendor-space-list.html` and `vendor-space-form.html` use `<app-see-plans feature="Vendor spaces">`;
   - "Upgrade Now" is gone;
   - the form's lock is one panel: "Vendor spaces aren't in your plan" with payments on, and the free-trial wording with payments off.
7. The restore at the limit:
   - new `app/features/vendor-space/vendor-restore-dialog/vendor-restore-dialog.ts`. It checks `restore-eligibility` first. Refused shows the server's message, see-plans and Close only. A 403 `VENDOR_SPACE_LIMIT_REACHED` from the check or the send shows the same. Other failures show "Try again".
   - New `vendor-errors.ts` covers the backend's final codes:
     - `VENDOR_SPACE_NOT_ARCHIVED`, `VENDOR_UPLOADS_UNAVAILABLE`, `VENDOR_UPLOAD_INVALID`, `VENDOR_MEDIA_INVALID`/`_TOO_MANY`/`_TOO_LARGE`, `VENDOR_RESTORE_REQUEST_INVALID`/`_NOT_FOUND`/`_ALREADY_RESOLVED`, `UPLOAD_NOT_FOUND` and `UPLOAD_ALREADY_USED` each get plain words;
     - the 429 rate limit reads "You've asked several times in the last hour. Please try again later.";
     - `VENDOR_SPACE_LIMIT_REACHED`, a plain 404 and a plan without the marketplace (403, no code) show the server's message.
8. Layout at 360px:
   - the space name wraps at word boundaries (`overflow-wrap: break-word`, `word-break: normal`) in `vendor-space-detail.css`;
   - "+ New Vendor Space" stays on one line (`white-space: nowrap`) in `vendor-space-list.css`;
   - the bell is a 44px link that doesn't shrink, with smaller top bar gaps under 480px, in `admin-shell.css`.

**Should fix**

9. Confirmations:
   - archiving a service or a product asks first ("Archive this service?", "Keep it");
   - archiving a space asks first;
   - the super admin's Approve asks "Restore this vendor space?";
   - Turn Down asks for a reason.
10. Archived spaces, as archived events work:
    - Active and Archived views (`?view=archived`, `aria-current`);
    - a neutral "Archived" badge;
    - "Request restore" on the archived card;
    - a `role="note"` banner on the space's page with "Request restore";
    - nothing editable while archived.
11. Retry asks for the space in the address (`spaceId`), not the one that failed to load.
12. The `vendors/:id` admin route is removed (nothing linked to it), along with the unused code listed in Decisions.
13. `core/services/uploads.service.ts` sends `vendorSpaceId`, `vendorServiceId` and `vendorProductId` only when known, and never `tenantId`. `file-upload.ts` takes them as `vendorContext`.
14. Service images:
    - upload, replace and remove in the service dialog (`purpose="VENDOR_SERVICE"`);
    - saved as `imageUrls`/`imagePublicIds` through `vendor-images.ts`; an empty list means removed;
    - the same for products and the space's cover.
15. The bell asks for the count when the console opens and after an approve or a reject (`VendorRestoreRequestsService.changed`). No timer, no reload on navigation.

**Nice to have (16)**
- Names:
  - "Vendors" for the section (page title and tab);
  - "Vendor space" for the space;
  - tab titles "Vendors | e-velope", "Vendor Space | e-velope" and "Products | e-velope".
- Plain words: restore statuses read Waiting, Approved, Turned down and Withdrawn; "Fits their plan" and "Over their plan's limit" replace "tier".
- Dates: South African, in `vendor-labels.ts` ("13 December 2026 at 10:30", Johannesburg time).
- Prices: `formatRand`, so "R24,500.00"; other currencies read "USD 1,250.00"; "Price on request" when there's no price.
- Dashes restored ("Optional — …", "ZAR — South African rand", `── Section ──` comments).
- Tap targets: 44px for the back links, view links, filters, Request restore, the switcher and the bell.
- No nested buttons: list cards are `<article>`, and the restore list items are links.

**Files**
- New:
  - `app/features/vendor-space/vendor-errors.ts`, `vendor-labels.ts`, `vendor-images.ts`;
  - `vendor-restore-dialog/vendor-restore-dialog.ts`.
- Rewritten:
  - `vendor-space-list/*`, `vendor-space-detail/*`;
  - `app/features/admin/vendor-restore-requests/*`.
- Edited:
  - `vendor-space-form/*`, `vendor.routes.ts`;
  - `app/features/vendor-portal/vendor-portal.routes.ts` (title);
  - `core/services/vendor.service.ts`;
  - `app/features/admin/services/vendor-restore-requests.service.ts`.

## Tests

New specs:
- `vendor-space/vendor-space-detail/vendor-space-detail.spec.ts` (9, replaces the members spec):
  - Retry asks for the same space;
  - Archive is asked first, for a service and for a product;
  - rand prices and "Price on request";
  - a new product is saved with its image;
  - an archived space shows its note and Request restore and allows no editing;
  - read-only for an event admin;
  - editing an older product without touching its image sends neither list;
  - removing an older product's image sends both lists empty.
- `vendor-space/vendor-restore-dialog/vendor-restore-dialog.spec.ts` (5):
  - at the limit: the server's message, See plans and only Close, and no request sent;
  - a 403 `VENDOR_SPACE_LIMIT_REACHED` from the check;
  - an event admin sees the ask line;
  - a tenant admin with payments off sees neither line;
  - within the plan, Send request posts once.
- `vendor-space/vendor-space-list/vendor-space-list.views.spec.ts` (6):
  - Active and Archived views;
  - a neutral Archived badge;
  - no button inside a button;
  - Archive is asked first;
  - the see-plans rule for each role, with payments on and off;
  - no "Upgrade Now".
- `vendor-space/vendor-space-form/vendor-space-form.lock.spec.ts` (3): the lock panel for each role, with payments on and off.
- `vendor-space/vendor-helpers.spec.ts` (12):
  - every known code reads as words;
  - the limit keeps the server's words;
  - the 429 and an expired upload;
  - a plain 404;
  - South African dates;
  - prices;
  - status and category words;
  - image fields, including an older image (no public id) sent as neither list;
  - the signature request has the vendor ids and no `tenantId`;
  - **no vendor screen names a plan** (Levy's decision; it scans vendor-space, vendor-portal and the restore-requests page);
  - a save refused with `UPLOAD_NOT_READY` is sent again.
- `admin/admin-shell/admin-shell.restore-count.spec.ts` (2): the count is asked for once on open, never on a timer, and again after an approve and after a reject.
- `admin/vendor-restore-requests/vendor-restore-requests.spec.ts` (3):
  - status words and South African dates, never the codes;
  - Approve is asked first;
  - over the limit: the server's message and no Approve.

Revert-and-fail: each mutation applied alone, its spec run, and the file restored byte for byte. All 14 were caught:

| Mutation | Fails |
|---|---|
| M1: a restore request sent when the plan has no room (review gap) | 2 |
| M2: the upload request drops the vendor ids (review gap) | 1 |
| M2b: the upload request sends `tenantId` | 1 |
| M3: a new product saved without its image (review gap) | 1 |
| M4: a service archived without asking | 1 |
| M5: Retry uses the loaded space's id | 1 |
| M6: the bell polls every 30 seconds | 1 |
| M7: Approve without asking | 1 |
| M8: the list's limit notice shows "Upgrade Now" | 3 |
| M9: a vendor screen names a plan | 1 |
| M10: raw status codes | 2 |
| M11: a vendor save not retried on `UPLOAD_NOT_READY` | 1 |
| M12: the 429 shown raw | 1 |
| M13: an older image sent as its URL with no public id | 1 |

Layout: a temporary harness (the real TenantShell and AdminShell with mocked responses) ran on headless Chrome at 360, 390 and 1280px. It covered 20 page states: list, at the limit, as an event admin, the archive dialog, the archived view, the restore dialog, detail, detail as an event admin, an archived space, the service archive dialog, the service dialog, products, the product dialog, the form, the form locked (tenant admin and event admin), restore requests list and detail, the approve dialog, and the dashboard.
- No page scrolls sideways at any width.
- The space name wraps at word boundaries.
- "+ New Vendor Space" stays on one line (44px).
- The bell never overlaps the logo.
- The dashboard has no vendor card and no errors.

The harness found three things, now fixed:
- the restore dialog had no panel (it now uses `confirm-modal.css`, like the other `app-modal` dialogs);
- the restore-request header squeezed the title at 360px (it now stacks);
- `--eg-danger` doesn't exist, so the bell's count was invisible. The bell and the restore page now use `--eg-btn-coral` / `--eg-coral-soft`, and no touched file uses an undefined variable.

The remaining items under 44px are dev's own: the skip link (shown only on focus), the 39px rows of the organiser sidebar at 1280px, the dashboard's event status chips, and native form fields.

Not from this round: dev's `.eg-page` rule `overflow-wrap: anywhere` applies to every heading. The vendor space's name overrides it.

Builds and suites:
- `ng build`: passes, no warnings.
- Vendor, admin, vendor portal and core services specs: 43 files, 387 passed.
- Full suite:
  - run 1: about 80 files failed to load, with no test failures;
  - run 2: 37 failed in 4 guest RSVP and order-page files, which passed alone (40 of 40), the known load cascade;
  - run 3: **3,066 passed, 0 failed (296 files)**;
  - after the final-contract changes: **3,069 passed, 0 failed (296 files)**, and `ng build` passes again; the vendor-space specs after the last image-fields change and the two older-image specs: 41 passed.

## Open items / next

- **Backend (Levy, 13 Dec):** a platform-wide vendor count endpoint, so the super admin dashboard can show a vendor card again.
- **Next feature:** create a vendor admin and assign them a space, replacing the Members tab. `VendorsService.assignVendorUser`, `addSpaceMember` and `removeSpaceMember` (dev's) are kept for it.
- The backend still has `POST /api/vendors/:id/cancel-restore-request`, but no screen withdraws a request. If one is wanted, it's a small follow-up.
- Restore requests return `adminNotified` / `requesterNotified`; no screen shows them yet.
- Commit both repos when Levy is ready. Nothing is committed here; the deletions of `src/app.zip` and the route notes are in the working tree only.

