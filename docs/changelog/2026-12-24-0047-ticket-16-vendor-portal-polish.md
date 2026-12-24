# Ticket 16 UI polish, Round 10 frontend: the vendor portal's sidebar and navigation, its edit page, and "Vendor Admin"

## Ticket and round

Ticket 16, UI polish, Round 10 (frontend): the vendor portal for a vendor
admin (`EVENT_VENDOR`). The collapsed menu as an icon rail like the
organisation's, no way "back" to a chooser that would only land on the same
vendor, no flash of the chooser on the way in, and a clear state for a
vendor admin with no vendors. After review: Edit Vendor for a vendor admin
(a portal edit page), and the role named "Vendor Admin" in the super
admin console.

## Branch

`feat/ticket-16-vendor-portal-polish` (evelope-front), from `dev` at
4bf7e8d (up to date with `origin/dev`, Round 9 merged), worked in the
worktree `eventgenie-front/tmp/portal`. Started 24 Dec, 00:47 SAST.

## Status

Done; committed and merged into dev (after Levy's approval of the first
part, 24 Dec). Every item built and checked: the new specs, 46
revert-and-fail mutations (all caught), the build, the spec typecheck,
the full suite (0 failures), and the browser at 360, 390 and 1280px,
collapsed and expanded, with none, one and several vendors, and the
portal edit page. Docs synced to backend
`docs/ticket-16-vendor-portal-polish` (worktree, from backend dev at
477a7ab).

## Brief

As given (2026-12-24), from what Levy saw on dev signed in as a vendor
admin with one vendor: collapsed, the sidebar squashed "MY VENDORS" into
broken letters and showed an empty box where the vendor was; "← Back to my
vendors" showed with only one vendor and landed back on the same vendor;
the "Choose a vendor" card flashed with loading placeholders before
redirecting.

Audit first: how the tenant shell's sidebar collapses (icon rail, tooltips,
widths), how the vendor portal's shell and chooser work, and what a vendor
admin with 0, 1 and several vendors sees; stop and report if anything
doesn't fit.

1. Collapsed vendor portal sidebar, matching the tenant side's icon rail:
   no section heading; each vendor a round avatar (its card image, else its
   first letter on the brand colour) with a tooltip of its name; the active
   vendor highlighted; the same widths, transitions and focus as the tenant
   rail. Expanded stays as now; phones use the drawer.
2. One vendor: no "Back to my vendors"; the chooser route goes straight to
   that vendor without rendering the card or its placeholders (decided
   before rendering). Several: the link and chooser stay.
3. No vendors: "You haven't been given a vendor to manage yet. Ask your
   account admin.", with no chooser and no back link. A vendor admin only
   ever sees the vendors assigned to them.
4. The vendor portal's header and labels checked against Round 7's wording
   ("Vendors", "Edit Vendor").

Rules: the tenant shell's own components; 44px tap targets, visible focus;
360, 390 and 1280px, collapsed and expanded, no sideways scrolling, no
console errors. Tests: revert-and-fail for each item; the full suite with 0
failures on mains power, kept awake; the build and spec typecheck clean.
Backend sync as usual. Report with before and after screenshots. Don't
commit.

**Additions** (Levy, 24 Dec, approving the above and every decision):

5. Edit Vendor for vendor admins: a portal edit route
   (`/vendor-portal/:id/edit`) on the existing vendor form, guarded so a
   vendor admin opens it only for vendors assigned to them (the portal's
   own check). Edit Vendor in the portal goes there; tenant admins keep
   their edit page. Saving returns to the portal's vendor page. If the
   backend refuses any field for a vendor admin, its message shown as
   sent, and the fields reported. The leave-without-saving check as on the
   tenant form.
