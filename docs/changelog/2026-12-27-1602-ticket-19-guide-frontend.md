# Ticket 19, public website v1: Round 2 (frontend), the Get Started Guide, event pages and MashWare

## Ticket and round

Ticket 19: e-velope's public website, v1. Round 2, frontend: the super
admin's Get Started Guide manager, the public `/get-started-guide` page and
its player, a page of its own for every event on the website, and the Built
by MashWare page without its logo. On the backend's Round 1
(`2026-12-27-1122-ticket-19-guide-sitemap.md`, merged into backend `dev`).

## Branch

`feat/ticket-19-guide-frontend`, from `dev` (152b906, ticket 18 Round 4c
merged, up to date with `origin/dev`), in the worktree `eventgenie-front/tmp/t19b`.

## Status

Done. Levy approved the round and confirmed the decisions marked "Claude"
(2026-12-27); committed and merged into `dev`.

## Brief

As given (2026-12-27), in short.

**Decided by Levy:** the Get Started Guide is a new public page of
functionality videos in folders, uploaded by the super admin to Cloudinary;
its player can be minimised to the bottom corner and maximised to full
screen. Each event on the website gets its own indexable page at
`/upcoming-events/<name-slug>-<short id>`, with a Register or Get tickets
button that opens the existing `/register` page (which stays noindex). The
Built by MashWare page loses its logo and the logo section.

**Build:** (1) the super admin's guide manager: folders created, renamed,
described, reordered (drag, and keyboard up/down), published, unpublished,
deleted (empty ones only, a refusal said plainly); videos uploaded with a
progress bar and the size limit stated, titled, described, moved between
folders, reordered, published, unpublished and removed (asking first); the
preview says "Preparing video…" until it can play. (2) Public
`/get-started-guide`: folders as sections in order, videos as cards
(poster, title, duration), in the header and footer whether or not
`publicWebsite` is on, its own title and description, a friendly empty
state. (3) The player: large on a click; Minimise docks it bottom right
(along the bottom on phones), still playing, across the website's pages;
Full screen uses the browser's; Close stops it; Space or K plays and
pauses, Esc leaves full screen, Tab reaches every control; a captions slot;
`playbackUrl` then `fallbackUrl`; upright videos; one video at a time.
(4) `/upcoming-events/:ref`: cover, name, dates and times (SAST), venue and
map link, description, organiser, Register/Get tickets (`url`); follows
`redirectTo` with replace; a 404 shows the not-found page, noindex;
schema.org `Event` data; its own title, description, canonical and Open
Graph; Round 6's EVENT_PAGE view and click beacons; the `/upcoming-events`
cards and the home section open it instead of `/register`. (5) MashWare:
the logo and the logo section go, the rest stays. (6) Only static pages are
prerendered; the guide and event pages load their data in the browser.

**Rules:** the site's look in both themes; 44px tap targets, visible focus,
full keyboard use, alt text, no autoplay with sound; 360, 390 and 1280px
with no sideways scrolling and no console errors.

## Audit summary

- **The backend fits the brief.** `GET /public/v1/guide` gives the published
  folders in order with their published, ready videos (`playbackUrl`,
  `fallbackUrl`, `posterUrl`, `durationSeconds`, `width`, `height`), and is
  answered while `publicWebsite` is off. `GET /public/v1/events/:ref` answers
  `{ event }`, `{ redirectTo }` or 404 `PUBLIC_EVENT_NOT_FOUND`; listed events
  carry `websitePath`. The admin routes (`/api/admin/guide`) give a signed
  upload (folder, public id, eager versions, the byte limit), then the save;
  the backend reads size, length and shape from Cloudinary.
- **No captions field yet** on the backend. The player reads `captionsUrl`
  when one comes (https only) and adds a `<track>`; nothing else needed.
- **The app's uploader** (`shared/components/file-upload`) takes its
  signature from `UploadsService` by purpose; a guide video's comes from
  `/api/admin/guide`, and its title, description and folder are saved with
  it in one step. So a small dialog (`guide-video-upload`) was written that
  reuses the same pieces: `cloudinaryUploadForm` (through
  `GuideAdminService.sendFile`, with progress), `signedPublicId`, and
  `StorageService.release` for an upload abandoned before it is saved.
- **Super admin areas** use `admin.routes.ts` with the role check on the
  parent route and `admin-nav.config.ts`; the guide manager slots in as one
  more page there.
- **Public pages:** the header and footer are shared by every website page;
  `PUBLIC_PAGES` are prerendered and `DYNAMIC_PUBLIC_PATHS` lists the pages
  built from the API (prod noindex lists and the crawl spec follow them);
  `keepWebsitePageTags` re-applies a page's tags after `NavigationEnd`, which
  the event page needs too.
- **The `/upcoming-events` cards and the home section** linked to
  `/register?token=…`; they now link to `websitePath` (the card's own
  Register/Tickets label kept as its tag), and to the event's `url` only
  from an older backend without one.
- **Beacons** (`AnalyticsBeaconService`, `BeaconOnce`) already know
  `EVENT_PAGE`; the event page uses them as Round 6 describes.
- **The header** had room for six links; a seventh (Get Started Guide) made
  labels wrap at every desktop width up to 1440px, and scroll sideways at
  1024px (see Decisions).

## Decisions

