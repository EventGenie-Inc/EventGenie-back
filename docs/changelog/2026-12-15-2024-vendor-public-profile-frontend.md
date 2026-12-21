# Vendor public profile (frontend)

## Ticket and round

Vendor follow-up, the frontend half of `2026-12-15-0619-vendor-public-profile.md`
(backend `fix/vendor-public-profile`, merged into dev at 4071d66). Its
"Frontend items" are the background to the brief.

## Branch

`fix/vendor-public-profile-frontend` (evelope-front), from `origin/dev` at
2c33f0c, worked in the worktree `eventgenie-front/tmp/vpp`. Nothing
committed.

## Status

Done, not committed. Round 2 (Levy, 15 Dec) is done: the browser check at
360px, 390px and 1280px with three fixes, Back on a direct link, and the
profile's plan guard. Round 1 had 28 revert-and-fail mutations and round 2
had 11, all caught. Full suite after round 2: 3,156 passed, 0 failed. Build
and spec typecheck clean.

## Brief

As given (2026-12-15). Work only in `evelope-front` (apart from the backend
docs sync).

0. Copy STEERING.md and docs/changelog/ from the backend's dev (cmp and
   SHA-256); read the vendor public profile changelog; start this file and
   its index line.
1. Vendor space form: a Website field (validated as a web address, saved
   with the space), next to the "Show website" switch. Remove the note that
   no website is saved once one exists.
2. Opening a vendor profile by direct link uses the backend's public
   profile endpoint; an archived or unlisted space shows a plain "This
   vendor isn't available" page.
3. Specs (revert-and-fail): the website field saves and validates; the
   profile page loads by direct link and shows contact only when present;
   the unavailable page. Then the full suite (0 failures expected).
4. Show the website as saved by the backend (a bare domain comes back with
   `https://` added), show the 422 messages beside the field as they are,
   and only turn `http://` or `https://` values into links.
5. Sync to the backend per the STEERING rule, on a new backend branch
   `docs/vendor-public-profile-frontend` from dev. Don't commit in either
   repo.

### Round 2 (Levy, 15 Dec)

Before commit, on the same branch:

1. Check the profile page, the unavailable page and the vendor form at
   360px, 390px and laptop width; fix what's off.
2. "← Back" on a profile opened by direct link: if there's no earlier page
   in the app, go to Browse vendors.
3. Give the profile route the same plan guard as browse, so a plan without
   the marketplace sees the usual upgrade prompt.
4. Specs with revert-and-fail for 2 and 3, the full suite, then re-sync the
   changelog to the backend docs branch. Don't commit.

## Audit summary

- **The profile already used the right endpoint.** `VendorsService.getPublicProfile`
  calls `GET /api/vendors/discover/:id`, and `normalizePublicProfile` already
  reads `vendorServices`. A profile opened from search uses the router state
  that search passes and makes no request. A direct link (refresh, bookmark,
  shared link) has no state, so it fetches.
- **A 404 looked like a fault.** The profile showed "Couldn't load this
  vendor" with the server's "Vendor space not found". Nothing told an
  archived, inactive or unknown space apart from a real failure.
- **The form had no website.** The vendor space form never sent `website`.
  It kept the saved value in a read-only signal only to show "This space
  has no website saved, so none will show." while "Show website" was on.
- **The website was plain text everywhere it appeared**: the profile, the
  browse cards and the nearby cards. Each search card is a whole `<button>`
  (it opens the profile), so a link can't go inside it.
- Mismatch with the brief's wording: the backend has no "unlisted" flag. A
  space is listed when it is active and not archived, so "unlisted" means
  inactive. Both come back as the same 404.

## Decisions

- 2026-12-15 (Claude, for Levy to confirm): the frontend's website rule is
  the backend's `parseVendorWebsite` copied as it is, with the server's own
  two messages (`vendor-area.ts`: `parseVendorWebsite`, `vendorWebsiteError`).
  The length counts the `https://` the server adds to a bare domain.
- 2026-12-15 (Claude, for Levy to confirm): the field is a text input with
  `inputmode="url"`, not `type="url"`. The browser would refuse
  `www.example.co.za` before Save, and the server accepts it.
