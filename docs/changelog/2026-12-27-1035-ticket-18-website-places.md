# Ticket 18, upcoming events and vendors on the public website: Round 4c (frontend), place search, Discover vendors, events first

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 4c, frontend: visitors search from any place in South Africa, "Find
vendors" becomes "Discover vendors", and Upcoming events comes first. On the
backend's Round 4b (`2026-12-27-0840-ticket-18-public-places.md`, merged
into backend `dev` as 48bbd77).

## Branch

`feat/ticket-18-website-places`, from `dev` (ccc4987, Round 6 merged, up to
date with `origin/dev`), in the worktree `eventgenie-front/tmp/places`.

## Status

Done. Committed and merged into `dev`, as the brief asks. The decisions
marked "Claude" are for Levy to confirm.

## Brief

As given (2026-12-27), in short.

**Decided by Levy:** the fixed city list isn't good enough: visitors must
be able to search any place, as the app does with HERE. "Find vendors" is
renamed "Discover vendors", the app's name for the feature. Upcoming events
comes before Discover vendors everywhere on the public website.

**Build:** (1) on `/vendors` and `/upcoming-events` a place search box
using `GET /public/v1/places/suggest` replaces the city list: suggestions
as you type from 2 characters, debounced about 300 ms, an accessible
combobox (Up, Down, Enter, Esc), reusing the app's address autocomplete if
it fits. (2) Picking a place searches by distance from it, with the same
rings and labels as "Use my location" ("Within 30 km of Midrand"); the
place shows as a removable chip, and clearing it goes back to no location.
(3) "Use my location" and a picked place replace each other, kept in
memory for the visit only, never stored, never in the address. (4) A
suggestions failure (503 or 429) says "Place search isn't available just
now. Try again shortly." and name search still works; under 2 characters
nothing is sent. (5) The home sections that use the area box behave the
same. (6) "Discover vendors" everywhere on the public website (title,
heading, header, footer, home section, See all buttons, meta title and
description); the path stays `/vendors`. (7) Upcoming events first in the
header, the footer and the home sections, both sections with equal weight
(the same card count and button style). (8) Round 6's beacons unchanged;
place suggestions aren't counted.

**Rules:** the site's look in both themes; 44px tap targets, visible focus,
full keyboard use; 360, 390 and 1280px with no sideways scrolling and no
console errors; home-page API calls only in the browser, never during the
prerender build.

## Audit summary

- **The backend fits the brief.** `/places/suggest` gives `{ id, label,
  lat, lng }`, at most 8, `[]` for nothing; 400 under 2 characters; 503
  `PLACES_UNAVAILABLE`; 429 `API_KEY_RATE_LIMITED` at 30 a minute per
  visitor, apart from the 60 reads. `/events` and `/vendors` take
  `latitude` and `longitude` (not `lat`/`lng`) and already return
  `distanceKm` and `ringKm`.
