# Ticket 19, public website v1: Round 4a (backend), feature pages in the sitemap and sized guide posters

## Ticket and round

Ticket 19: the first public version of e-velope's website. Round 4a, backend:
the sitemap gets the eleven feature pages, and the Get Started Guide's
posters come at the size they are shown.

## Branch

`feat/ticket-19-sitemap-posters`, from `dev` (5f03b19, Round 3's docs
merged), in its own worktree.

## Status

Done (merged into `dev`).

## Brief

As given (2026-12-27), in short.

1. `website-pages.ts`: the eleven feature pages at `/features/<slug>`,
   exactly matching the frontend's `core/seo/feature-pages.ts` (including the
   reminders page's current slug and title), and a test that fails if the two
   lists drift, against a copy kept in the test that says where the frontend's
   list lives.
2. `GET /public/v1/guide`: `posterUrl` at about 640px wide plus
   `posterSrcSet` (for example 320w, 640w, 960w), by Cloudinary
   transformations (`f_auto`, `q_auto`, `c_limit`), for landscape and upright
   videos. Existing fields stay as they are.
3. `docs/public-api.md` updated.

**Tests** (revert-and-fail), the full suite (only the 2 known db-guard
failures) and `npm run db:check-drift`. No migration.

## Audit summary

- The frontend's list has eleven pages on its `dev` (23f7bd2); the reminders
  page is `reminders`, "SMS and email reminders for guests | e-velope".
- A guide video's versions must be made when it is uploaded, because
  Cloudinary refuses to make them later for a large original (Round 1). The
  new poster sizes are therefore made at upload too.
- `f_auto` reuses a stored version only if it matches exactly. Cloudinary's
  documentation doesn't cover video stills, so this was measured on its public
  demo account (one still per case, comparing creation times): `f_auto` on a
  `.jpg` still answers AVIF, WebP or JPG by the browser; it reuses
  `f_avif,fl_aavif` and `f_webp`, but not plain `f_avif`, `f_webp,fl_awebp`,
  `f_jpg` or no format. Its JPG is made by `f_auto` itself.

## Decisions

- 2026-12-27 · Levy · The brief's decisions above.
- 2026-12-27 · Claude (for Levy to confirm):
  - **Three widths (320, 640, 960) in three formats** are made at each
    upload: nine small pictures more per video, which count towards the
    Cloudinary account's transformations.
  - **`posterSrcSet` gives real widths.** `c_limit` never enlarges, so a 720px
    wide video's largest poster is listed as `720w`, and a size that would
    repeat one is left out. With no known width, the three asked-for widths.
  - **The super admin's `posterUrl` is unchanged** (the JPG of at most
    1280px). Only the public route's is sized.
  - **`FEATURE_PAGES` keeps each page's title** beside its slug, for matching
    the frontend's list. The sitemap itself has no titles.

## Changes

- `src/modules/public-website/website-pages.ts`: `FEATURE_PAGES`, listed in
  `WEBSITE_PAGES` whatever features are off.
- `src/shared/cloudinary/guide-video-delivery.util.ts`: `guidePosterUrls`, and
  the sized posters in `GUIDE_VIDEO_EAGER` (13 versions, 4 before).
- `src/modules/guide/guide.service.ts`, `guide.types.ts`: the public guide's
  sized `posterUrl` and new `posterSrcSet`.
- `docs/public-api.md`: both fields, and the feature pages in the sitemap.
- `STEERING.md`: this index line.

## Tests

- New: the feature pages against the test's copy, in the sitemap with the
  website's features on and off; posters for landscape, upright, narrow and
  unknown widths; every poster address made at upload in each format.
- Updated: the guide's exact shape, the count of versions made at upload, and
  the sitemap's switches test (its exact list; and its events check matched
  "/upcoming-events" anywhere, so `/features/upcoming-events-listing` tripped
  it: it now matches the address's start).
- **Revert-and-fail:** 11 mutations (7 posters, 4 feature pages), all caught.
- **Full suite:** 249 files, 2,746 tests passed, 10 skipped, 2 failed: the
  known db-guard failures. Four shards side by side on fresh scratch
  databases, the API key load test on its own after; mains power, kept awake,
  no sleep events; a test `.env` with no real keys (2026-12-27, 20:32 to 20:40).
- **`npm run db:check-drift`:** no drift. Both typechecks clean.

## Open items / next

- **Guide videos uploaded before this round** have no sized posters stored.
  Cloudinary makes them on the first request, but may refuse for a large
  original (about 40 MB on the Free plan, by its support forum), and the
  poster would then be missing on the website. Upload such a video again.
- One real upload on dev: check that the sized posters open. The tests use a
  fake Cloudinary; only the address format was tried on the real one.
- Frontend (next round): use `posterSrcSet` with `sizes` on the guide's cards.
  The player's own poster now gets the 640px picture too.
- The frontend's copy of `STEERING.md` needs this round's index line.