- 2026-12-27 · Levy · The brief's decisions above.
- 2026-12-27 · Claude (confirmed by Levy, 2026-12-27):
  - **Where it lives:** the manager at `/admin/get-started-guide` ("Get
    Started Guide" in the admin menu); the public page in the header and
    footer before Features.
  - **Upload:** MP4, MOV or WebM, "up to 100 MB" (or the smaller limit the
    signature gives); a file over it is refused before anything is sent.
    Cancelling an upload in progress asks "Discard your changes?". The
    length the browser reads from the file is sent too, as a fallback for
    Cloudinary's.
  - **Reorder:** drag, or the up and down buttons; after a keyboard move the
    focus stays on the moved row's button and a live region says "On the day
    moved up, now 2 of 4.".
  - **A folder with videos** can't be deleted: "This folder still has 2
    videos. Move or remove them first." and no request is sent.
  - **Preview:** "Preparing video…" while Cloudinary makes the versions; it
    tries again on its own (the same `<video>` loaded afresh) and plays
    nothing by itself.
  - **Empty guide:** "The first videos are on their way." with a Contact us
    button; an empty folder says "Videos for this part are coming soon.".
  - **Player:** opens unmuted on the visitor's click (never on arrival);
    Esc in the large player docks it, and in full screen leaves full screen.
    The large player keeps the browser's own controls, so Space there is the
    browser's; on the docked player and the frame, Space and K are ours.
    It keeps playing across the website's own pages
    (`WEBSITE_PLAYER_SECTIONS`) and closes on any other (`/register`, `/v/`,
    the app). Upright videos keep their shape in a narrower frame.
  - **Event page:** times as entered (SAST), like the cards; the map link
    is a Google Maps search of the venue; without a cover, the page starts
    with its name (no placeholder picture). The JSON-LD uses `+02:00` dates, `offers` only for a ticketed
    event, and escapes `<`.
  - **Header:** the links' gap is 18px from 1200px (was 34px) and each label
    stays on one line; between 1024 and 1199px it is 14px and a label may
    wrap onto two lines, as three already did at 1024px on `dev`.

## Changes

New:

- `core/models/guide.model.ts`; `features/admin/services/guide-admin.service.ts`.
- `features/admin/guide/`: the manager page (`guide-admin-page`), the
  upload dialog (`guide-video-upload`), the preview (`guide-video-preview`),
  ordering helpers (`guide-order.ts`), shared dialog styles, test helpers
  and specs.
- `features/public/website/guide/`: `get-started-guide-page`, `guide-player`
  and `guide-player.service.ts` (one `<video>` at the app's root), spec.
- `features/public/website/event-page/`: `website-event-page`,
  `event-structured-data.ts`, spec.

Changed:

- `app.routes.ts` (`/get-started-guide`, `/upcoming-events/:ref`), `app.ts`
  (`<app-guide-player />`), `public-pages.ts` (`get-started-guide` in
  `DYNAMIC_PUBLIC_PATHS`), `feature-flags.service.ts` (the guide doesn't wait
  for the flags).
- `public-website.model.ts`, `public-website.service.ts` (guide, event by
  ref, `websitePath`); `website-labels.ts`, `website-page-tags.ts`.
- `site-header.html/.css`, `site-footer.html` (the link; the header's gap).
- `upcoming-events-page`, `home-website-sections` (cards open event pages).
- `mashware-page.html/.ts/.css` (no logo, no logo section).
- `admin.routes.ts`, `admin-nav.config.ts`; `src/styles.css` (player
  layers).
- Specs: `app.spec.ts`, `crawl-files.spec.ts`, `site-footer.spec.ts`,
  `marketing-pages.spec.ts`, `website-wiring.spec.ts`.

## Tests

- **Revert-and-fail:** 58 mutations over every item, all caught. The
  header's fit can't be measured in jsdom; its check is the real run's
  header phase, which failed on the old CSS and passes now.
- **Full suite:** 420 files, 4,385 tests, 0 failures, on mains power with
  the PC and screen kept awake (2026-12-27, 16:01 to 16:03).
- **Build and typechecks:** `tsc` app and spec clean; the production build
  clean, 7 static routes prerendered (the guide and event pages not among
  them).
- **Real run** on a local backend on `dev`'s code (test `.env`, no real keys;
  Cloudinary answered by a local stand-in; a local publishable key): folders
  and videos made, reordered (keyboard and drag), moved, renamed, published,
  removed, the 101 MB file refused, a non-empty folder refused, "Preparing
  video…" then the video; the guide page in order (unpublished hidden), the
  player large, docked across `/features` and `/upcoming-events`, maximised,
  full screen requested, closed, an upright video, keyboard only; the event
  page, its tags and data, Register to `/register` (noindex), an old name
  replaced, the 404; cards and the home section opening event pages; VIEW,
  CLICK_REGISTER and CLICK_TICKETS counted; MashWare; 360, 390 and 1280px in
  light and dark, and the header at 1024, 1280 and 1440px. Found and fixed
  on the way: focus lost after a keyboard reorder, Space toggling twice with
  the browser's controls, and a development warning from the preview.

## Open items

- Captions wait for the backend to give `captionsUrl`.
- Headless Chrome refuses full screen; the request is made from the click,
  to be tried once in a real browser on `dev`.
- In development builds Angular warns (NG0913) that posters are much larger
  than shown: poster sizes are Round 4.
- The header's crowding is redone in Round 3, with dropdown menus.
- One real video to be tried on `dev`, with Round 1's open item.