- **The app's address field (`shared/components/address-search`) doesn't
  fit:** it calls the signed-in `/api/geocoding` routes (never allowed on
  the website, by the backend's new project rule), needs 3 characters, has
  no arrow keys or `aria-activedescendant`, and its words are about an
  address to pin. A website combobox in the same style was written instead;
  the app's field is unchanged.
- **The "area box"** was a text field with a `<datalist>` of 14 cities,
  sent as `region`, shown only without a location. It is gone; nothing on
  the website sends `region` any more (the service still can).
- **No home section had an area box.** Both read the visit's place from
  `VisitorPlace`; a place picked on either page now reaches them the same
  way the location did, so they search from it too.
- **"Find vendors" on the public website:** the page's eyebrow, its
  controls' label, the route and meta titles, the meta description, the
  header, the footer, the home section and its button, and the vendor
  profile's back link (from `WEBSITE_VENDORS_LABEL`). Left alone, as they
  aren't the website's name for the page: the signed-in app's Nearby
  subtitle ("Find vendors close to your event location"), Manage event's
  "Find Vendors Near You", and the sentence "Find vendors near your venue
  and see what they offer." on `/features`.
- Beacons go out only from the event page, `/v/`, the website profile and
  the vendor choice; nothing in the place search touches them.

## Decisions

- 2026-12-27 · Levy · The brief's decisions above.
- 2026-12-27 · Claude (for Levy to confirm):
  - **A new combobox, not the app's address field** (see the audit).
  - **Rings from a place** say "Within 10 km of Midrand", using the place's
    first part (its label up to the first comma); "Further away" and
    "Online and other events" stay as they are. From "Use my location" the
    rings stay "Within 10 km". The vendor rings note and "so far" line name
    the place too ("Nearest to Midrand first: …").
  - **The chip shows the label without ", South Africa"** (ellipsis on a
    narrow screen, the whole label as its tooltip); its clear button says
    "Remove Midrand and stop searching from it".
  - **Keyboard:** Enter with no place chosen picks the first; Enter in the
    place box never submits the name search. Esc closes the list, then
    clears the text. After a pick, focus moves to the chip's clear; after a
    clear, back to the box.
  - **The place box stays while "Use my location" is on**, so a visitor
    can switch; the button stays while a place is picked, for the same
    reason. A location refused while a place is picked keeps the place
    (with the usual note). A place picked while the browser is still
    asking wins; the late location is dropped.
  - **The location notes** now say "… Search for a place or by name
    instead." (they said "Choose an area").
  - **Nothing found:** "No places match “…”. Try another spelling." under
    the box. A failure note stays until the next answer; typing the same
    words again asks again.
  - **Home sections:** 4 cards each, both "See all" buttons solid; headings
    "Upcoming events near you" and "Discover vendors near you"; buttons
    "See all upcoming events" and "Discover all vendors". Event cards there
    now show their distance, as vendor cards did, and the vendor section
    gained an empty line like the events one.
  - **Kept:** the component and file names (`FindVendorsPage`,
    `find-vendors/`); only words and order change.

## Changes

In `eventgenie-front/src/app/`:

- **New** `features/public/website/website-place-search.ts`:
  `WebsitePlaceSearch` (`app-website-place-search`), the combobox and chip;
  `PLACE_DEBOUNCE_MS`, `PLACES_UNAVAILABLE_NOTE`, `placeLabelShown`.
- `features/public/website/visitor-place.service.ts`: the visit's place is
  the device location (`device`: idle, asking, located, declined,
  unavailable) or a picked place (`picked`), replacing each other;
  `source`, `location` (a place's `lat` as `latitude`, `lng` as
  `longitude`), `located`, `placeName`, `pickPlace`, `clearPlace`,
  `placeShortName`. `WEBSITE_AREAS`, `region` and `offerArea` are gone.
- `features/public/website/website-place.ts`: reads `source` and `device`;
  the new note words.
- `core/services/public-website.service.ts`: `places(q)` (no request under
  2 characters; at most 8; a place without a name or coordinates dropped)
  and `normalizePlace`; `core/models/public-website.model.ts`:
  `PublicPlace`, `PLACE_QUERY_MIN`, `PLACE_SUGGESTIONS_MAX`.
- `features/public/website/website-labels.ts`: `ringLabel` (with a place
  name), `eventRingLabel` takes one; `WEBSITE_VENDORS_LABEL` and the title
  "Discover vendors", the new meta description.
- `upcoming-events/` and `find-vendors/`: the place search in place of the
  area box; rings, note and "so far" with the place's name; no `region`.
  The vendors page's eyebrow and controls label.
- `home-sections/`: events first, `HOME_CARD_COUNT` 4 for both, the same
  solid button, the new names; searches from a picked place.
- `shared/components/site-header/` and `site-footer/`: Upcoming events
  first, "Discover vendors".
- `app.routes.ts`: the `/vendors` title. Comments in `public-pages.ts`,
  `website-flags.ts`, `landing-page.html`.
- `website.css`: the combobox list, its options (44px, the chosen one
  outlined), the note, the chip and its 44px clear; `.eg-whome--first`.

Specs: new `website-place-search.spec.ts` (27); the service spec's places
block (6); the events, vendors, profile and wiring specs updated for the
box, the names and the order.

## Tests

- **Revert-and-fail**, 58 mutations, each alone against the website specs
  and the service spec, files restored afterwards (checked byte for byte):
  all caught. Place search: the 300 ms pause, 2 characters, Down, Up
  wrapping, Esc closing and clearing, Enter not submitting and picking the
  first, `aria-activedescendant`, `aria-selected`, the combobox role, focus
  kept on a pointer press, blur closing, a late answer dropped (first
  survived: no spec answered after the text changed; one added), the list
  closing under 2 characters, the nothing-found line, the announcement, at
  most 8, dropping places without coordinates, the route's `q`, the area box
  gone. From a place: `lat`/`lng` not swapped, ring names on both pages, the
  rings note, "so far", the short name, clearing, emitting on pick and
  clear, focus to the chip and back. Replacing each other: the location
  dropping the place, a late location dropped, a refusal keeping the place,
  the location status, nothing stored. Failures: the note, its words,
  asking again. Home: searching from a place. Rename: label, title,
  description, route title, eyebrow, controls label, header, footer, home
  heading, See all. Order: header, footer, home, card count, button style.
  Analytics: a beacon on pick.
- **Full suite** (27 Dec, 10:32 to 10:34, mains power, kept awake, lid
  open, no standby during it): 416 files, 4,315 tests, 0 failures.
- **Build** (production) clean, no warnings, 7 routes prerendered;
  `tsc -p tsconfig.app.json` and `tsc -p tsconfig.spec.json` clean.
- **Real run** against a local backend on dev's code (48bbd77, a scratch
  database, a test `.env` with no real keys, HERE mocked inside the backend
  at `fetch` with a switch for failing and hanging, a local publishable key
  for `http://localhost:4300` made through the admin API), the development
  build in Chrome:
  - typing "M" asked nothing; "Midr" asked once after the pause; picking
    Midrand asked `/events?latitude=-26&longitude=28.13`; the rings read
    "Within 10 km of Midrand", "Within 30 km of Midrand", "Further away";
    the chip showed "Midrand, Johannesburg, Gauteng"; the address stayed
    `/upcoming-events`, nothing in storage or cookies; clearing went back
    to soonest first with focus in the box. Discover vendors from Sandton:
    rings "Within 10/30/50 km of Sandton" and the note named it;
  - Pretoria, then "Use my location" (Cape Town): the chip went, rings
    without a place name; Midrand again: the location went. The place
    carried to Discover vendors through the header, and was gone after a
    reload;
  - keyboard only: Tab reached the box (2px focus outline), Down Down chose
    the second Claremont, Up the first, Esc closed and kept the text, Enter
    picked Claremont, Pretoria (looked up by the backend: no coordinates
    from autosuggest), focus went to the chip's clear, Enter on it cleared
    and returned focus, Esc twice cleared the text, Shift+Tab and Enter ran
    the name search;
  - HERE failing: a 503 and the note; the name search worked. HERE hanging
    5 seconds: a 503 after 3, the same note. HERE back: suggestions again,
    the note gone. 30 suggestions in a minute from the page, then the box
    got a 429 and the note; the name search still returned the Gala;
  - names and order in the header, the footer, the phone menu and the home
    page; the home page's two reads (4 each) from the browser with the key
    and no session headers; `/vendors`'s title, eyebrow and description;
  - beacons: "Visit their website", a profile view and an event page view,
    each 204, counted after the flush; place suggestions alone changed no
    count;
  - 360, 390 and 1280px, light and dark, on the home page and both pages
    with the list open and with a chip: no sideways scrolling, no console
    errors, every control 44px or more at 360 and 390. At 1280 only the
    header's desktop links are 33px tall: dev's existing header design
    (unchanged here; pointer only at that width).

## Open items / next

- Check the box once against the real HERE on dev after deploying.
- The header's desktop links (33px at 1280) are below 44px; a separate
  change if Levy wants them taller.