6. The role "Event Vendor" renamed "Vendor Admin" in the super admin
   console wherever readers see it (not the role's code name).

Then commit and merge both repos.

## Audit summary

Nothing that didn't fit, so the build went ahead. One thing found beside
the brief (see Open items).

**The vendor portal is the tenant shell.** `/vendor-portal` lives inside
`TenantShell`; for a vendor admin the shell builds its menu from
`buildVendorNavItems(assignedSpaces)` (one standalone entry per vendor,
icon `spaces`) and `TenantSidebar` renders it, with a "My Vendors" heading
above when `isEventVendor`. The same `TenantSidebar` serves the desktop
rail (252px, collapsing to 76px with a 0.18s width transition, the choice
remembered per browser by `AppSidebarService`) and the phone drawer (always
expanded, 44px rows below 1024px). Collapsed, each entry is icon-only with
`aria-label` and a `data-tooltip` shown on hover and keyboard focus.

**Why it broke collapsed.** The heading had no collapsed rule, so in the
76px rail "MY VENDORS" wrapped letter by letter. A standalone entry draws
its icon from a switch that has no `spaces` case (only headings do), so
each vendor was an empty 19px box on an active background.

**The chooser** (`/vendor-portal`, `VendorChooser`) rendered its panel and
two skeleton rows, asked `GET /api/vendors/mine`, then with exactly one
vendor navigated to it (`replaceUrl`). So the card and placeholders always
flashed first. With none it said "No vendors assigned — ask your tenant
admin…" under the title "Choose a vendor".

**The vendor page** (`VendorSpaceDetail`, shared with the organisation's
Vendors) always showed "← Back to my vendors" to a vendor admin, pointing
at the chooser; with one vendor that bounced straight back. "Switch vendor
(n)" already showed only with several. The error state offered "Back to my
vendors" instead of Retry to every vendor admin.

**What each count saw on dev:** none: the chooser's empty state, a "My
Vendors" heading over an empty menu; one: the flash, the dead-end back
link, the broken rail; several: the chooser, back link and switcher
(working), the same broken rail.

**Only their own vendors.** `/mine` returns only the vendors the user is
linked to, in their own organisation, active only (backend
`findSpacesForUser`), each with `cardImageUrl`. The menu, chooser and
switcher all read it; nothing in the portal reads the organisation's list.

**Wording.** The top bar's role badge said "Event Vendor" where the Users
table (Round 9) and the vendor's members say "Vendor Admin"/"Vendor
admins"; the chooser's eyebrow and page title said "Vendor Portal" while
the menu says "My Vendors" (Round 7). "Vendor", "Edit Vendor", "Switch
vendor" and "Back to my vendors" already matched Round 7.

## Decisions

Taken here, within the brief; for Levy to confirm.

1. **The avatar is the collapsed rail's only.** Expanded stays exactly as
   before (the name, no picture), as the brief asks; phones keep the
   expanded drawer. On the rail each vendor is a 32px circle: its card
   image (`cardImageUrl`, else `imageUrl`), else its first letter or digit
   (accents kept, upper case; "?" if none) in white on the brand blue. A
   picture that fails to load falls back to the letter. The link keeps
   its `aria-label` and tooltip (the name); the avatar itself is hidden
   from screen readers.
2. **Active vendor:** the rail's own active background, plus a brand-blue
   ring round the avatar (white gap, 2px ring), so the picture reads as
   chosen even when it is dark.
3. **Rail sizes:** the entry stays 44px tall (32px avatar, 6px above and
   below) in the same 76px rail, with the same width transition, tooltip
   and focus ring as every other rail entry.
4. **The heading** shows only expanded and only over a list; a vendor admin
   with none sees no heading over an empty menu.
5. **Deciding before rendering:** a route resolver
   (`vendorChooserResolver`) on `/vendor-portal` reads `/mine` first. One
   vendor: a `RedirectCommand` straight to it with `replaceUrl`, so the
   chooser is never built and Back in the browser doesn't return to it.
   None or several: the chooser opens with the list in hand (no
   placeholders). A failure: the chooser opens with the message and Retry.
   The shell asks for the same list for the menu; a request already on its
   way is shared, so a first visit makes one call, not two.
6. **The back link** shows to a vendor admin only with several vendors,
   and only once the list is known, so it never flashes on and off with
   one vendor (with several it appears when `/mine` answers). The
   organisation's own pages keep "Back to Vendors". "Back to services"
   inside a service's products is unchanged.
7. **A vendor page that fails** offers Retry to a vendor admin with one or
   none (a way "back" would only reload it), and "Back to my vendors" with
   several, as before.
8. **Not found** (a vendor that isn't theirs, or gone): with several,
   "Back to my vendors"; with one, "Go to <their vendor>" straight to it;
   with none, "Go to My Vendors", the empty state.
9. **No vendors:** the chooser's panel titled "No vendors yet" (not
   "Choose a vendor"), with the brief's sentence and nothing else: no
   cards, no back link.
10. **Wording:** the role badge "Vendor Admin" (as Users); the chooser's
    eyebrow and the page title "My Vendors" (as the menu). Everything else
    already matched Round 7.

All ten confirmed by Levy on 24 Dec. For the additions:

11. **The portal edit page** is the organisation's form, not a copy, at
    `/vendor-portal/:id/edit` (title "Edit Vendor | e-velope"), guarded
    by `roleGuard` (vendor admins only) and `assignedVendorGuard`: the
    vendor must be in their own `/mine` list, as the portal's menu,
    chooser and switcher read it. Any other vendor, or the list failing,
    goes to that vendor's portal page (which says it can't be opened),
    never the form.
12. **In the portal** the form's back link reads "← Back to <the
    vendor's name>" and, with Cancel and saving, returns to
    `/vendor-portal/:id`. The organisation's own form is unchanged
    ("← Back to Vendors", saving to `/vendor-space/:id`). Leaving with
    changes asks "Discard your changes?" through the same
    `unsavedChangesGuard`.