- 2026-12-15 (Claude, for Levy to confirm): the website is sent as typed
  (trimmed; blank sends null, which clears it). The field then takes the
  value from the server's response. A save goes on to the space's page,
  which doesn't show the website, so when the saved value differs from what
  was typed the toast says so: `"Blooms" updated. Website saved as
  https://www.blooms.co.za`.
- 2026-12-15 (Claude, for Levy to confirm): the backend sends no code with
  a website refusal. A 422 whose message starts with "The website" goes
  beside the field exactly as written, with no toast, and stays until the
  field is edited. Any other 422 still goes to the toast.
- 2026-12-15 (Claude): a saved website that fails the rule (saved before the
  backend checked) is flagged beside the field as soon as the edit form
  opens. Save stays disabled until it is fixed or cleared, because the
  server would refuse it anyway.
- 2026-12-15 (Claude): the "no website" note now follows the field, not the
  saved value: it shows only while "Show website" is on and the field is
  blank. It reads "No website entered, so none will show."
- 2026-12-15 (Claude, for Levy to confirm): the unavailable page is a
  heading, "This vendor isn't available", and a "Browse Vendors" button,
  with no reason given. It covers archived, inactive and unknown spaces
  alike, as the server does. A 403 (the plan) still shows the server's
  words under "Couldn't load this vendor".
- 2026-12-15 (Claude): only the profile links the website, and only an
  `http://` or `https://` value (`vendorWebsiteHref`). The link opens in a
  new tab with `rel="noopener noreferrer"`. Anything else is shown as plain
  text. The search cards keep plain text because each card is a button.

- 2026-12-15 (Levy): the plain text input confirmed (the second decision
  above).
- 2026-12-15 (Levy): the website 422 detected by its message for now (the
  fourth decision above). Backlog: a backend error code for it.
- 2026-12-15 (Levy): the minimal unavailable page confirmed (the seventh
  decision above).
- 2026-12-15 (Levy): a profile opened from search keeps showing search's
  data without a refetch (the stale profile flagged in Open items is
  accepted).
- 2026-12-15 (Levy), round 2: the profile route gets browse's plan guard.
  Asked about the conflict this raised (below), Levy chose to let
  event-scoped Nearby's clicks through. Event-scoped Nearby sits behind
  `eventTierGuard`, which an Event Pass on the event unlocks even when the
  organisation's plan has no marketplace. Its results open this same
  profile, and browse's guard alone would have sent those organisers to
  the dashboard with the upgrade prompt. So the profile guard is browse's
  `tierGuard`, except for a navigation from Nearby that carries the vendor
  being opened. Router state can't come from a URL, so a direct link always
  meets the guard. This replaces the September route spec's "the public
  vendor profile route is deliberately left open".
- 2026-12-15 (Claude), round 2: "Back" goes to Browse vendors when the
  profile is the app's first page, that is when the router's last
  successful navigation has no previous one. That covers a direct link, a
  bookmark and a refresh. Otherwise it is the browser's back, as before.

## Changes

- `features/vendor-space/vendor-area.ts`: `VENDOR_WEBSITE_MAX_LENGTH`
  (2000), the server's two messages, `parseVendorWebsite`,
  `vendorWebsiteError` and `vendorWebsiteHref`.
- `features/vendor-space/vendor-space-form/` (`.ts`, `.html`, `.css`): a
  Website field (`#vendorWebsite`) right under the "Show website" switch in
  "Public listing", checked through `contactForm`
  (`check('vendorWebsite', …, [rules.custom(vendorWebsiteError)])`) and
  part of `isValid`. It is loaded from the space, sent as `website`, and set
  from the save's response. Also: the website 422 beside the field
  (`failField`), the note above, and `aria-describedby` pointing at the
  note while it shows. The read-only `website` signal is gone.
- `core/models/vendor.model.ts`: `website` on `CreateVendorSpaceDto` (and
  so on the update DTO).
