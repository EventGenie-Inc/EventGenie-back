# Vendor admins: invite, assign and remove (frontend)

## Ticket and round

Vendor admins, the frontend half of `2026-12-14-2204-vendor-admins.md`
(backend `feat/vendor-admins`, merged into dev at 2acf4ed). Its "Frontend"
section is the brief.

## Branch

`feat/vendor-admins-frontend` (evelope-front), from `origin/dev` at af68743,
worked in the worktree `eventgenie-front/tmp/va`. Nothing committed.

## Status

Done, not committed. Every brief item built; 37 revert-and-fail mutations
all caught; full suite 3,126 passed, 0 failed; checked at 360px, 390px and
1280px. One question for Levy (a Website field, see Decisions).

## Brief

As given (2026-12-14), in short. Work only in `evelope-front` (apart from
the backend docs sync).

0. Copy STEERING.md and docs/changelog/ from the backend's dev (cmp and
   SHA-256); read the backend changelog; its frontend items are the brief.
1. Team ▸ Users, invite form: a "Vendor admin" role with a required picker
   of the organisation's active vendor spaces; the role left out while
   vendors are off or the plan has no marketplace. Invitation rows show
   their vendor spaces.
2. Role changes: "Vendor admin" left out of the role picker without the
   marketplace; a refused role change (403 `VENDOR_MARKETPLACE_UNAVAILABLE`
   or `SEAT_LIMIT_REACHED`) shown inline beside that member's role control,
   as for seats.
3. Vendor space page, a members section (replaces the removed Members
   tab): the space's vendor admins and open invitations naming it; "Invite
   vendor admin" (space preselected); "Assign an existing vendor admin";
   "Remove from this space", saying their account and seat stay. A
   duplicate assign (409) is a plain message.
4. Vendor space form: an "Area" field (filled from the address; clearing it
   refills it) and three "Public listing" switches (show email, phone,
   website; off by default), with a line on what the public sees.
5. Search and discovery results: the area instead of the address; the
   distance in whole kilometres, "under 1 km" for 0; contact details only
   when present; services with their products. Any map shows an area
   marker, not a pin for directions.
6. A vendor admin's own vendor list shows only their spaces (the backend
   does this).
7. Refusal codes in plain words: `SEAT_LIMIT_REACHED` (server's message),
   `TEAM_INVITE_VENDOR_SPACES_REQUIRED`, `VENDOR_ROLE_UNAVAILABLE`,
   `VENDOR_MARKETPLACE_UNAVAILABLE`, 404 vendor space not found, 409
   duplicate assign. Upgrade prompts follow the shared see-plans rule.
8. Plain words; 360px, 390px and laptop width; nothing else changes.
9. Specs (revert-and-fail on the key ones), then the full suite (0
   failures expected).
10. Sync this changelog to the backend per the STEERING rule; don't commit.

## Audit summary

- **Team ▸ Users** (`features/team/team-page`) offered two roles
  (`TEAM_ROLES`: tenant admin, event admin) on the invite form and the role
  change; `EVENT_VENDOR` was labelled "Event Vendor". There is no "add a
  user directly" form on this page (invitations only), so the backend's
  direct-create item has no screen here.
- **Vendor space page** (`vendor-space-detail`): no members screen since the
  fix round. `VendorsService` still had `addSpaceMember`/`removeSpaceMember`
  (`POST`/`DELETE /api/vendors/:id/users`), and two dead methods pointing at
  the removed `/assign-user` routes (left as they were).
- **Vendor space form**: no area, no switches, and no website field (the
  backend accepts `website`, the form never sent it).
- **Discovery** (`vendor-discovery`: browse, nearby, the public profile)
  showed `address`, `email` and `phoneNumber` from search, and distances as
  "540m" / "4.0km". **No map exists anywhere in the app**, so the map rule
  (area marker, not a pin) has nothing to change today.
- **Vendor admins' own lists**: the vendor portal reads `/api/vendors/mine`;
  `GET /api/vendors` was documented as "the whole tenant for a vendor".
  Nothing in a vendor admin's screens relied on that.
- The public profile's direct-link fetch calls `GET /api/vendors/discover/:id`,
  which the backend doesn't have (pre-existing; arriving from a result
  works, it carries the listing in router state). Not changed.

## Decisions

