# Ticket 19, public website v1: Round 1 (backend), the Get Started Guide and the sitemap

## Ticket and round

Ticket 19: the first public version of e-velope's website. Round 1, backend:
the Get Started Guide's folders and videos, a page address for every event on
the website, and a sitemap built from live data.

## Branch

`feat/ticket-19-guide-sitemap`, from `dev` (67caf93, up to date with
`origin/dev`), in its own worktree.

## Status

Done. Approved by Levy; committed and merged into `dev` from the worktree.

## Brief

As given (2026-12-27), in short.

1. A public "Get Started Guide" page of how-to videos (until now on TikTok),
   uploaded by the super admin to Cloudinary, in folders. Round 2 builds the
   page and the player.
2. A complete sitemap, with the live vendor pages and the events on the
   website. Round 4 wires robots.txt and Search Console.
3. Audit first (Cloudinary, the feature switches, where the sitemap can be
   served), and stop if anything doesn't fit. The guide must work while
   `publicWebsite` is off.
4. Folders (name, description, order, published) and videos (folder, title,
   description, order, published, public id, duration, poster, size);
   additive migration.
5. Super admin routes: folders created, renamed, reordered, removed only when
   empty; videos uploaded with a signature (video only, 100 MB by default, or
   the account's limit if lower), created, edited, moved, reordered,
   published, removed with their Cloudinary file. Everything audited.
6. `GET /public/v1/guide`: published only, in order.
7. The sitemap: the site's own pages from one list, live vendor pages
   (`livePageSlug`), website events, last changed where known; follows
   `publicWebsite`; cached about an hour; an index over 50,000 addresses.
8. `docs/public-api.md` updated.

Added by Levy after the audit: `GET /public/v1/events/:ref`, `websitePath` on
each event, and the sitemap listing events by it (see Decisions).

**Tests** (revert-and-fail), Cloudinary mocked. The full suite (only the 2
known db-guard failures) and `npm run db:check-drift`.

## Audit summary

- **Cloudinary.** The dev and staging account is on the Free plan: a video at
  most 100 MB (104,857,600 bytes), 25 credits a month (0.34 used).
  Production's account wasn't checked (Levy is checking its plan).
  Cloudinary refuses to convert a large video when it is first watched (about
  40 MB on Free, by its support forum), so the versions are made at upload.
- **Uploads** already have one pattern: a `StoredFile` row, a signed upload,
  the size from Cloudinary, deletion by the storage worker. The guide uses it.
- **The switch.** Every `/public/v1` route sat behind `publicWebsite`, so the
  guide's route has to come before that check.
- **The sitemap.** The website is static files on Firebase Hosting; its
  robots.txt names a static sitemap of 7 pages. The backend already answers on
  `go.e-velope.co.za`. A sitemap there may list `www` addresses once `www`'s
  own robots.txt names it (sitemaps.org).
- **What didn't fit, and stopped the round:** an event's only page was
  `/register?token=…`, which production serves with `X-Robots-Tag: noindex`,
  so listing it in a sitemap would do nothing.

## Decisions

- 2026-12-27 · Levy · The brief's decisions above.
- 2026-12-27 · Levy · An event gets its own readable address,
  `/upcoming-events/<name>-<short id>`. The short id decides; an outdated name
  is answered with the current one. Only while the event is on the website,
  otherwise 404. The sitemap lists events by it, never by `/register`, which
  stays noindex. Round 2 or 3 builds the page, with schema.org Event data.
- 2026-12-27 · Levy · The guide's Cloudinary account may differ from the
  customers' (optional settings, the main ones otherwise).
- 2026-12-27 · Levy · Approved: playback versions, the poster and an MP4
  fallback made at upload; `<env>/platform/guide/`; 100 MB; `/guide` ahead of
  the `publicWebsite` check, with the same key, origin and limits;
  `/contact-us` and `/privacy-policy` in the sitemap; `/upcoming-events` and
  `/vendors` in it only while `publicWebsite` is on.
- 2026-12-27 · Claude (for Levy to confirm), details:
  - **The size and public id stay on `StoredFile`**, and the poster and
    playback addresses are worked out from it, so nothing is stored twice.
  - **Every folder and video starts unpublished**, and goes last. A moved
    video goes last in its new folder.
  - **Changing a video's file** is removing it and uploading another.
  - **A published folder with no published videos** is still given, with an
    empty list.
  - **`GUIDE_VIDEO_MAX_MB` can only lower the limit:** 100 MB is also the most
    one upload may be.
  - **The short id** is 5 characters without vowels or 0, 1 and l, given the
    first time the website reads the event, so nothing is backfilled.
  - **The site's own pages have no last-changed date** in the sitemap: the
    backend doesn't know it.
- 2026-12-27 · Levy · Round 1 approved, with the four decisions put to Levy in
  the report confirmed: everything starts unpublished and goes last; changing a
  video's file is removing it and uploading another; `GUIDE_VIDEO_MAX_MB` can
  only lower 100 MB; a published folder with no published videos is still given.

## Changes

- **Migration `20261227120000_ticket_19_guide_sitemap`** (additive):
  `GuideFolder`, `GuideVideo`; `StoredFileKind.GUIDE_VIDEO`;
  `StoredFile.cloudName` and `Event.websiteId` (unique), both nullable. No
  backfill.
- **`src/modules/guide/`** (new): `/api/admin/guide`, super admin only.
  `GET /`; `POST /folders`; `PUT /folders/order`; `PUT` and `DELETE
  /folders/:id`; `PUT /folders/:id/videos/order`; `POST
  /videos/upload-signature`; `POST /videos`; `PUT` and `DELETE /videos/:id`.
  Codes: 422 `GUIDE_FIELD_INVALID`, `GUIDE_ORDER_INVALID`,
  `GUIDE_VIDEO_TOO_LARGE`, `UPLOAD_NOT_FOUND`; 404 `GUIDE_FOLDER_NOT_FOUND`,
  `GUIDE_VIDEO_NOT_FOUND`; 409 `GUIDE_FOLDER_NOT_EMPTY`. Eight new audit
  actions, `GUIDE_…`.
- **`src/shared/cloudinary/guide-video-delivery.util.ts`** (new): the
  versions made at upload (VP9, HEVC, H.264, a JPG poster, at most 1280 on the
  longer side) and the addresses that name them.
- **Storage** (`cloudinary.client.ts`, `stored-file.*`, the deletion worker,
  the weekly report, upload notifications): each file knows its account. New
  optional settings `GUIDE_CLOUDINARY_CLOUD_NAME`, `_API_KEY`, `_API_SECRET`
  (all or none, checked at startup) and `GUIDE_VIDEO_MAX_MB`.
- **`GET /public/v1/guide`** and **`GET /public/v1/events/:ref`**
  (`public-api.router.ts`); `websitePath` on every event;
  `event-ref.util.ts` (new).
- **`GET /sitemaps/website.xml`** (`sitemap.router.ts`, `sitemap.service.ts`,
  `website-pages.ts`, all new), and `website-<n>.xml` over 50,000 addresses.
  `listLiveVendorPages` in `vendor-discovery.ts`.
- **`slugify`** moved out of the vendor page's name rule into
  `src/shared/utils/slug.util.ts`; vendor names come out as before.
- **`docs/public-api.md`**, **`STEERING.md`** (index line, five project rules,
  Storage).

## Tests

New, 36 tests, Cloudinary always the in-memory fake:
`tests/guide/guide-admin.test.ts` (19), `tests/public-api/public-guide.test.ts`
(5), `tests/public-api/public-event-page.test.ts` (12).

Two existing tests that pin an exact shape were updated for this round's new
fields: `public-events.test.ts` (`websitePath`) and
`media-retention.test.ts` (a delete names its Cloudinary account, null for
the main one).

**Revert-and-fail.** 74 mutations of the source, each alone, in copies of the
tree. 71 were caught at first. The 3 that survived were gaps in the tests (a
new folder and a new video going last after a reorder; an event whose
organisation's plan lacks the website, in the sitemap): the tests were
strengthened, and all 3 are now caught.

**Checks.** `npx tsc --noEmit` and `npm run typecheck:tests` clean. `npm run
db:check-drift`: no drift. Full suite (2026-12-27, 12:20 to 12:32 SAST, mains
power, kept awake, no sleep event, a test `.env` with no real keys): 249
files, 2,755 tests: 2,741 passed, 10 skipped, 4 failed: the known
`tests/auth/db-guard.test.ts` pair, and the two exact-shape tests above,
which pass since their update (both files re-run; no source changed after the
full run). Run as four shards at once, each on its own freshly migrated
database, with `tests/public-api/api-keys.test.ts` (its load test) alone
after them. The shared test database was not touched.

Cloudinary itself was never sent a file.

## Notes for the frontend

**Super admin, the upload.** `POST /api/admin/guide/videos/upload-signature`,
then post the file to `uploadUrl` with **every field of `params`** (they are
all signed; one left out and Cloudinary refuses). Refuse a file over
`maxFileSizeBytes` before sending. Then `POST /videos` with `publicId` as
`<folder>/<publicId>` and, as a fallback, the browser's `durationSeconds`.
The playback versions are made in the background after the upload, so a new
video may not play for a few minutes: preview it before publishing.

**Super admin, ordering.** Send every id, first to last. Any missing, repeated
or unknown id is a 422 and nothing changes: reload the list.

**The guide page** (`GET /public/v1/guide`). `<video poster>` with two
`<source>`s, `playbackUrl` first, then `fallbackUrl`, exactly as given. Use
`width` and `height` for the shape: many videos are upright. Works with
`publicWebsite` off, so the page must not sit behind that switch.

**The event page**, `/upcoming-events/:ref` (`GET /public/v1/events/:ref`).
Link cards to `websitePath`. An answer of only `{ redirectTo }`: replace the
address with `/upcoming-events/<redirectTo>`. 404 `PUBLIC_EVENT_NOT_FOUND`:
the not-found page, with noindex. Its canonical address is the current
`websitePath`; `url` is the register or tickets button.

**Round 4.** `Sitemap: https://go.e-velope.co.za/sitemaps/website.xml` in the
website's robots.txt, in place of the static one. A new public page gets a
line in the backend's `website-pages.ts`. The sitemap already lists
`/get-started-guide` and, with `publicWebsite` on, the event pages: those
pages should be live before robots.txt names it.

## Open items / next

- **Levy:** production's Cloudinary plan. If the guide should have its own
  account, set the three `GUIDE_CLOUDINARY_*` settings; earlier videos stay
  where they are, so keep the main account's keys.
- **After deploying to dev:** upload one real video over 40 MB and check that
  it plays, that both addresses and the poster open, and that its length is
  right. The tests use a fake Cloudinary, so none of this has met the real one.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index line
  and the five new project rules.