- `features/vendor-discovery/public-profile/` (`.ts`, `.html`, `.css`): a
  404 sets `unavailable` and shows the plain page. The website is a link
  only when `vendorWebsiteHref` allows it, and long values wrap
  (`overflow-wrap: anywhere`).
- No route, service URL or backend contract changed.

Round 2:

- `features/vendor-discovery/vendor-profile.guard.ts` (new):
  `vendorProfileGuard`. It returns true for a navigation whose state has
  `fromEventNearby` and a `vendor.id` equal to the route's `:id`. Anything
  else goes to `tierGuard`.
- `vendor-discovery.routes.ts`: the `:id` route has `canActivate:
  [vendorProfileGuard]` and browse's data (`planSetting: 'vendorMarketplace'`,
  `featureLabel: 'Vendor Discovery'`), so the prompt names Vendor Discovery.
- `nearby/nearby.ts`: `openProfile` passes `{ vendor, fromEventNearby:
  eventId }`.
- `public-profile.ts`: `goBack()` reads
  `router.lastSuccessfulNavigation()?.previousNavigation`. With no earlier
  navigation it goes to Browse vendors; otherwise `history.back()`.
- Fixes from the browser check (`public-profile.css`, `.html`):
  - "← Back" was bare text 17px high. It is now a 44px bordered button,
    shaped like the form's "Back to vendors". Its border is
    `--eg-line-strong`, because a new boundary may not use `--eg-border`.
  - The email, phone and website links were 17px to 37px high and looked
    like plain text. They now have the accent colour, an underline and a
    44px row.
  - The unavailable page had no `h1`, and its heading was in the grey state
    colour. The heading is now the page's `h1`, in the title font and ink
    colour.
- `tenant-shell.routes.spec.ts`: the "left open" test now checks the guard
  and its data.

## Tests

New: `vendor-space-form.website.spec.ts` (16 tests) and
`public-profile.spec.ts` (6 tests). They cover the following.

- The field sits right after "Show website".
- Create sends the website trimmed and as typed, shows the saved
  `https://` value, and the toast names it. An address saved unchanged gets
  the plain toast.
- Edit loads the saved website and sends a change. Blank sends null.
- An invalid website shows the server's message beside the field once the
  field is left (not while typing), sets `aria-invalid`, and nothing is
  sent. Too long a value says so.
- The server's 422 about the website goes beside the field word for word,
  with no toast, and clears once the field is edited. Another 422 stays in
  the toast.
- An old invalid saved website is flagged when the form opens.
- The note shows only while "Show website" is on with the field blank.
- The rule on its own: http, https, a bare domain, a host and port, blank,
  other schemes, no dot, user and password, spaces, and the 2,000 limit
  with the added `https://`. Also links: http and https only.
- The profile by direct link: the request goes to
  `/api/vendors/discover/:id` and the listing renders. No contact section
  when the vendor shows none. Each detail appears only when present, and
  the website is a link with `noopener noreferrer`. A `javascript:` value
  is plain text. A 404 shows the unavailable page without the server's
  text. A 403 shows the server's words and not the unavailable page.

Revert-and-fail, 28 mutations, all caught. A script applied one edit, ran
that spec, and put the file back byte for byte (SHA-256 checked).
- The form's website not sent (2 failed); sent untrimmed (2).
- An invalid website doesn't block the save (2).
- No rule on the field (3).
- The field not set to the saved value (1).
- The toast never names the saved website (1); names it even when
  unchanged (1).
- A website 422 not put beside the field (1); any 422 put beside it (1);
  the 422 reworded (1).
- The note shows with a website (2).
- The saved website not loaded (3).
- An old invalid value not flagged on open (1).
- The field moved away from the switch (1).
- The rule: no `https://` for a bare domain (6); any scheme (1); no length
  limit (2); length counted before `https://` (1); user and password
  allowed (1); no dot needed (1).
- Links for any value (1).
- The profile website always a link (1); never a link (1).
- Contact always shown (1).
- A 404 shown as an error (1); every refusal shown as unavailable (1); the
  unavailable page left out (1).
- The management read `/api/vendors/:id` instead of `/discover/:id` (6).