13. **Fields the backend refuses for a vendor admin: none found.** On
    backend dev (477a7ab) `PUT /api/vendors/:id` lets a vendor admin
    through `requireVendorSpaceOwner` for a vendor they are linked to, and
    `updateSpace` treats every field the same for every role (name,
    description, email, phone, address and coordinates, area, website and
    the three "show" switches, the cover image); the image upload's
    signature allows a vendor admin for their own vendor
    (`vendor-images.service.ts`, only a NEW vendor's image is refused to
    them). Read from the code, not run against a live backend this time.
    Should the server refuse anything, the message without a code is shown
    exactly as sent (`vendorErrorMessage` → `backendErrorMessage`), and the
    page stays.
14. **The console's words:** `CONSOLE_ROLE_LABEL` says "Vendor Admin"
    (the Users list's rows and role filter), and an organisation's page
    (Tenants ▸ an organisation ▸ Users) shows each user's role in those
    words, where it showed the code name (`EVENT_VENDOR`, `TENANT_ADMIN`).
    The code name `EVENT_VENDOR` is unchanged everywhere. The public
    privacy policy and terms still say "Event Vendors": legal pages, left
    for Levy.

## Changes

### 1. The collapsed rail

- `tenant-nav.model.ts`: `TenantNavItem.avatar` (`TenantNavAvatar`:
  `imageUrl`, `initial`).
- `tenant-nav.config.ts`: `buildVendorNavItems` adds each vendor's avatar;
  `vendorInitial`.
- `tenant-sidebar.html` / `.ts` / `.css`: the heading only expanded and
  over a list; on the collapsed rail an avatar entry in place of the icon
  (picture or letter, `failedAvatars` fallback), its size, colour and
  active ring.

### 2. One vendor

- New `vendor-portal/vendor-portal.resolver.ts`: `vendorChooserResolver`.
- `vendor-portal.routes.ts`: the resolver on the chooser; title "My
  Vendors | e-velope".
- `vendor-chooser.ts`: starts from the resolved list (Retry still asks
  again, and with one vendor goes to it).
- `vendor.service.ts`: `assignedSpacesLoaded`; `loadAssignedSpaces` shares
  a request already on its way.
- `vendor-space-detail.ts` / `.html`: `showBackLink`, `notFoundLink`; the
  back link, the error state's button and the not-found way out by count.

### 3. No vendors

- `vendor-chooser.ts`: `NO_VENDORS_MESSAGE`, the title "No vendors yet".
- The sidebar heading hidden over an empty menu (above).

### 4. Wording

- `tenant-shell.ts`: the role badge "Vendor Admin". The chooser's eyebrow
  and title "My Vendors" (above).

### 5. The portal edit page

- New `vendor-portal/assigned-vendor.guard.ts`: `assignedVendorGuard`.
- `vendor-portal.routes.ts`: `:id/edit` on `VendorSpaceForm` with
  `roleGuard`, `assignedVendorGuard` and `unsavedChangesGuard`, data
  `{ mode: 'edit', portal: true }`.
- `vendor-space-form.ts` / `.html`: `inPortal`, `loadedName`, `backLink`,
  `backLabel`; saving and Cancel by them.
- `vendor-space-detail.ts`: Edit Vendor goes to the portal page for a
  vendor admin.

### 6. "Vendor Admin" in the super admin console

- `admin-console.model.ts`: `CONSOLE_ROLE_LABEL.EVENT_VENDOR` "Vendor
  Admin".
- `tenant-detail.ts` / `.html`: `roleLabel`; each user's badge in words.

## Tests

- **New spec** `vendor-portal/vendor-portal.round-10.spec.ts` (25 tests):
  the avatars in the menu items and the first letter; the sidebar
  collapsed (no heading, a picture or letter per vendor, the tooltip and
  label, the active one, a broken picture falling back) and expanded
  (unchanged); no heading over an empty menu; the rail's CSS (32px circle
  on the brand colour, the active ring, 44px entries); the chooser address
  through the real routes with one vendor (straight to it, the chooser
  never built, the address replaced), several (cards at once, no
  placeholders), none (the empty state) and a failure (Retry); the title;
  the vendor page's back link with one, several and not yet known, the
  error state's Retry, the not-found way out with one and none, the
  organisation's "Back to Vendors"; the role badge; one shared request
  for the list.
- **Existing specs** of the touched areas (tenant shell, sidebar, vendor
  pages, auth, services): 69 files, 782 tests, all pass.
- **Revert-and-fail:** 30 mutations, each undoing one piece (the heading,
  the avatar, picture and letter, the fallback, the card image, the
  initial's rules, the circle, the colour, the ring, the 44px entry,
  aria-hidden; the resolver, its one-vendor redirect and `replaceUrl`, the
  placeholders, the back link by count and before the list is known, the
  error state, the not-found way out, the shared request, the loaded flag;
  the empty-state wording and title; the role badge and page title): all
  30 caught, the sources checked identical afterwards. Run on mains power
  with the PC and screen kept awake.
