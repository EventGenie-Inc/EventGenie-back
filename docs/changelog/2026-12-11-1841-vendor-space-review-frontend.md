# Vendor space review (frontend)

## Ticket and round

Vendor space, review and audit of the frontend (a teammate's branch), the frontend half of `2026-12-11-1840-vendor-space-review.md`.

## Branch

`vendor-continue` (evelope-front). Its last commit is the teammate's 9c7f8b6 "added image upload and other updates". This round added one merge commit of `origin/dev`, 9b7f9fb, local and not pushed. `vendor_space` is already inside this branch. `feature_vendor-space` (October, 156 commits behind dev) was not reviewed.

## Status

Done, not committed (the merge commit only; this file and the STEERING line are uncommitted). No code was changed beyond the merge.

## Brief

Copy STEERING.md and docs/changelog/ from the backend's vendor branch and read its vendor space review. Step 1: fetch, check out the vendor branch, merge `origin/dev`, resolve every conflict keeping dev's work (Free plan, prices from `/api/config/plans`, seat and publish refusals, Team ▸ Users/Calendar, the test-setup safety net), run the build and the vendor specs; the merge commit is the only commit allowed. Step 2: audit without changing code: plan gating, seat refusals, images, archive and restore, patterns and naming, plain words, accessibility and layout at 360px, 390px and laptop width, specs (coverage, revert-and-fail, the full suite). Findings by severity; this changelog synced to the backend's vendor branch.

## Audit summary

### Step 1: the merge

Three files conflicted; every other file merged cleanly. The teammate's branch touched none of dev's plan, seat, Team or test-setup files, so all of that arrives exactly as on dev.

| File | Resolution |
|---|---|
| `features/admin/admin-shell/admin-shell.html` | Dev's sidebar kept (collapse toggle, then the nav with `id="admin-rail-nav"`, `sidebar.toggle()` / `sidebar.expand()`). The branch's copy of the nav above the toggle was dropped: keeping it would show two navs, and it called `expandRail()`, which no longer exists. |
| `features/admin/admin-shell/admin-shell.css` | Both kept: the branch's alerts bell and count, then dev's `.eg-ashell__content--wide`. |
| `features/admin/console/console.css` | Both kept: the branch's `.vendorMetric` row, then dev's `.eg-con__tickets`. |

Auto-merged files checked by hand against dev: `admin-nav.config.ts`, `admin-shell.ts` and `admin.routes.ts` add the branch's lines (Vendors ▸ Restore Requests, the pending-count bell, three routes) and drop nothing of dev's. But the branch's reformatting of four existing `loadComponent` lines in `admin.routes.ts` came along with them (finding 4a).

Build: `ng build` passes. Vendor specs: **no spec can compile on this branch.** `vendor-space-detail.members.spec.ts` calls `flushUsers()` and `openMembers()`, which 9c7f8b6 deleted along with the Members tab. `tsconfig.spec.json` type-checks every spec, so this one file stops every test run (`--exclude` doesn't help). This was on the branch before the merge.

### Findings

Paths are under `eventgenie-front/src/app/` unless they say otherwise.

**Must fix**

1. `environments/environment.development.ts` (in `src/`): 9c7f8b6 changed `apiUrl` to `http://localhost:5000`. Every dev build would call localhost.
2. `src/app.zip` (1.9 MB, 1,070 files): a snapshot of `src/app` from 27 Nov, committed into the repo.
3. `features/vendor-space/vendor-space-detail/vendor-space-detail.members.spec.ts`: does not compile, which blocks the whole suite. With the two calls taken out, its one remaining test still fails: it never runs `detectChanges()` after the responses, and it expects a "Delete Vendor" button the page doesn't have. Its header still describes the member tests it no longer has.
4. `features/admin/console/console-dashboard.ts`: the new Vendors card sends `GET /api/admin/vendor-restore-requests/pending-count` and `GET /api/vendors?includeArchived=true`, which `console.spec.ts` doesn't expect. 35 console tests fail as a result. It also reads the super admin's vendor counts from the tenant endpoint (`getMySpaces`), which is scoped to the caller's own organisation, so the numbers aren't platform-wide.
4a. `features/admin/admin.routes.ts`: 9c7f8b6 reformatted the file, wrapping `loadComponent: () => import('../events/design-editor/design-page')…` over two lines. `features/events/design-editor/design-editor.source.spec.ts`, which checks that Fabric stays in a lazy chunk, reads that exact line and now fails. It merged cleanly because dev hadn't changed those lines; changing it back is the author's job, since the merge commit was the only change allowed.
5. Vendor admins can't be put on a space any more. 9c7f8b6 removed the Members tab, and no other screen calls `assignVendorUser` / `addSpaceMember` (`core/services/vendor.service.ts`). A vendor admin invited on Team ▸ Users is left with an empty Vendor Portal. `vendor-space-detail.ts` still injects `UsersService` and keeps `canManageMembers`, both unused.
6. Plan wording skips the shared see-plans rule (`shared/components/see-plans/see-plans.ts`):
   - `vendor-space-list.html`: "Upgrade to access vendors" and "Upgrade for more vendors" are bare links to `/subscription`, shown to every role. An event admin should see "Ask your account admin to upgrade."
   - `vendor-space-form.html`: "Plan Upgrade Required" and "Upgrade Now" show to every role, and even while payments are off.
   - Neither page uses `<app-see-plans>`.
7. Restore requests at the plan limit (`vendor-space-list.html`, `vendor-space-list.ts` `confirmRestoreRequest`): when eligibility says no, the dialog still shows the red "Send Restore Request" button, and clicking it does nothing. There's no next step (see plans, or archive another space). No `VENDOR_SPACE_LIMIT_REACHED` or other `VENDOR_*` code is read anywhere, although the branch's own backend spec says the frontend should handle the code. The backend review (must fix 3) moves this refusal to the shared check: 403, the plan's wording. The frontend should then show the server's message with `<app-see-plans>`, as the event limit does.
8. Layout at 360px (harness screenshots):
   - `vendor-space-detail.css`: "Edit Vendor" stays beside the header, squeezing the name to about 140px, so it breaks mid-word ("Photogra / phy").
   - `vendor-space-list.css`: the disabled "+ Create Vendor" chip wraps onto three lines.
   - `admin-shell` top bar: the new bell overlaps the e-velope logo.

**Should fix**

9. Seat refusals: nothing to do. Vendor admins are added and reactivated only on Team ▸ Users and the super admin's organisation page, which already handle `SEAT_LIMIT_REACHED`. The vendor screens add no one (finding 5). The backend review (Seats) confirms that archiving or restoring a space never touches its users and that linking a user to a space changes no count, so "Approve and Restore" (`features/admin/vendor-restore-requests/vendor-restore-requests.ts`) can't meet a seat refusal.
10. One-click destructive actions with no confirmation: archiving a service or product (`vendor-space-detail.ts` `archiveService` / `archiveProduct`), and the super admin's "Approve and Restore". Events and vendor spaces ask first.
11. Archive and restore compared with events (`features/events/events-list/events-list.html`, `manage-event.html`):
    - Events switch views with links (`?view=archived`, `aria-current`). Vendor spaces use button chips with no pressed state and no link.
    - Archived events get the neutral badge. Archived spaces get "suspended" (red).
    - An archived event's page explains itself in a note. An archived space's page shows only the badge.
    - The archive dialog says restoring means contacting e-velope support, while the card offers "Request Restore". The list's `restoreMessage` and the comment about a "Restore requires support" pill are left over from before the restore flow.
    - A space with a pending request still offers "Request Restore".
12. Retry after a failed first load (`vendor-space-detail.html`): it calls `loadSpace(space()?.id || '')`, so it requests `/api/vendors/` with no id.
13. `features/admin/admin.routes.ts` `vendors/:id`: linked from nowhere. It reuses the organiser's detail page, whose Back button goes to `/vendor-space`. `reactivateFallback` in `vendor-restore-requests.ts` is unused too.
14. Uploads (`shared/components/file-upload/file-upload.ts`, `core/services/uploads.service.ts`):
    - The signature request sends `tenantId` from the browser. Harmless: the backend's `upload.service.ts` takes a tenant role's organisation from the session and reads `tenantId` only from a super admin's request (backend review, 11 Dec). The client should still stop sending it.
    - The two `requestSignature` branches differ only by the context argument.
    - `VENDOR_SERVICE` is a purpose, but the service dialog has no image upload.
15. `eventgenie-front/VENDOR_RESTORE_AND_UPLOAD_BACKEND_ROUTES.md`: a 1,671-line backend spec kept in the frontend. It belongs in the backend's docs.
16. Specs miss the new behaviour. Revert-and-fail shows nothing protects the restore eligibility check, the vendor upload context, or the product's draft image id (see Tests). There's no spec at all for the restore-requests page, the bell, or the console's Vendors card.
17. The admin shell asks for the pending count every 30 seconds and on every page change, whichever page is open.

**Nice to have**

18. Plain words and naming:
    - The nav says "Vendor Space", the heading "Vendors", the tab title "Vendor Spaces", and the buttons "Create Vendor", "Archive Vendor" and "Control Center". "Vendor" means both a listing and a person ("Assigned: 1 vendor assigned").
    - Raw status codes are shown ("PENDING").
    - "Tier limit" is used where the rest of the app says "plan".
    - Dates use the browser locale (`toLocaleString`: "12/10/2026, 10:30:00 AM").
    - Prices are unformatted ("ZAR 24500").
    - Read-only users see "Add products".
    - The products route title is just "Products", without "| e-velope".
    - Em dashes were lost in copy and comments ("Optional what the service includes.", "ZAR South African Rand", "_proven").
19. Accessibility:
    - Each list card is `role="button"` with buttons inside it.
    - The products screen has no `<h1>`.
    - The space switcher is `role="menu"` without arrow keys.
    - Tap targets under 44px at 360px: the Active/Archived chips (36px), Edit and Archive (24px), "Upgrade for more vendors" (16px), "← All restore requests" (20px).
20. Patterns:
    - `CommonModule` and `styleUrls` where the codebase uses standalone imports and `styleUrl`.
    - Role checks as strings (`'TENANT_ADMIN'`) instead of `Role`.
    - camelCase classes (`vendorCover`, `productGrid`, `vendorMetric`) beside the `eg-` BEM names.
    - `any` in the response normalisers.
    - Event-handler-per-field forms where other screens use `createForm`.

What is right: routes and nav gate as the other features do (`featureGuard`, `roleGuard`, `tierGuard` with `planSetting: 'vendorMarketplace'`; nav entries locked, not hidden). Limits and locks come from `TierGateService` / `planSettings`, never a plan name (the only plan names are test fixtures). Payments-off wording uses `launchUnavailableMessage` / `launchLimitMessage`. Images: one cover per space and one per product, JPG, PNG or WebP up to 5 MB, checked on the device first, with Replace and Remove, and a local preview kept if Cloudinary's copy is slow to load. At 390px and 1280px nothing scrolls sideways or overflows.

## Decisions

- 2026-12-11 · The branch reviewed is `vendor-continue`: the checked-out one, holding the teammate's latest commit and already containing `vendor_space` (the brief left the name as a placeholder). Claude.
- 2026-12-11 · Spec and suite results were taken with a temporary, uncommitted edit that removes the two undefined calls from `vendor-space-detail.members.spec.ts` (otherwise nothing compiles), run in a scratch worktree, never in the checkout. Claude.

## Changes

- Merge commit 9b7f9fb (`origin/dev` into `vendor-continue`), resolutions above. Nothing else.
- This file and its STEERING index line (uncommitted), copied to the backend's `feature/vender-continue` working tree.

## Tests

- `ng build`: passes.
- Vendor, admin and upload specs (31 files, with the temporary spec edit): 264 passed, 36 failed: 35 in `console.spec.ts` (finding 4) and 1 in `vendor-space-detail.members.spec.ts` (finding 3).
- Revert-and-fail, each alone (vendor-space, file-upload and core/services specs):
  - Create allowed past `maxVendorSpaces`: fails 2 (limit wording, free-trial limit wording). Caught.
  - The locked message changed: fails "vendorMarketplace off locks creation". Caught.
  - Upload preview fallback removed: fails the file-upload dimensions test. Caught.
  - A restore request sent while not eligible: nothing fails. Gap.
  - The vendor upload context dropped from the signature request: nothing fails. Gap.
  - A new product's `vendorDraftId` dropped: nothing fails. Gap.
- Layout: a temporary harness (real TenantShell and AdminShell, mocked responses) on headless Chrome at 360, 390 and 1280px over 14 page states (list, at limit, event admin, archive and restore dialogs, detail, products, product dialog, form, form locked, restore requests list and detail): no page scrolls sideways at any width. Findings 8 and 19 come from it. The console's Vendors card was not checked visually (the harness's stats fixture was wrong).
- Full suite (with the temporary spec edit; the test-setup safety net is on): 2,995 passed, 37 failed in 3 files, not the expected 0. The failures are `console.spec.ts` (35, finding 4), `vendor-space-detail.members.spec.ts` (1, finding 3) and `design-editor.source.spec.ts` (1, finding 4a). All three follow from 9c7f8b6, not from flakiness: each fails the same way every run. The safety net reported no real request. Without the temporary edit nothing runs at all (finding 3).

## Open items / next

- For the branch's author: findings 1 to 8 (with 4a) before this branch goes to dev.
- With the backend fixes (`2026-12-11-1840-vendor-space-review.md`): show the restore refusal's 403 in the server's words with `<app-see-plans>` (finding 7). Vendor users lose event cover and Memory Hub uploads; check that no vendor screen relies on them. Agree how vendor admins are put on a space now that the Members tab is gone (finding 5).
- `feature_vendor-space` (October) was not reviewed. Is it abandoned?