- 2026-12-14 (Claude): "Vendor Admin" is offered when the `vendors` flag is
  on **and** `planGate(planSettings, 'vendorMarketplace') === 'on'` (so
  unknown, locked or hidden all leave it out: fails closed). The label is
  "Vendor Admin", in the page's existing title case ("Tenant Admin", "Event
  Admin"); other screens' "Event Vendor" labels are left as they are.
- 2026-12-14 (Claude): `VENDOR_MARKETPLACE_UNAVAILABLE` shows the server's
  own message (its plan, free-trial or custom-tier wording, which the
  browser can't rebuild; the launch-contact rule "where the server has
  refused, show its message"), with the shared SeePlans under it
  (`feature=Vendor marketplace`), exactly as `SEAT_LIMIT_REACHED` does. A
  plain-words fallback is used only if the server sends no message.
- 2026-12-14 (Claude): the other codes in our own words:
  `TEAM_INVITE_VENDOR_SPACES_REQUIRED` "Choose at least one vendor space for
  them to look after." (beside the space picker); `VENDOR_ROLE_UNAVAILABLE`
  "Vendor admins aren't available right now. Choose a different role."
  (beside the role); 404 with no code "One of the vendor spaces you chose
  isn't available any more. Choose again from the list." (beside the picker,
  which is emptied and fetched again); 409 with no code on assign "They
  already look after this vendor space." (in the assign dialog). One helper,
  `features/team/vendor-admin-refusals.ts`, for both pages.
- 2026-12-14 (Claude): the members section is a component of its own
  (`vendor-space-members`), shown to tenant admins only (the three routes
  are tenant-admin only), under Services, not on a service's products view.
  On an archived space it lists people but offers no invite or assign (the
  backend refuses an archived space).
- 2026-12-14 (Claude): "Invite vendor admin" opens its own invite dialog on
  the vendor space page (email and spaces, this space chosen, others
  addable), sending the same team invitation; resend and revoke stay on
  Team ▸ Users, which the section links to.
- 2026-12-14 (Claude): "Assign an existing vendor admin" offers the
  organisation's **active** vendor admins (Team ▸ Users list) not already on
  the space.
- 2026-12-14 (Claude): the area refills from the address when the field is
  left empty (on blur), not on every keystroke, so it can be retyped; a
  blank area is also sent as `null`, which the server fills the same way. A
  new address refills the area unless the area was typed. The rule is the
  backend's `deriveVendorArea`, mirrored in `vendor-space/vendor-area.ts`.
- 2026-12-14 (Claude): no website field was added ("nothing else changes");
  the "Show website" switch says "This space has no website saved, so none
  will show." when it is on and the space has none. For Levy: add a Website
  field to the form?
- 2026-12-14 (Claude): a result's services show as "Service: product,
  product", the first three, then "+ N more"; contact details as text, not
  links (a website is shown, not linked).

## Changes

All paths under `eventgenie-front/src/app/`.

### Models and service

- `core/models/user.model.ts`: `TeamInvite.vendorSpaces` (`{ vendorSpaceId,
  name | null }[]`), `CreateTeamInviteDto.vendorSpaceIds`.