The focused run before the mutations (`vendor-space-form` and
`vendor-discovery`, 5 files): 38 passed.

`npx tsc -p tsconfig.spec.json --noEmit`: clean (exit 0).
`ng build eventgenie-front`: exit 0, no errors or warnings.

Full suite (`ng test eventgenie-front --watch=false`, 2026-12-15 about
20:45 SAST): 303 files passed (303), 3,148 tests passed (3,148), 0 failed,
in 54.6 s.

Round 2:

- New: `vendor-profile.guard.spec.ts`, 6 tests. They use a real router.
  - A plan with the marketplace opens the profile.
  - Without the marketplace, a direct link goes to `/dashboard` with the
    prompt `{ featureLabel: 'Vendor Discovery' }`. So does Browse's click
    (the vendor in state, not from Nearby).
  - Nearby's click opens the profile with no prompt, but only for the
    vendor it carries.
  - Clicking a Nearby card passes the vendor and `fromEventNearby: 'e1'`.
- `public-profile.spec.ts` has 2 more tests, with a real router and
  `RouterTestingHarness`. When the profile is the first page, Back goes to
  `/vendor-discovery` and never calls `history.back`. After another page,
  Back calls `history.back` once. The unavailable test now finds the `h1`.
- `tenant-shell.routes.spec.ts`: the profile route has exactly
  `[vendorProfileGuard]`, on `vendorMarketplace`, labelled Vendor Discovery.

Revert-and-fail, round 2: 11 mutations, all caught.
- B1, Back always `history.back` (1 failed). B2, Back always Browse (1).
  B3, the profile's own navigation counted as an earlier page (1).
- G1, the route left unguarded (1). G2, plain `tierGuard`, which loses the
  Nearby exception (1). G3, the label dropped (1).
- G4, any vendor in state passes, Browse's click included (2). G5, the
  Nearby exception ignores the vendor id (1). G6, no Nearby exception (1).
  G7, no plan check (3). G8, Nearby leaves `fromEventNearby` out (1).

Focused run (vendor discovery, tenant shell, core auth): 29 files, 420
passed.

Browser check: a temporary harness with mocked responses, in a scratch
worktree that is now removed. Headless Chrome at 360px, 390px and 1280px
covered the following pages.
- The profile, with all contact details and a long website.
- The profile with no contact.
- The unavailable page.
- The form: new; editing with a long website; with "Show website" on and
  no website (the note); with an old `javascript:` website (flagged on
  open, Save disabled); and with an `ftp:` website typed (error beside the
  field).

Nothing scrolls sideways at any width, and there were no console errors.
The three profile issues above are fixed and checked again: after the fix
the only small target on those pages is the shell's own "Skip to content"
(41px high). Things the checker also lists, left as they are:
- The form's switches measure 40×22 (the shared toggle's switch).
- The cover image's Replace and Remove measure about 78×31 (the shared
  upload component).
- The script flags every page's `h1` because of the app-wide
  `overflow-wrap: anywhere` on headings, not because of a broken heading.

Spec typecheck clean; `ng build eventgenie-front` exit 0.

Full suite after round 2 (2026-12-15, about 21:18 SAST): 304 files passed
(304), 3,156 tests passed (3,156), 0 failed, in 53.2 s.

## Open items / next

- ~~Levy: confirm the Decisions~~: the field type, the message check and
  the unavailable page were confirmed 15 Dec.
- ~~Not checked in a browser~~: checked in round 2.
- ~~"← Back" can leave the app~~: fixed in round 2.
- ~~The profile route has no `tierGuard`~~: guarded in round 2.
- Accepted by Levy (15 Dec): a profile opened from search shows search's
  data and doesn't refetch.
- Backlog (backend): an error code for the website 422, so the frontend
  can stop matching the message.
- Flagged, not fixed: the shared toggle's switch (40×22) and the upload
  component's Replace and Remove (about 31px high) are under 44px.
- Flagged, not fixed: the vendor form's "Back to vendors" border is
  `--eg-border` (1.2:1). STEERING asks for 3:1 on a boundary people must
  see.