- **Build:** `ng build` (production) clean, no warnings. **Spec
  typecheck:** `tsc -p tsconfig.spec.json --noEmit` clean.
- **Full suite** (mains power, kept awake), before the additions: 361
  files, 3703 tests, 0 failures. After them: 362 files, 3719 tests, 0 failures.
- **Additions:** new spec `vendor-portal/vendor-portal-edit.round-10.spec.ts`
  (15 tests: the route and its guards; through the real routes, the form
  opens for an assigned vendor and not for another or when the list
  fails; in the portal the back link by name, saving and Cancel to the
  portal page, a 403 shown as sent with the page kept, "Discard your
  changes?" on leaving; the organisation's form unchanged; Edit Vendor's
  target for each role; the console's words and an organisation's role
  badges), and one test in `console.spec.ts` (a vendor admin's row and
  the role filter read "Vendor Admin"). Related specs (vendor pages,
  admin, tenant shell, core): 140 files, 1461 tests, all pass.
  Revert-and-fail: 16 more mutations (the assigned-vendor guard, its
  failure path, the leave check, the role on the route, the portal flag,
  Edit Vendor's target both ways, saving, Cancel, the back link and its
  name, the refusal's words, the console's label in both specs, the
  organisation's badge): all 16 caught, the sources checked afterwards.
  The build and spec typecheck clean again.
- **Browser, the portal edit page** (mocked, one vendor) at 360, 390 and
  1280px, expanded and collapsed: Edit Vendor on the vendor page opens
  `/vendor-portal/v1/edit` ("Edit Vendor", "← Back to Blooms & Petals
  Floral Design" to `/vendor-portal/v1`); a changed name then Cancel asks
  "Discard your changes?" (Keep editing, Discard); Save returns to
  `/vendor-portal/v1`; `/vendor-portal/v2/edit` (not theirs) lands on
  `/vendor-portal/v2` without the form. No sideways scrolling, nothing
  past the edge, no target under 44px, no console errors.
- **Browser** (mocked responses, headless Chrome, `/mine` answering after
  600ms so a flash would be seen), before (dev) and after, 22 screens each:
  at 360, 390 and 1280px, collapsed and expanded, with none, one and three
  vendors. After: no sideways scrolling, nothing past the edge, no console
  errors; collapsed rail 76px, each vendor 32×32 round on rgb(52, 82, 225)
  (or its picture) in a 44px entry; keyboard focus on an avatar shows the
  2px ring and the name's tooltip; no heading collapsed; with one vendor
  the chooser's panel, its placeholders and "Back to my vendors" never
  appeared at any moment (a page observer watched for them); several keep
  the back link and switcher; none shows the empty state. Before, the same
  run saw the letter-by-letter heading, the empty boxes, and the chooser
  and placeholders flash for one vendor.

## Before and after

In `eventgenie-front/tmp/r10-screenshots/` (not in the repo), `before/`
(dev) and `after/` with the same names, each with `report.json`:

- **1280px:** `portal-expanded-1280` and `portal-collapsed-1280` (three
  vendors), `portal-collapsed-tooltip-1280` (keyboard focus on the first
  avatar, its tooltip), `one-expanded-1280`, `one-collapsed-1280` and
  `one-collapsed-tooltip-1280` (one vendor), `chooser-several-1280`,
  `chooser-one-1280` (lands on the vendor), `chooser-none-1280` and
  `chooser-none-collapsed-1280`.
- **390px:** `one-expanded-390` (one vendor, no back link),
  `one-drawer-390` and `several-drawer-390` (the drawer),
  `several-page-390` (back link kept), `chooser-one-390`,
  `chooser-several-390`, `chooser-none-390`.
- **360px:** `one-expanded-360`, `one-drawer-360`, `several-drawer-360`,
  `chooser-several-360`, `chooser-none-360`.
- **The portal edit page** (`after/` only; on dev Edit Vendor led away):
  `portal-edit-390`, `portal-edit-top-390` and `portal-edit-leave-390`
  ("Discard your changes?"), `portal-edit-1280`, `portal-edit-top-1280`,
  `portal-edit-1280-collapsed`, `portal-edit-top-1280-collapsed`, and the
  same at 360; `report-edit.json`.

## Open items / next

- On a laptop the expanded rail's rows stay 39px tall, as the
  organisation's (the 44px rows are the drawer's and the collapsed
  rail's); unchanged here.
- The public privacy policy and terms of service still say "Event
  Vendors" (legal wording, not changed here).
- Fields a vendor admin may not change: none on the backend today
  (decision 13), read from the code; a live run would confirm it.