- `core/models/vendor.model.ts`: `VendorSpace` gains `area`, `website`,
  `showEmail`, `showPhone`, `showWebsite`; the create/update body gains
  `area` and the three switches. `VendorPublicProfile` (search results)
  loses `address` and gains `area` and `website` (category nullable: search
  doesn't send it); products gain `isAvailable`. New `VendorSpaceAdmin` and
  `VendorSpaceAdmins` (`GET /api/vendors/:id/users`).
- `core/services/vendor.service.ts`: search normalised to the public
  listing (area, contact only when sent, `distanceKm` rounded);
  `getSpaceAdmins(spaceId)`; comments on `GET /api/vendors` for vendor
  admins corrected.

### 1, 2, 7. Team ▸ Users

- `features/team/team-page/team-page.ts|html`: `roles()` is
  `TEAM_ROLES_WITH_VENDORS` (adds "Vendor Admin") only while
  `vendors` is on and the plan's `vendorMarketplace` is on, for the invite
  form and the role change alike. Choosing the role shows a required
  "Vendor spaces" picker (the shared assignment picker) of the
  organisation's active spaces (`GET /api/vendors`, loaded when first
  needed), sent as `vendorSpaceIds`; no event picker for it. Invitation
  rows read "Vendor Admin · Space A, Space B" ("A vendor space no longer
  available" for a null name). A role change to vendor admin has a hint
  ("They'll see only the vendor spaces they're linked to …").
- Refusals: `seatRefused` became `plansRefused` (`'Team seats' |
  'Vendor marketplace'`), so SeePlans opens Subscription with the right
  feature. Invite: spaces-required and 404 beside the picker (404 also
  empties and re-fetches it), role-unavailable beside the role, seats and
  marketplace at the top with SeePlans. Role change: seats and marketplace
  beside the role select, which goes back to their role, with SeePlans;
  role-unavailable beside it in plain words. Resend: seats and marketplace
  with SeePlans, role-unavailable in plain words. "Event Vendor" is "Vendor
  Admin" on this page.
- `features/team/vendor-admin-refusals.ts` (new): the codes, the plain
  words and `vendorAdminRefusal(err)`.

### 3. Vendor space page, members section

- `features/vendor-space/vendor-space-members/` (new component, html,
  css): "Vendor admins" under Services, tenant admins only. Members (name,
  email, Suspended badge, "Remove from this space"); invitations naming the
  space (Pending or Expired, South African dates) with a link to Team ▸
  Users for resend and revoke; "Invite vendor admin" (email and spaces, this
  space chosen; says a vendor admin is one seat however many spaces);
  "Assign an existing vendor admin" (the organisation's active vendor
  admins not on the space; "doesn't use another seat"; 409 "They already
  look after this vendor space."); remove asks first: "They won't be able
  to manage <space> any more. Their account and seat stay: to free the
  seat, suspend them on Team ▸ Users." A 404 on the list: "This vendor
  space isn't available any more." with Retry. No invite or assign on an
  archived space.
- `vendor-space-detail.ts|html`: shows the section for tenant admins.

### 4. Vendor space form

- `vendor-space-form.ts|html|css`: "Area" under the address's location
  notice (at most 120; filled from the address; a typed area kept when the
  address changes; left empty, filled again; blank sent as `null`). A
  "Public listing" section: what organisers see, "Your street address and
  exact location are never shown.", and the shared toggle for "Show email",
  "Show phone", "Show website" (off by default, loaded from the space,
  sent on save).
- `features/vendor-space/vendor-area.ts` (new): `deriveVendorArea` (the
  backend's rule), `vendorDistanceLabel`, `serviceWithProducts`,
  `hasListingContact`.

### 5. Search and discovery

- `vendor-discovery/nearby` and `browse` (ts, html, css): the area under
  the name, never an address; distance "4 km" / "under 1 km" (kept on one
  line); email, phone and website only when present, the block left out
  otherwise; each service as "Service: product, product" (first three, "+ N
  more", "No services listed yet").
- `vendor-discovery/public-profile/public-profile.html`: the area in place
  of the address; the Contact section only when a detail is present, with
  the website; an unavailable product says "Not available at the moment".
- Map: none exists in the app, so nothing to change.

### 6. A vendor admin's own list

Nothing to change in the screens (the vendor portal reads `/mine`); the
service comments now say `GET /api/vendors` is their linked spaces only.

## Tests

New specs (54 tests, plus 1 in the detail spec):

- `team/team-page/team-page.vendor-admins.spec.ts` (18): the role offered
  only with vendors on and the marketplace (off, hidden, vendors off, plan
  not loaded: left out), in the role change too; the space picker (active
  spaces only, required, nothing sent without one, `vendorSpaceIds` sent,
  none for another role); invitation rows naming spaces; each invite
  refusal in its place; a role change refused for the marketplace, seats or
  the vendors flag.
- `team/vendor-admin-refusals.spec.ts` (7): each code's words.
- `vendor-space/vendor-space-members/vendor-space-members.spec.ts` (16):
  list, empty, archived; invite (preselected, sent as a vendor admin,
  required picker, seats, marketplace, spaces, role, 404); assign (offers,
  links, 409 in plain words, nobody to assign); remove (asks, says account
  and seat stay, unlinks; "Keep them" sends nothing); the space gone.
- `vendor-space/vendor-space-form/vendor-space-form.listing.spec.ts` (8):
  area filled, refilled, typed area kept; switches off by default and the
  line on what the public sees; sent on create; loaded and sent on edit,
  blank area as `null`; the area and distance helpers.
- `vendor-discovery/vendor-discovery.listing.spec.ts` (5): nearby area and
  no street, "under 1 km" and "4 km", contact only when present, services
  with products; browse the same.
- Changed: `vendor-space-detail.spec.ts` answers the members request in
  `afterEach`, and a new test: the section for a tenant admin, not for a
  vendor admin.

### Revert and fail

Each mutation applied to one file (exactly one match), its spec run, the
file put back byte for byte (SHA-256 checked). Runner and list in the
session scratchpad, outside the repo. **37 of 37 caught.** M16 first
failed to compile (`if (false)` narrowed the type) and was rerun as M16b;
M19 and M24 first matched nothing (CRLF files) and were rerun.

| # | Mutation | Failed |
|---|---|---|
| M1 | Vendor Admin offered without the marketplace | 5 |
| M2 | the vendors flag ignored | 1 |
| M3 | the plan setting ignored | 3 |
| M4 | space picker not required (Users page) | 1 |
| M5 | `vendorSpaceIds` not sent | 1 |
| M6 | archived spaces offered | 1 |
| M7 | role change: marketplace refusal not beside the role | 1 |
| M8 | invitation rows don't name their spaces | 1 |
| M9 | spaces-required refusal not beside the picker | 1 |
| M10 | a gone space doesn't refresh the list | 1 |
| M11 | members: this space not preselected | 7 |
| M12 | members: invite not as a vendor admin | 1 |
| M13 | members: picker not required | 1 |
| M14 | assign links someone else | 1 |
| M15 | assign offers people already on the space | 2 |
| M16b | assign: 409 shown as the server's text | 1 |
| M17 | remove doesn't say the account and seat stay | 1 |
| M18 | remove unlinks the wrong person | 1 |
| M19 | members section shown to vendor admins | 1 |
| M20 | area not filled from the address | 2 |
| M21 | a typed area overwritten by a new address | 1 |
| M22 | clearing the area doesn't refill it | 1 |
| M23 | a switch not sent as set | 1 |
| M24 | a switch on by default | 2 |
| M25 | saved switches not loaded | 1 |
| M26 | search shows the address as the area | 1 |
| M27 | 0 km shown as "0 km" | 1 |
| M28 | distance not in whole km | 1 |
| M29 | contact block shown empty | 1 |
| M30 | website dropped | 1 |
| M31 | services without their products | 2 |
| M32 | `VENDOR_ROLE_UNAVAILABLE` not in plain words | 1 |
| M33 | `TEAM_INVITE_VENDOR_SPACES_REQUIRED` not in plain words | 1 |
| M34 | marketplace loses the server's plan wording | 1 |
| M35 | seat limit not the server's message | 1 |
| M36 | 404 not in plain words | 1 |
| M37 | 409 not in plain words | 1 |

### Layout

A temporary harness (the real shell and pages, mocked responses, headless
Chrome over CDP; removed afterwards, `angular.json` restored) at 360px,
390px and 1280px: Users (list, invite with the vendor role, a space picked,
role change), the vendor space page with members (and the invite, assign
and remove dialogs), the form (new, edit), browse and nearby. No sideways
scroll anywhere. Fixed from the screenshots: "under 1 km" wrapped beside a
long name; the Area field sat between the address and its location
notice; the "Team ▸ Users" link was 35px tall. The toggles measure 40×22
but carry the shared component's invisible 44×44 tap area. Other small
targets flagged (nearby's filters and back link, the image Replace/Remove)
are existing and unchanged.

### Full suite

`ng test --watch=false`, 15 Dec, 00:28:55 to 00:30:00 SAST: **301 files,
3,126 tests passed, 0 failed.** `ng build --configuration development`
clean, no warnings. After the run only a comment in `vendor.service.ts`
changed (`tsc` clean).

## Open items / next

- For Levy: add a "Website" field to the vendor space form? The backend
  accepts `website` and the "Show website" switch shows it, but no screen
  sets one.
- Pre-existing, not changed: the public profile's direct link calls
  `GET /api/vendors/discover/:id`, which the backend doesn't have.
- For a vendor admin, discovery leaves out only their own linked spaces
  (`GET /api/vendors` is now theirs only), so other spaces of their
  organisation can show in their marketplace search.
- Team ▸ Users shows "—" for a vendor admin's events (as before); their
  spaces are on each vendor space's page.
