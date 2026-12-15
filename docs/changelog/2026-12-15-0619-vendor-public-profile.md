# Vendor public profile (backend)

## Ticket and round

Vendor follow-up: a public profile for one vendor space, opened by direct
link from the frontend; and the vendor space's website field.

## Branch

`fix/vendor-public-profile`, from `dev` at b1e18c1 (`origin/dev` the same).
Nothing committed.

## Status

Done; not committed. Levy confirmed both Decisions (15 Dec). Round 2 (the
public listing's website filter) done: vendor suites and db:check-drift
pass, and the full suite ran green after it (apart from the 2 known
db-guard failures).

## Brief

As given (2026-12-15). Work only in `EventGenie-back`.

1. The frontend opens a vendor profile by direct link through
   `GET /api/vendors/discover/:id`, which doesn't exist. Add it (or confirm
   the right existing path and report it): one active, listed vendor space
   with exactly the same public-safe fields as search (area, rounded
   coordinates, opt-in email, phone and website, services with their
   products, images). No street address, exact coordinates, user records or
   internal fields. Archived, inactive or unlisted spaces 404; the same rule
   as search for who may call it.
2. Confirm the vendor space update endpoint accepts and validates a website
   (URL format, length) and that it is returned on the space's own reads.
3. Tests (revert-and-fail): only public-safe fields; contact fields only
   when switched on; archived or unlisted spaces 404; the website is
   validated. Then the full suite on mains power and `npm run db:check-drift`.
4. Report changes, tests and frontend items. Changelog as we go; no commit.

## Audit summary

- No `/discover` route existed anywhere in `src/`. `GET /api/vendors/:id`
  is the management read (tenant-scoped, the vendor admin rule for
  `EVENT_VENDOR`), so it 404s for another organisation's space: it is not
  the profile route. The marketplace surfaces are `/nearby`, `/browse` and
  the event-scoped `/nearby?eventId=`, all built on the repository's
  `publicListingSelect` and `toPublicListing`.
- "Listed" has no column of its own: search lists a space when
  `isArchived = false` and `isActive = true`. So "unlisted" here is
  inactive; the profile uses exactly search's condition.
- Who may search: authenticated, the `vendors` feature on (router-wide),
  `requireEventAdminOrVendor` (super admin, tenant admin, event admin,
  vendor admin), and `assertVendorMarketplaceAccessible` on the caller's
  organisation's plan (a super admin always passes).
- Website: `VendorSpace.website` (nullable text) is accepted on create and
  update and returned on the space's own reads (`GET /api/vendors/:id`,
  `GET /api/vendors`, `/mine`, the update's response), but was **not
  validated at all**: any type, any length, any scheme (a `javascript:`
  link would have reached the public listing as a link once `showWebsite`
  was on).

## Decisions

- 2026-12-15 (Claude, for Levy to confirm): the profile is
  `GET /api/vendors/discover/:id`, the path the frontend already calls,
  registered before `/:id`.
- 2026-12-15 (Claude, for Levy to confirm): a space's website is blank or
  null (cleared), or an `http://` or `https://` address with a host
  containing a dot, no user name or password and no spaces, at most 2,000
  characters (the online event day link's limit). A bare domain
  (`www.example.co.za`) is accepted and stored with `https://` in front, as
  vendors type it that way. Any other scheme (`javascript:`, `mailto:`,
  `ftp:`) or a non-string is a 422. Existing stored values are not
  rewritten; the rule applies when a website is sent.
- 2026-12-15 (Levy): the path `GET /api/vendors/discover/:id` confirmed
  (the first decision above).
- 2026-12-15 (Levy): the website rule confirmed: http and https, a bare
  domain gets `https://` (the second decision above).
- 2026-12-15 (Levy): on this branch, search and the public profile send a
  saved website only when it passes `parseVendorWebsite`, so older bad
  values never reach the public listing. Built as: a failing value is left
  out exactly like an empty one (no key); a passing one is sent as the rule
  would save it (a bare domain saved earlier goes out with `https://`); the
  space's own reads still show the saved value, so its organisation and
  vendor admins can see and fix it. (Claude, the details within Levy's
  decision.)

## Changes

- `GET /api/vendors/discover/:id` (`vendor.router.ts`, registered before
  `/:id`): one vendor's public profile. `vendorService.getPublicVendor`
  checks the caller's plan first (`assertVendorMarketplaceAccessible`, the
  same 403 and wording as search, so an unknown id is also a 403 on a plan
  without the marketplace), then `vendorRepository.findPublicSpaceById`
  reads with search's own `publicListingSelect` and `toPublicListing`
  under search's condition (`isArchived: false, isActive: true`). Archived,
  inactive or unknown: 404 "Vendor space not found", for every role, the
  space's own organisation included (it has `GET /api/vendors/:id`).
  Response: `{ status: 'ok', data }` with exactly browse's item: `id, name,
  description, area, latitude, longitude` (2 places), `isVerified,
  imageUrls, isPriority, vendorServices` (active services, their active
  products), and `email`, `phoneNumber`, `website` each only when switched
  on and present. No `distanceKm` (no search point).
- Website (`vendor-area.util.ts` `parseVendorWebsite`,
  `VENDOR_WEBSITE_MAX_LENGTH = 2000`): checked on create and update through
  the service's `listingFields`, with the rule in Decisions; 422 "The
  website must be a web address, like https://example.co.za." or "The
  website can be at most 2000 characters." Nothing is written on a refusal.
  `website` in the DTOs is now `string | null`. Already returned on the
  space's own reads; no change there.
- No schema change, no migration.
- Round 2 (Levy, 15 Dec): `publicVendorWebsite` (`vendor-area.util.ts`)
  returns the saved website as `parseVendorWebsite` would save it, or null
  when it fails the rule. `toPublicListing` (`vendor.repository.ts`), which
  builds every search result (`/browse`, `/nearby`, the event-scoped
  search) and the profile, sends `website` only when `showWebsite` is on
  and that is non-null.

## Tests

`tests/vendor/vendor-public-profile.test.ts`, 7 tests, all pass:

- the profile is exactly browse's item for the same space, with exactly
  the listing's keys; no street address, postcode, exact coordinates,
  contact details, public ids, organisation or user ids, emails, Firebase
  uids, switches, status fields, archived products or archived services;
- each contact field only when its switch is on, and no key when the
  switch is on with nothing stored;
- inactive, archived and unknown: 404 for the searching event admin, the
  owning tenant admin, its vendor admin and a super admin;
- the plan gate: 403 with browse's own message, before the lookup; every
  platform role may call it; 401 without sign-in;
- website on update: `javascript:`, `mailto:`, `ftp:`, user and password,
  spaces, no dot, `localhost`, a number, a boolean, a list and 2,001+
  characters all 422 with nothing written; bare domain prefixed; http
  kept; exactly 2,000 accepted; blank and null clear; not sent unchanged;
- website on create (refused writes nothing; bare domain prefixed), and on
  the space's own reads (`/:id` and the list for the tenant admin and the
  vendor admin, `/mine`);
- the rule on its own.

Revert-and-fail, 16 mutations, all caught (each file restored after):
M1 route gone (4 failed), M2 raw row instead of the listing (2), M3
archived listed (1), M4 inactive listed (1), M5 no plan gate (1), M6
lookup before the gate (1), M7 website without its switch (2), M8 email
without its switch (2), M9 exact coordinates (1), M10 website not
validated (2), M11 any scheme (1), M12 no length limit (1), M13 user and
password allowed (2), M14 bare domain not prefixed (3), M15 non-string
accepted (1), M16 blank not cleared (2).

Related: `tests/vendor` and `tests/tenant-scope/vendor-viewer-membership.test.ts`,
6 files, 74 passed. `npm run db:check-drift`: no drift (exit 0).

Full suite (on mains power, kept awake, no standby events 506/507/42 in
the window, 06:25 to 06:37 SAST): 205 files, 202 passed, 1 failed, 2
skipped; 2,065 tests, 2,053 passed, 2 failed, 10 skipped. The 2 failures
are the known 	ests/auth/db-guard.test.ts ones (DATABASE_URL unset in
the local .env), unrelated to this change.

The full suite run above was before round 2.

Round 2 (15 Dec): a new test (8 in the file, all pass): saved websites
that fail the rule (`javascript:`, `mailto:`, user and password, not a
website, no dot, 2,001 characters), written straight to the table, are
absent from `/browse`, `/nearby` and the profile while the owner's own read
still shows them; passing ones go out as the rule saves them (http kept, a
bare domain with `https://`); switched off, none. The rule-on-its-own test
covers `publicVendorWebsite` too.

Revert-and-fail, round 2: all 16 earlier mutations again (M7 rewritten for
the new code: the switch ignored) and 4 new, 20 of 20 caught: N1 saved
website sent unchecked (1 failed), N2 a failing value passed through (2),
N3 sent as saved, not as the rule saves it (1), N4 only `javascript:`
filtered (2); M7 (3), the others as before. Vendor suites (`tests/vendor`,
`vendor-viewer-membership`): 6 files, 75 passed. `db:check-drift`: no
drift (exit 0).

Full suite after round 2 (on mains power, kept awake, no standby events
506/507/42 in the window, 07:00 to 07:11 SAST): 205 files, 202 passed, 1
failed, 2 skipped; 2,066 tests, 2,054 passed, 2 failed, 10 skipped. The 2
failures are the known `tests/auth/db-guard.test.ts` ones; one test more
than the first run, the new one.

## Open items / next

- ~~Levy: confirm the two Decisions~~ confirmed 15 Dec.
- ~~Websites already stored are not rechecked~~: the public listing now
  sends only websites that pass the rule (round 2). Stored values
  themselves are left as they are; the space's own reads show them, and
  saving the space with them unchanged doesn't recheck them (only a sent
  `website` is checked).
- ~~The full suite was last run before round 2~~: rerun after it, green
  apart from the 2 known db-guard failures.

### Frontend items

- The profile path the frontend already calls is right:
  `GET /api/vendors/discover/:id`, `data` shaped like a `/browse` item, no
  `distanceKm`. 404 "Vendor space not found" for archived, inactive or
  unknown (one "this vendor isn't available" state); 403 with the server's
  marketplace wording, as search shows it.
- The Website field the frontend changelog left for Levy can be added: the
  update and create accept `website` (blank or null clears it), and the
  422 messages above are fit to show beside the field. A bare domain comes
  back with `https://` in front, so show the saved value from the response.
- Search and the profile now send `website` only when it is a valid
  `http`/`https` address (round 2), so the listing can link it as it is.
  A space's own form can still show an older invalid value saved before
  the rule; saving the form with it sent back is a 422, so the form should
  show that message beside the field.
