# e-velope — Steering

Conventions every contributor and AI coding agent must follow.

> **This file exists in two repos** — `EventGenie-back` (canonical) and the
> frontend repo — and the two copies must be **byte-identical**. Change
> the backend copy first, then copy it over unchanged; never edit only
> one. Check with `diff` or `shasum` on the two files: no difference
> means in sync. A frontend-only agent cannot read the backend repo,
> which is why the copy exists; if you find the two differ, say so
> before relying on either.

> **Where the repos are**, on either machine:
>
> | | Windows | Mac |
> |---|---|---|
> | Backend | `C:\Users\Levy\Desktop\EventGenie-back` | `~/EventGenie-back` |
> | Frontend | `C:\Users\Levy\Desktop\evelope-front` | `~/eventgenie-front-1` |
>
> The frontend has this file's copy at its root (`STEERING.md`) and the
> Angular app in its `eventgenie-front` subfolder. **On Windows the
> frontend is `C:\Users\Levy\Desktop\evelope-front`, and only that.** The
> older clone at `C:\Users\Levy\Desktop\eventgenie-front` is to be deleted:
> never read it, copy to it or work in it. On the Mac, `~/EventGenie-front`
> is a legacy prototype, not the frontend. Ignore any older path in notes
> or memory, such as a OneDrive or `C:\dev\…` one.

**Read this before writing any code.** Task prompts assume it and will
not repeat what is here. Where a prompt contradicts this file, the
prompt wins for that task only — flag the contradiction rather than
silently picking one.

---

## Changelog index

Every task (a ticket and its round) has one file in `docs/changelog/`,
named `YYYY-MM-DD-HHMM-<ticket>-<round>.md` by its start time in South
African time, with these sections: Ticket and round, Branch, Status
(Planned / In progress / Blocked / Done / Shipped), Brief (the spec as
given), Audit summary, Decisions (dated, with who decided; only ever added
to: a changed decision is a new dated line naming the one it replaces),
Changes, Tests (with revert-and-fail results), Open items / next.

**Task-level decisions go in the changelog, not here.** This file keeps
only rules that stay true for the whole project; since 2026-12-06 each new
one is a single line in "Project rules" below, ending with the changelog it
came from. (Older sections below predate this and are to be moved out in a
separate clean-up.)

Newest first:

- 2026-12-31 · `2026-12-31-0754-eg-80-seat-count.md` · EG-80, scale and load testing, Round 3d (backend, `feat/eg-80-seat-count`): counting an event's guests is fast however many were just added: joins Postgres can't plan badly (`set-join.util.ts`) for the seats, the days, the dashboard, the console, the door and the credits, the same for the guest list and the door list's tickets, and three indexes; the orders list takes `?refundDue=PAID_TWICE` or `SOLD_OUT` · Merged into dev 2026-12-31
- 2026-12-30 · `2026-12-30-2230-eg-80-busy-retry.md` · EG-80, scale and load testing, Round 3b (frontend, `feat/eg-80-busy-retry`, on the backend's Rounds 3 and 3c): a "busy" answer is waited out and the request sent again, in one place and only when that is safe, buyers and scanners reading "We're busy right now, still trying…"; one checkout key per basket, so never a second order; the scanner keeps its scan and reads its two numbers without the door list; the door list a page at a time, searched and filtered by the server once a day has more than 1,000 people; an order paid twice shown and marked refunded like one paid after sell-out; "Your tickets will also be emailed to…" · Merged into dev 2026-12-31
- 2026-12-30 · `2026-12-30-2146-eg-80-door-counts.md` · EG-80, scale and load testing, Round 3c (backend, `feat/eg-80-door-counts`): the scanner's two numbers come from `GET …/check-in/days/:dayId/counts` (`{ arrived, expected, walkIns }`), counted once a second for all scanners together, always with the asker's own scan in it, instead of the 1.1 MB door list. One server with the counts asked after every green: 5,000 scans a minute within half a second, full at about 8,000 (600 with the list) · Merged into dev 2026-12-31
- 2026-12-30 · `2026-12-30-1500-eg-80-speed.md` · EG-80, scale and load testing, Round 3 (backend, `feat/eg-80-speed`): the event page and checkout read maintained counters instead of counting; a short line at the door, then a quick 503 `SERVER_BUSY`, instead of a 30-second hang; the door list paged and exports streamed, nothing holding the server over about 100 ms; Firebase tokens checked here, never per request at Google; an order paid twice refunded and shown like one paid after sell-out; purchases safe to send again, for the frontend's retry (round 3b); browsers remember for ten minutes that they may send a request, so a scan is 2 requests, not 4. One server: about 1,800 buyers a minute (Round 2: about 1,000), 2,000 buyers after 100 tickets with none failed, 10,000 scans a minute (600 with the list today's scanner reads after every green: open item 8) · Merged into dev 2026-12-30
- 2026-12-30 · `2026-12-30-1322-eg-80-ticket-states.md` · EG-80, scale and load testing, Round 2b (frontend, `feat/eg-80-ticket-states`): buyers see "Preparing your tickets…" until the PDF can be downloaded (order page and guest portal), "We're confirming your payment with Paystack" while a payment is checked, and what happens to a payment that came after sell-out, before and after its refund; organisers see those orders as "Due a refund", with a notice and "Mark as refunded", and their rows in the payout statement · Merged into dev 2026-12-30
- 2026-12-30 · `2026-12-30-1230-eg-80-sold-out-refunds.md` · EG-80, scale and load testing, Round 2c (backend, `feat/eg-80-sold-out-refunds`): organisers can mark a payment that came after sell-out as refunded (the date and a note, audited), the buyer's order page says so, and the payout statement and its CSV list these payments, with totals that match the payout · Merged into dev 2026-12-30
- 2026-12-29 · `2026-12-29-2128-eg-80-sales-correctness.md` · EG-80, scale and load testing, Round 2 (backend, `feat/eg-80-sales-correctness`): ticket sales correct under load: a hold is given back only once Paystack says unpaid, and a sweep finds every payment a webhook missed; paid after selling out is the organiser's to refund (`SOLD_OUT`; buyer, Tenant Admins and `ADMIN_EMAIL` emailed), never oversold; stock by atomic updates in one lock order (`EventDayTicketCount`), so no deadlocks and checkouts side by side; PDFs and emails in a queue shown in system health; keep-alive 120 s. A warm goes from 100 to about 1,000 buyers a minute with no failures, B from checkout from 32% failed to none · Merged into dev 2026-12-30
- 2026-12-29 · `2026-12-29-1911-eg-80-load-testing.md` · EG-80, scale and load testing, Round 1 (backend, `feat/eg-80-load-testing`): a stadium-sized load test on one laptop (`load-test/`: Docker at production's sizes, k6, fakes for Paystack, Resend and Firebase), its switches refused in production; the first breaking points: checkout and payment deadlock from about 100 buyers a minute, the event page's guest count, the door list; the door itself holds 6,000 scans a minute; ten problems listed, their fixes split over Rounds 2 and 3 · Done (committed and merged into `dev`)
- 2026-12-29 · `2026-12-29-1620-eg-63-who-pays-fees-frontend.md` · EG-63, ticket sales, Round 2 (frontend, `feat/eg-63-who-pays-fees-frontend`, on Round 1 and the terms version): "Who pays the fees" in Manage event › Tickets with its price preview and the price-below-fees refusal; buyers' prices, quote, review and order page without fee wording when the organiser pays, the `checkoutNotice` above Pay with its refund policy link; the payout statement with Export CSV and "Ticket sales (gross)"; the Ticketing Terms' updated notice, intro and version; the Terms of Service's Buying tickets paragraph and the prompt's "We've added terms for buying tickets."; real run against a local backend for every step and width; after approval, Manage event follows the address's event id (the page and its tabs built afresh, the old event's reads in flight cancelled) · Done (merged into dev)
- 2026-12-29 · `2026-12-29-1530-eg-63-terms-version.md` · EG-63, the Terms of Service version raised to `2026-12-29` (backend, `feat/eg-63-terms-version`) for the "Buying tickets" paragraph: every account accepts the Terms again on its next visit; acceptances of `2026-12-01` keep their version · Done (committed and merged into `dev`)
- 2026-12-29 · `2026-12-29-1406-eg-63-who-pays-fees.md` · EG-63, ticket sales, Round 1 (backend, `feat/eg-63-who-pays-fees`): who pays the fees, per event: guests (the default, as before) or the organiser (the guest pays the ticket price; commission and Paystack's fee come out of the payout, `bearer: 'subaccount'`); stored on each order, a price preview, a payout statement with CSV; MashWare's draft Ticketing Terms live (`2026-12-29-draft`, `docs/legal/`) with the buyers' notices · Done
- 2026-12-29 · `2026-12-29-1214-eg-87-dashboard-frontend.md` · EG-87, organisation dashboard, Round 2 (frontend, `feat/eg-87-dashboard-frontend`, on the backend's Round 1): the dashboard reads `GET /api/dashboard/summary` alone (no more `GET /api/events`) and shows a card per section it holds, in order Events (status counts, the next three linked, "See all events"), Guests ("Expected" = total less the invited who said no, with invited, registered and ticket holders; the invitations' answers as a bar; check-ins), Activities and to-dos (overdue in the warning style), Vendors, Team (by role and state, seats as a meter, none without a limit), Credits (SMS processing, unlimited, monthly allowances; `/credits` with payments on, else Subscription's Credits with custom plans on, else no link) and Finances (this month, in rands); a missing section is no card, never zeros; a new organisation sees prompts with buttons only for what the person may do; vendor admins stay on their portal (ticket 23), their sections covered at component level; no route or menu change; Subscription scrolls to its Credits section on `/subscription#credits` once both its loads are done; the finances CSV keeps the backend's `e-velope-finances-<range>.csv` name (rename removed); real run against a local backend checked every card, link and width · Done (merged into dev)
- 2026-12-29 · `2026-12-29-1010-eg-87-dashboard-summary.md` · EG-87, organisation dashboard, Round 1 (backend, `feat/eg-87-dashboard-summary`): `GET /api/dashboard/summary`, the organisation's numbers in one answer (events, guests, vendors, team, credits, activities, finances), each role getting only its sections and the rest absent, not zero; guests are the invited, the registered and ticket holders, each counted once; a fixed number of queries however many events, the numbers kept 60 seconds per user; the finances export named `e-velope-finances-<range>.csv`. One additive migration (an index on `Invite.eventId`) · Done (committed and merged into `dev`)
- 2026-12-29 · `2026-12-29-0947-eg-84-polish.md` · EG-84, activities, Round 6 (frontend, `feat/eg-84-polish`): "Money" is "Finances" everywhere users see it (`/finances`, `/money` redirects keeping its query string; CSV `e-velope-finances-<range>.csv`), "My to-dos" is "To-dos" (still `/todos`); an activity's page is tabs at their own addresses (Overview, "To-do list (n)", Budget only with `canSeeMoney`), linked from To-dos, the Calendar's to-do badges and Finances to the matching tab; the super admin areas' tab strip extracted into the shared `TabStrip`, the areas unchanged · Done (merged into dev)
- 2026-12-28 · `2026-12-28-2134-eg-86-super-admin-regroup.md` · EG-86, super admin regrouped (frontend, `feat/eg-86-super-admin-regroup`): the console's menu is nine areas (Dashboard, Accounts, Events, Vendors, Plans and pricing, Custom plans, Payments, Website, System) with icons and no dropdowns; an area of several screens is one page with a tab per screen, each tab its own address (`/admin/<area>/<tab>`; the screen an area is named after keeps `/admin/<area>`), the ARIA tabs pattern (arrows, Home and End, roving focus, `aria-selected`, manual activation) and a sideways strip on phones that keeps the open tab in view; the editors on their own pages; every old address (29) redirects to its tab with its query string and fragment, the request email's `/admin/custom-tier-requests` included (it never had a route); the counts of new requests and processing requests on their tabs and on Custom plans and Payments in the menu, asked on opening and on moving to another area; the screens themselves unchanged. Website: the feature pages' illustration cards animate on production (their keyframes inside the motion block, as the hero card's), and `npm run check:keyframes` fails a built site whose cards name missing keyframes (in the pipeline after the staging and production builds) · Done (merged into dev)
- 2026-12-28 · `2026-12-28-2050-eg-84-todos-budgets-frontend.md` · EG-84, activities, Round 5 (frontend, `feat/eg-84-todos-budgets-frontend`, on the backend's Rounds 3, 4 and 4b): each activity's to-do list (add, edit, assign, reorder by drag or Move up/down, delete with Undo, tick; assignees tick their own; an open/done filter), the Calendar's to-do badge, Team ▸ My to-dos ("Assigned to me" grouped by when they are due, and "On my activities"), the budget only with `canSeeMoney` (planned total, totals, against the planned total with a bar, by category, entries in rands sent as cents, proofs through the signed upload opened from a link fetched on each click), Team ▸ Money (ranges, owner, by month as the Reach chart, by category and activity, CSV) and the money categories, offered only by `/me`'s `money` flags · Done (merged into dev)
- 2026-12-28 · `2026-12-28-1829-eg-84-proof-retention.md` · EG-84, activities, Round 4b (backend, `feat/eg-84-proof-retention`): a deleted budget entry's proofs, or a deleted activity's (an event's own included), are kept 30 days (`ActivityBudgetProof.removeAt`) and come back with a restore, then are removed for good by the storage sweep, the entry saying when (`proofsRemovedAt`); `GET /api/tenants/me` carries `money: { canSeeAny, canManageCategories }` for every role; a proof's link opens in the browser, `?download=true` saves it. One additive migration · Done (committed and merged into `dev`)
- 2026-12-28 · `2026-12-28-1702-eg-84-todos.md` · EG-84, activities, Round 3 (backend, `feat/eg-84-todos`): a to-do list on every activity, an event's own included (`/api/activities/:id/todos`: title, notes, assignee, due date and time, order, done by whom and when, soft delete with restore), managed by the activity's managers, ticked also by whoever a to-do is given to; whom one may be given to (`assignee-options`, the save's own rule), and an assignee who stops seeing the activity shown as nobody; `GET /api/todos/mine` and `GET /api/todos?scope=managed` across activities; `todoSummary` on the detail and the calendar feed; every change in the activity's history; the activity routes' vendor 404 is "Vendor not found" with `ACTIVITY_VENDOR_NOT_FOUND`. One additive migration · Done (committed and merged into `dev`)
- 2026-12-28 · `2026-12-28-1700-eg-84-budgets.md` · EG-84, activities, Round 4 (backend, `feat/eg-84-budgets`): a budget on every activity (`/api/activities/:id/budget`: planned total, entries in and out, planned or paid, VAT as entered, vendor or typed-in counterparty), seen and changed only through `canSeeMoney`; built-in and organisation categories; invoices and proofs signed for one entry, kept `authenticated`, read by a 5-minute link, deleted by the storage worker; `budgetSummary` on the detail; `GET /api/money/summary` and `/api/money/export` (CSV) across every activity whose money the caller sees; every change recorded with `money` · Done (committed and merged into `dev`)
- 2026-12-28 · `2026-12-28-1544-eg-84-activities-frontend.md` · EG-84, activities, Round 2 (frontend, `feat/eg-84-activities-frontend`, on the backend's Rounds 1 and 1b): the Calendar from `GET /api/calendar` per month grid, each activity on every day it covers (title, time or "All day", its colour, the event mark), a month view with day buttons (arrows, Home and End) and a phone agenda, "Nothing on the calendar in <month>." for every role; making one from a day or "+ New activity" (title, days each all day or timed with "Ends the next day", "For" and "Event" from `create-options` with a name search at 50, location, description, one of nine colours, people added after it is made), the backend's words beside each field; `/calendar/activities/:id` (Edit, Mark as done, Mark as cancelled, Mark as planned and Archive for `canEdit`; Restore as an Undo on the Calendar; "Managed from the event" with a link when it can be opened; people for `canManageMembers`, Leave for members; "Let <name> see this activity's money" from `moneyAccessOptions`, the answer's `hasAccess` shown; To-do list coming next for all, Budget for `canSeeMoney`); a null answer or 404 back to the Calendar with a notice; nine `--eg-act-*` colour tokens; the shared picker's select 44px. 24 revert-and-fail mutations all caught; full suite 4,651 tests, 0 failures; build and both typechecks clean; real run on a local backend, 82 checks, four roles; the colours AA in both themes (an agreed exception to "no new colours", STEERING §5); the form run again on the final code with the vendor 404 · Done (merged into dev)
- 2026-12-28 · `2026-12-28-1251-eg-84-activity-options.md` · EG-84, activities, Round 1b (backend, `feat/eg-84-activity-options`): what the frontend may offer, from the save's own rules: `GET /api/activities/create-options` (owners and whether one is required, events to link with `?q=`, at most 50, people to add) and, for tenant admins, `moneyAccessOptions` on an activity's detail. No migration · Done (committed and merged into `dev`)
- 2026-12-28 · `2026-12-28-1055-eg-84-activities.md` · EG-84, activities, Round 1 (backend, `feat/eg-84-activities`): everything on the calendar is an activity; every event has exactly one, kept in step in its own transaction (`syncEventActivity`) and backfilled; custom activities for the organisation or a vendor, with days, members and an optional linked event; who sees and manages them by role (vendor admins now see their vendors'); `GET /api/calendar` (93 days) and `/api/activities`; a money access grant stored for Round 4; every change recorded (`ActivityAuditEntry`). `GET /api/events/calendar` unchanged · Done (committed and merged into `dev`)
- 2026-12-28 · `2026-12-28-1034-ticket-19-card-polish.md` · Ticket 19, public website v1, Round 4b (frontend, `feat/ticket-19-card-polish`): the hero's lifecycle card without steps (Levy: e-velope isn't a step-by-step process; people start wherever they need): no "11 / 12" count, the title "Everything your event needs, in one place", no numbers in the text alternative ("What you can do with e-velope") or the live region (the feature's name), `aria-current="true"`; e-velope's own envelope (`EnvelopePreview`: white, closed, the brand's wax seal with its white "e") sent in the Invite scene, the email and SMS counts starting at 6 and 2; a QR code with its three finder squares, black on white, at check-in. Found and fixed: in production builds none of the card's animations played since Round 4 (Angular renamed its top-level keyframes but not the minified `animation:` declarations inside `@media`; the keyframes now sit inside that block). The feature pages' illustration card has the same problem (open item). Card spec, typechecks and the production build clean; checked in the browser at 390 and 1280px, light and dark · Done (merged into dev)
- 2026-12-27 · `2026-12-27-2044-ticket-19-seo.md` · Ticket 19, public website v1, Round 4 (frontend, `feat/ticket-19-seo`): findable and fast. robots.txt split (only the signed-in app disallowed; private-link pages crawlable for their noindex), the backend's sitemap the only one (the static `sitemap.xml` gone, `/sitemap.xml` 301 to it), `/vendors/<id>` noindex; one writer of page tags (`writePageTags`: titles ending "| e-velope" in at most 60 characters, descriptions, the canonical on www, Open Graph and Twitter); the home page's Organization (alternate names evelope and e velope, LinkedIn, TikTok and Instagram, MashWare (Pty) Ltd), WebSite and SoftwareApplication, breadcrumbs Home › Features; a noindex not-found page with help links (hosting still answers 200); a year's cache for hashed files, font preloads, sizes on every picture, the guide's posters with srcset; LinkedIn and Instagram in the footer and on the contact page; the hero's 12-step lifecycle card; contrast fixes (the dark theme's label over a page's title among them); "Skip to content" fixed on every page but home, where it loaded the home page; two test-isolation fixes. Follow-up on Levy's review: every guide poster lazy; the guide, Upcoming events and Discover vendors prerendered as page shells (served whatever the flags say, their lists still loaded in the browser); the JIT compiler gone from `main.ts` (first download 1.73 MB, 440.59 kB compressed, now 1.25 MB, 333.55 kB; the signed-in app's heavier screens checked on the production build); a short event or vendor description followed by its dates and venue or its categories and area; `/llms.txt`. Lighthouse SEO, accessibility and best practices 100 on all nine pages, phone and desktop; phone performance 87 to 97 on the prerendered pages, 70 to 85 on the shells after the follow-up (desktop 98 to 100); an event and `/v/` 64 to 67 on the first build (server rendering and the app's start-up: open items); full suite 4,601 tests, 0 failures; 78 and 38 revert-and-fail reverts all caught · Done (merged into dev)
- 2026-12-27 · `2026-12-27-2027-ticket-19-sitemap-posters.md` · Ticket 19, public website v1, Round 4a (backend, `feat/ticket-19-sitemap-posters`): the sitemap lists the eleven feature pages (`FEATURE_PAGES` in `website-pages.ts`, a copy of the frontend's `feature-pages.ts`, with a drift test); `GET /public/v1/guide` answers `posterUrl` at 640px and the new `posterSrcSet` (320, 640, 960; real widths; `f_auto`, `q_auto`, `c_limit`), made at upload in the exact versions `f_auto` reuses. No migration · Done (merged into dev); guide videos uploaded earlier may need uploading again for their sized posters
- 2026-12-27 · `2026-12-27-1726-ticket-19-look.md` · Ticket 19, public website v1, Round 3 (frontend, `feat/ticket-19-look`): e-velope as event management for people who plan together (headline "Event management at your fingertips", "team" never spelled out, the invitation-first copy retired); a CSS-only vendor-discovery card in the hero in place of the device screenshots (rings 10/30/50 km, four invented vendors, still under reduced motion, captioned, labelled an illustration); the home page and `/features` rewritten to lead with vendor discovery and planning together; eleven prerendered feature pages at `/features/<slug>` from one list (`feature-pages.ts`), each with its own title, description, canonical and breadcrumbs; the header's Product and Discover menus (click and keyboard, one line from 1024px, sections in the phone menu) and the footer's feature columns; every "Find vendors" now "Discover vendors"; SMS named where the code sends it (live since 2026-12-27; scheduled reminders email only) and STEERING's SMS rule updated; the dark theme's white edge gone from the website's pages; the unused device pictures and old hero background removed. The backend's `website-pages.ts` needs the eleven paths (Round 4) · Done (merged into dev)
- 2026-12-27 · `2026-12-27-1602-ticket-19-guide-frontend.md` · Ticket 19, public website v1, Round 2 (frontend, `feat/ticket-19-guide-frontend`, on the backend's Round 1): the super admin's Get Started Guide manager at `/admin/get-started-guide` (folders made, renamed, described, reordered by drag or keyboard, published, deleted only when empty; videos uploaded to Cloudinary with a progress bar and the 100 MB limit, titled, moved, reordered, published, removed after asking; "Preparing video…" until playable); the public `/get-started-guide` (folders in order, video cards, in the header and footer even while `publicWebsite` is off) and one player at the app's root (large, docked bottom right and still playing across the website's pages, the browser's full screen, Space/K/Esc/Tab, a captions slot, `playbackUrl` then `fallbackUrl`, upright videos); every website event's page at `/upcoming-events/:ref` (local times, venue and map, Register/Get tickets to `/register`, `redirectTo` replaced, 404 noindex, schema.org `Event`, its own tags, EVENT_PAGE beacons), opened by the cards and the home section; MashWare without its logo; the header's gap narrowed for the seventh link. 58 revert-and-fail mutations all caught; full suite 4,385 tests, 0 failures; build and both typechecks clean; real run on a local backend with Cloudinary mocked · Done (merged into dev); the header's crowding is Round 3, poster sizes Round 4
- 2026-12-27 · `2026-12-27-1122-ticket-19-guide-sitemap.md` · Ticket 19, public website v1, Round 1 (backend, `feat/ticket-19-guide-sitemap`): the Get Started Guide's folders and videos (`/api/admin/guide`, super admin, audited; signed video uploads of at most 100 MB, playback versions and poster made at upload; optionally its own Cloudinary account, `GUIDE_CLOUDINARY_*`), read at `GET /public/v1/guide` even while `publicWebsite` is off; every event on the website gets `websitePath`, `/upcoming-events/<name>-<short id>`, and `GET /public/v1/events/:ref` (an outdated name answers `redirectTo`; 404 `PUBLIC_EVENT_NOT_FOUND` when not on the website); the sitemap `GET /sitemaps/website.xml` on the share host (the site's pages, live vendor pages, website events; kept an hour; an index over 50,000). One additive migration, `20261227120000_ticket_19_guide_sitemap`. 74 revert-and-fail mutations all caught; db:check-drift passes; full suite only the 2 known db-guard failures once two exact-shape tests took the new fields · Done (merged into dev); production's Cloudinary plan awaits Levy; one real video to be tried on dev
- 2026-12-27 · `2026-12-27-1035-ticket-18-website-places.md` · Ticket 18, the public website, Round 4c (frontend, `feat/ticket-18-website-places`, on the backend's Round 4b): a place search on Upcoming events and Discover vendors (`WebsitePlaceSearch`: `GET /public/v1/places/suggest` from 2 characters after a 300 ms pause, an ARIA combobox with Up, Down, Enter and Esc) replaces the fixed city list and `region`; a picked place searches by distance (its `lat` sent as `latitude`, `lng` as `longitude`), rings "Within 30 km of Midrand", a removable chip back to no location; it and "Use my location" replace each other in `VisitorPlace`, in memory for the visit only (the home sections and the vendor profile use it too); a 503 or 429 says "Place search isn't available just now. Try again shortly." and the name search keeps working; "Find vendors" renamed "Discover vendors" across the website (path still `/vendors`); Upcoming events first in the header, footer and home page, both home sections 4 cards with the same button; beacons unchanged, suggestions never counted. 58 revert-and-fail mutations all caught; full suite 4,315 tests, 0 failures; build and both typechecks clean; real run on a local backend with HERE mocked · Done (merged into dev)
- 2026-12-27 · `2026-12-27-0840-ticket-18-public-places.md` · Ticket 18, the public website, Round 4b (backend, `feat/ticket-18-public-places`): `GET /public/v1/places/suggest?q=` (2 characters or more): up to 8 places in South Africa, `{ id, label, lat, lng }`, from HERE's Autosuggest (a lookup only for one without coordinates), kept a day per query, 30 a minute per visitor apart from their 60 reads, 503 `PLACES_UNAVAILABLE` when HERE fails or takes over 3 seconds; not counted by analytics. `/events` and `/vendors` already took `latitude` and `longitude` with the rings: unchanged. No migration. 32 revert-and-fail mutations all caught; db:check-drift passes; full suite only the 2 known db-guard failures · Done (merged into dev)
- 2026-12-26 · `2026-12-26-2326-ticket-18-analytics-frontend.md` · Ticket 18, the public website, Round 6 (frontend, `feat/ticket-18-analytics-frontend`, on the backend's Round 5): the public pages send the beacon (`AnalyticsBeaconService`: `POST /public/v1/track` with keepalive, the key and no cookies, browser only, behind `publicWebsite`, failures ignored; views on the event page, `/v/` and the website profile, clicks on Register, Continue and every "Visit their website", once per page); a shared Reach component (`shared/components/reach/`, for Ticket 26 too) with totals, a daily chart with a table, the split by source and 7/30/90 SAST days; Reach in Manage event, on the vendor page and in the vendor portal, and the super admin's Analytics; "Counts only. We never record who visited." under each; no Reach call for a role that can't see it. Revert-and-fail, full suite, build, both typechecks and a real run on a local backend · Done (approved by Levy, merged into dev)
- 2026-12-26 · `2026-12-26-2114-ticket-18-analytics.md` · Ticket 18, the public website, Round 5 (backend, `feat/ticket-18-analytics`): counts only, per event and vendor, per South African day (`AnalyticsDailyCount`: metric `APPEARANCE`, `VIEW`, `CLICK_WEBSITE`, `CLICK_REGISTER`, `CLICK_TICKETS`; source `WEBSITE`, `VENDOR_PAGE`, `EVENT_PAGE`, `SHARE_LINK`, `APP_DISCOVERY`); appearances counted as results are sent, cached answers included (the app's searches at most 25 each, its page), share links and the app's vendor profile on the server, the rest by the beacon `POST /public/v1/track` (a key, or an allowed Origin without one; 120 a minute per address; bots and 10-minute repeats left out; the subject public where it was seen); held in memory, saved in batches every 5 seconds and on shutdown (`src/shutdown.ts`); reads `GET /api/analytics/events/:id`, `/vendors/:id`, `/summary` by role and `GET /api/admin/analytics`, 366 days at most; each source follows its feature (`APP_DISCOVERY` `vendors`, every other and the beacon `publicWebsite`). Migration `20261226213000_ticket_18_analytics` (additive). 83 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,691 passed, only the 2 known db-guard failures (245 files) · Done (approved by Levy, merged into dev)
- 2026-12-26 · `2026-12-26-1953-ticket-18-website.md` · Ticket 18, upcoming events and vendors on the public website, Round 4 (frontend, `feat/ticket-18-website`, on the backend's Round 4a, already on dev): Upcoming events at `/upcoming-events` (`/events` is the organiser's list; confirmed by Levy) and Find vendors at `/vendors`, read from `/public/v1` with the publishable key and no session headers; "Use my location" (asked only on a click, held in memory for the visit, rounded to 2 places), declined or unavailable: an area box and search; events nearest first under ring headings, a search soonest first, times in South African time as entered, exactly as the event's public page shows them, a card opening the event's public page; vendors in widening rings (10, 30, 50, 100 km, then further away) with Load more, category chips and an area, a card opening a choice: "Visit their website" (new tab, `noopener noreferrer`) and "View on e-velope" (`/v/<pageSlug>` while live, else the profile at `/vendors/:id`, 404 "no longer available"); a home section for each (vendors first) and header and footer links, behind the flags; skeletons, calm messages with Try again (feature off, gone, rate limited, failed); the three paths in `DYNAMIC_PUBLIC_PATHS`, each page saying its own tags · Approved by Levy, merged into dev
- 2026-12-26 · `2026-12-26-1401-ticket-18-vendor-page-slug.md` · Ticket 18, upcoming events and vendors on the public website, Round 4a (backend, `feat/ticket-18-vendor-page-slug`): `GET /public/v1/vendors` (each item) and `/vendors/:id` give `pageSlug`, the current name of the vendor's public page while it is live, else null, by the rule of `/public/v1/vendor-pages/:slug` (one function for both, `livePageSlug`), loaded with the listing (no extra query); the signed-in app's discovery doesn't carry it. No migration · Done
- 2026-12-26 · `2026-12-26-0949-ticket-18-full-update-website.md` · Ticket 18, upcoming events and vendors on the public website, Round 3a (backend, `feat/ticket-18-full-update-website`): `PUT /api/events/:id/full` takes an optional `event.showOnWebsite` (left out: unchanged) under `PUT /api/events/:id/website`'s own rule, one function for both (`planWebsiteSwitch`, `applyWebsiteSwitch`), judged on the visibility the save leaves and written in the save's transaction (a refusal saves nothing; the share token is made if there is none); with `publicWebsite` off only switching it on is refused (422). No migration · Done
- 2026-12-26 · `2026-12-26-0925-ticket-18-app-switches.md` · Ticket 18, upcoming events and vendors on the public website, Round 3 (frontend, `feat/ticket-18-app-switches`, on the backend's Round 3a, already on dev): Manage event's Guests tab gets a Visibility area, Public event and "Show on e-velope's website" saving in place (`PUT /visibility`, `PUT /website`; saving state, the backend's refusals in its words, no reload); the website switch disabled with "Make the event public first." or, off the organisation's plan (`/me` `publicEventsOnWebsite`), the shared role-aware upgrade prompt (a switch left on can only be turned off, and says "Not shown on e-velope's website."); going Private with it on asks first ("Making the event private turns off …"), and with registration settings typed and not saved offers Save and go Private, Discard and go Private or Cancel (nothing typed lost without a choice); event admins on their assigned events, never vendor admins. Edit event has the same switch, saved with the form as `event.showOnWebsite` in `PUT /api/events/:id/full` only when changed (Public off turns it off at once, with the same words; refusals beside it on step 1, values kept; no empty list for an unchanged part). The share link shows "On e-velope's website"; "Changes can take up to 2 minutes to show on e-velope's website." Both tier editors get "Events on e-velope's website" and "Vendors on e-velope's website" after "Vendor public page" (the backend's labels everywhere, the plan comparison included); Subscription Tiers' limit fields 44px on touch. 70 revert-and-fail mutations, all caught; full suite 4,152 passed, 0 failures; build and spec typecheck clean; real run against a local backend on dev's code with a test `.env` (no real keys): Control Center and Edit event saves checked in `GET /public/v1/events` with a publishable key, Private, a plan without the setting, the tier switches' effect on events and vendors, event admin and vendor admin, and the unsaved-registration choices · Approved by Levy, merged into dev
- 2026-12-25 · `2026-12-25-2100-ticket-22-invoices-frontend.md` · Ticket 22, custom plan invoices, Round 4 (frontend, `feat/ticket-22-invoices-frontend`, on the backend's Round 3, already on dev): the super admin's Plans ▸ Invoice Settings (MashWare's legal name, registration number, address, contact email, optional banking details and footer note, grace days 0–30, default 5; the missing required fields listed); the organisation page's Custom plan invoices (the stage from `GET …/custom-plan-invoices/next`: Paid up, Grace until <date>, Ended; Send invoice with the prefilled period and amount, a reason required while the amount differs, `canSend`'s refusal shown with Open Invoice Settings; the invoices with PDF and HTML as blob downloads and Void, asking first with a reason required). Tenant admins only (`featureGuard` then `roleGuard`): Subscriptions & Billing ▸ Invoices, an invoice page (Download PDF; Pay when open; EG-77 Back handling; `NOT_OPEN` reloads its state) and `/billing/custom-plan/invoices/:id/callback` (paid with "Your plan runs to …", still confirming, failed with Try again); billing history "Invoice EVL-INV-… paid" with ZAR as "R1,500.00". From `/me`'s `customPlanBilling`: in grace a banner on every tenant page ("Your custom plan's payment is overdue. Pay by <grace end> to keep it." with Pay for tenant admins; "Your organisation's plan needs attention. Ask your admin." with no button for other roles); ended, Subscription says the plan ended, unpaid, and to pay to restore it; the card names the plan underneath (a once-off in force, else the subscription tier) instead of "Free", and end dates read local time (`formatTierEndDate`, except manual tiers' end-of-UTC-day sentinel). The no-sign-in pay page `/pay/invoice/:token` and its callback (top-level, outside the shells, `NOINDEX_ROUTE_DATA`, prod noindex for `/pay` and `/pay/**` in firebase.json; checkout only on Pay; "This invoice is no longer payable." when paid or void). Vendor-only plans (`eventsEnabled` false): no Create, Duplicate or Publish anywhere, `/events/new` guarded (`eventsEnabledGuard`), the Events workspace's notice in the shared prompt's role-aware words (`upgradePromptMessage`, exported), existing events readable, Vendors unchanged, `EVENTS_NOT_ON_PLAN` shown where hit. No VAT anywhere. At approval (Levy): the shared prompt says "Open Subscription to upgrade, or buy a once-off for 30 days." (`upgradePromptMessage`, no question mark); the super admin's custom-tier panel names the plan underneath (`planUnderneathName`, as Subscription; the admin tenant read sends no `onceOff` yet); weak `toContain` guard assertions tightened to fail on undefined (one, the Memory Hub wiring test, had been checking a redirect). 68 revert-and-fail mutations, all caught; full suite 4,089 passed, 0 failures (Round 2's quote builder spec's unhandled navigation fixed); build and both typechecks clean; real run against a local backend on dev's code with a test `.env` (no real keys; Paystack and email mocked): settings, Send invoice, the email's pay link paid and the tier extended, pay in grace, fallback with members locked and reinstated on payment, void and the no-longer-payable page, a vendor-only organisation's menus and refusals, each role's banner; cleaned up; screenshots in `eventgenie-front/tmp/t22b-shots` · Done (approved by Levy with three changes, merged into dev)
- 2026-12-25 · `2026-12-25-1631-ticket-22-invoices.md` · Ticket 22, custom plan quotes and monthly invoices, Round 3 (backend, `feat/ticket-22-invoices`): invoice settings (MashWare's legal name, registration number, address, contact email, optional banking details and footer note, and the grace length, 5 days by default; audited; required before sending, 409 `CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED`); plain numbered invoices `EVL-INV-YYYY-NNNN` from the same gap-free counter (issuer and customer as issued, items, amount, period, due = the period start; ISSUED, PAID, VOID with a reason; PDF with pdf-lib and HTML; no VAT or tax wording); Round 1's first month invoiced as PAID (backfill migration for earlier payments); Send invoice for the next SAST calendar month from the end date, prefilled from the quote, a reason when the amount changes, one open per organisation, emailed with its PDF and a pay link (`/pay/invoice/:token`); paying on time or in grace extends the same tier to the invoiced period's end, after falling back restores it for a month from the payment; duplicate, void and replaced-plan payments "Refund needed"; grace stored as `Tenant.customTierGraceEndsAt` and read by the effective plan, so falling back is immediate on every read (seats lock under the lockout rule via the sweep, listings and the vendor page drop, nothing deleted); the hourly sweep sends due soon, grace started, last day and fell back once each, audited by the system; vendor-only plans (`maxEvents: 0`) refuse creating, publishing and restoring events, 403 `EVENTS_NOT_ON_PLAN`; `/me` adds `eventsEnabled` and `customPlanBilling`; dates in SAST (the quote's valid until too). Migrations `20261225164100_ticket_22_invoices` (additive) and `20261225164200_ticket_22_invoice_backfill` (data). 18 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,612 passed, only the 2 known db-guard failures (239 files), with a test `.env` holding no real keys. At review (Levy, 25 Dec): paying (in grace or after falling back) reinstates exactly the members the fallback locked (`lockedReason` `CUSTOM_PLAN_FALLBACK:<grace end>`, audited `CUSTOM_PLAN_FALLBACK_SEATS_LOCKED` / `CUSTOM_PLAN_SEATS_REINSTATED`), oldest first up to the restored seats, never anyone locked for another reason; the pay link's 43-character secret stored only as its SHA-256, 410 `CUSTOM_PLAN_INVOICE_NOT_PAYABLE` "This invoice is no longer payable." once PAID or VOID, the public answer only the organisation, number, period and amount, Paystack's callback without the secret (`POST /api/custom-plan-invoices/pay/reconcile { reference }`), views `payable` instead of `payUrl`; the 3-day reminder with no invoice sent emails ADMIN_EMAIL with the CC once per period; release notes: check production for tiers with `maxEvents` 0 and their organisations first. 31 mutations all caught; full suite 2,615 passed, only the 2 known db-guard failures · Done (approved by Levy, merged into dev)
- 2026-12-25 · `2026-12-25-1022-ticket-22-quotes-frontend.md` · Ticket 22, custom plan quotes, Round 2 (frontend, `feat/ticket-22-quotes-frontend`, on the backend's Round 1, already on dev): the custom plan request form ticks features and asks limits from `GET /api/custom-tier-requests/options` (limits as number fields with "Your plan now: …", sizes in GB/MB as the tier editors; old requests still show), and Subscription lists what each request asked and "Your quotes"; the super admin's Plans ▸ Custom Plan Prices (a feature a month, a limit per unit with the unit shown, "per 100 SMS", "per 1 GB"; typed in rands, sent in cents; clearing removes a price) and Custom Plan Quotes: the builder from a request ("Price this", its ticks filled in) or an organisation's page (the calculator's lines, unpriced flagged "Unpriced: R0", the subtotal, a final price with a reason required while it differs, valid until 14 days ahead, sent as the end of that day in local time, "They'll see: R… a month"), the list filtered by state (and by request or organisation), a quote's view with its history and payments and Withdraw (asks first). Tenant admins only: `/billing/custom-plan/quotes/:id` (number, items, "R1,500.00 a month", valid until in local time, as the plan's end date, everywhere in the frontend; Accept and pay; Decline asks first; expired, withdrawn and declined show their state without buttons; a paid one "Paid on … Your plan runs to …"; `CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING` shows its message with Go to Subscription; the Back button from Paystack leaves nothing busy, with Continue to payment) and `/billing/custom-plan/callback` (reconcile; "Custom plan paid. Your plan runs to …" from `customTierEndsAt`, still confirming, or failed and cancelled with Try again back to the quote); event and vendor admins are sent away before any quote call. Billing history labels `CUSTOM_PLAN` "Custom plan". No VAT anywhere. 36 revert-and-fail mutations, all caught; full suite 3,958 passed, 0 failures; build and spec typecheck clean; real run against a local backend on dev's code with a test `.env` (no real keys; Paystack and Resend mocked): request, prices, quote, the email's link, accept, Back, cancel, mocked payment, the custom tier applied, billing history, withdraw, decline, expired and the renewing refusal; cleaned up; screenshots kept in `eventgenie-front/tmp/t22-shots` · Done (approved by Levy with valid until in local time, merged into dev)
- 2026-12-24 · `2026-12-24-2101-ticket-22-quotes.md` · Ticket 22, custom plan quotes and monthly invoices, Round 1 (backend, `feat/ticket-22-quotes`): a custom plan request takes the plan settings ticked and the limits wanted (`wantedFeatures`, `wantedLimits`; `GET /api/custom-tier-requests/options` from the one plan settings list, `plan-setting-catalogue.util.ts`; old requests load with none); a super admin price list (`CustomPlanPrice`: a feature a month, a limit per unit; unpriced R0 and flagged; audited `CUSTOM_PLAN_PRICES_CHANGED`); the calculator (line items, subtotal, a final price with a reason when it differs; limits not asked keep the organisation's current plan's values); quotes `EVL-Q-YYYY-NNNN` from a gap-free counter (`DocumentNumberCounter`, incremented inside the quote's transaction), with line items, the monthly price (plain ZAR, no VAT), the plan settings and a valid-until (14 days), emailed and shown to tenant admins; SENT, ACCEPTED, PAID, EXPIRED (lazy and hourly), WITHDRAWN (super admin, or replaced: one open quote per request, a partial unique index), DECLINED; accept (tenant admins of that organisation only; refused while a Paystack subscription will renew: 409 `CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING`, "Your subscription renews automatically. Cancel its renewal first, then accept this quote.") starts a once-off-style checkout for the first month (`CustomPlanQuotePayment`, webhook, reconcile and stale sweep idempotent); payment alone makes a new custom tier with the quote's settings for one South African calendar month, through a `CUSTOM_PLAN` fulfilment request (SMS held until replenished); a late payment is honoured and logged, one for a withdrawn or declined quote or a second one grants nothing (one "Refund needed" email to the admin addresses with the organisation, quote, amount and Paystack reference); a refund ends the tier; every change in the quote's history (`CustomPlanQuoteEvent`) and the admin audit log. The reconcile answer and the customer's quote give `customTierEndsAt` (null until applied; follows the organisation's end date). Round 3: a month's invoice payment extends the existing custom tier rather than creating a new one. Migration `20261224210000_ticket_22_quotes` (additive). 50 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,578 passed, only the 2 known db-guard failures (238 files), with a test `.env` holding no real keys · Done (approved by Levy, merged into dev)
- 2026-12-24 · `2026-12-24-1950-ticket-23-foundations-frontend.md` · Ticket 23, back office foundations, Round 2 (frontend, `feat/ticket-23-foundations-frontend`, on the backend's Round 1, already on dev): menus and screens follow the role rules. Event admins: Workspaces ▸ Vendors opens Discover vendors (two config entries by role, same plan lock); `vendor-space` (list, new, a vendor, edit, products) is tenant admins only, and `roleGuard`'s new per-role `roleRedirects` lands an event admin on Discover (a vendor admin still on their portal); who manages vendors is `core/models/vendor-access.ts` (`canManageVendors`, the backend's `requireVendorManagement`), and `VendorsService.loadOwnTenantSpaces(role)` asks nothing for anyone else (event admins lose the "Yours" badge; Discover hides "Back to Vendors" for them); Nearby by event unchanged for them. Vendor admins: their vendors, then the shared Team ▸ Calendar entry (`TEAM_NAV_ITEM`, `buildVendorAdminNavItems`; locked with the upgrade prompt off `eventCalendarEnabled`, hidden when not offered); the Calendar route lets them in; the page says "Your calendar is ready. Activities you're part of will show here.", without the status key; Nearby by event has its role check on a parent route, so no event call is made for them. `GET /api/subscriptions` only for tenant admins (it was a 403 on every load for event and vendor admins). 19 revert-and-fail mutations, 18 caught (one equivalent, explained); real run against a local backend on dev with a test `.env` (no real keys): each role's menu recorded, no refused call on load. At review (Levy): the shared upgrade prompt offers "Go to Subscription" to tenant admins only; event and vendor admins get "Ask your organisation's admin to upgrade your plan." with Close only (`ConfirmModal`'s new `showConfirm`); 8 more mutations, all caught; full suite 3,859 passed, 0 failures; build and both typechecks clean · Done (approved, merged into dev)
- 2026-12-24 · `2026-12-24-1848-ticket-23-foundations.md` · Ticket 23, back office foundations, Round 1 (backend, `feat/ticket-23-foundations`): event admins only discover vendors (Levy, 24 Dec): one guard, `requireVendorManagement` (super admins, tenant admins, vendor admins), applied once in `vendor.router.ts` straight after the four discovery routes (categories, browse, nearby with the Event Pass exception, a discover profile), refuses an event admin every management route with the standard 403 before any space is looked up: the organisation's own list, `/mine`, a space, its services, products, page and vendor admins, reads and writes, and a vendor picture's upload signature; every other role's answers unchanged (proved against dev's code). Vendor admins use the Calendar under the organisation's `eventCalendarEnabled`, with the same organisation, plan and range checks, and see no events for now (200 `[]`; the events list's scope would have shown them every event of the organisation); who sees what on the Calendar is decided by role in one file, `event-calendar-access.util.ts` (`requireCalendarRole`, `resolveCalendarScope`), ready for ticket 24. Nothing added to `/me` (the role and `planSettings.eventCalendarEnabled` suffice). Added after Levy's approval: vendor admins reach no event: `src/shared/utils/event-access.util.ts` (`EVENT_ACCESS_ROLES`: super admins, tenant admins, event admins) builds `requireEventAdmin` and `requireEventAdminHidden` and gives `resolveEventScope` a third layer (anyone else no events, `eventIds: []`); `GET /api/events` is an empty list for them, `GET /api/events/:id`, every event sub-route and nearby by event the standard 403 (the guest documents' routes keep their hidden 404); the api-keys test's typecheck error fixed. 30 new tests, 15 mutations and both whole reverts caught; db:check-drift passes; full suite 2,541 passed, only the 2 known db-guard failures (237 files), with a test `.env` holding no real keys · Done (approved by Levy, merged into dev)
- 2026-12-24 · `2026-12-24-1606-ticket-21-vendor-page-frontend.md` · Ticket 21, the vendor public page, Round 2 (frontend, `feat/ticket-21-vendor-page-frontend`, on the backend's Round 1, already on dev; with ticket 18 Round 3's API keys screen): the vendor's website at `/v/:name` (outside the shells, no sign-in; open to search engines while the vendor shows, `index,follow` with a canonical link to `https://www.e-velope.co.za/v/<current name>`, `noindex` while unavailable or failing; Levy, 24 Dec) reads `GET /public/v1/vendor-pages/:name` with the environment's publishable key (`publicApiKey` in each `environment*.ts`, sent as `X-Api-Key` with no session headers; empty: unavailable, nothing asked): an edge-to-edge hero (the cover loaded first, name, area), About, Services with hours and product gallery cards opening the shared lightbox, Contact (opted-in details only), Visit website, "Made with e-velope"; the tab title and description set; `{ redirectTo }` replaces the URL; a 404 shows only "This site is currently unavailable."; other refusals offer Try again. `app-vendor-page-settings` on the vendor's page and the portal (tenant admins and the vendor's own vendor admins, while `/me` has `vendorPublicPage`): the switch (disabled with See plans off the plan), the name with a debounced live check, Save name with the rename note, Copy link (`shareUrl`) and Open page, one reason when on but not showing, every code in the server's words. "Vendor public page" with its hint in both tier editors. Admin › System › API Keys: make a publishable key (name, exact origins one per line, 10,000 a minute by default), the full key shown once ("You won't see this again"), the list, Revoke after a confirmation. Each environment's key and origins in the changelog. Real run against a local backend on dev, cleaned up.
- 2026-12-24 · `2026-12-24-1235-ticket-21-vendor-page.md` · Ticket 21, the vendor public page, Round 1 (backend, `feat/ticket-21-vendor-page`): a plan setting `vendorPublicPage` (per standard and custom tier, on for Elevate, the organisation's own plan, on `/me` and `/api/config/plans` under `publicWebsite`); `VendorSpace.publicPageEnabled` and `pageSlug` (3 to 60 lowercase letters, digits and single hyphens, unique, reserved words refused, suggested from the name with -2, -3) and `VendorPageSlugHistory` (old names lead to the current one and no other space can take them), one advisory lock for names; `GET`/`PUT /api/vendors/:id/page` and `GET …/page/slug-check` for tenant admins, the space's vendor admins and super admins (switching on and renaming need the plan, 403 `VENDOR_PAGE_NOT_ON_PLAN`; audited `VENDOR_PAGE_UPDATED`); `GET /public/v1/vendor-pages/:slug` (every rule each read: switched on, `vendorPublicPage`, the discovery engine's new `PAGE` audience; the profile with the area only; `{ redirectTo }` for an old name; one 404 `VENDOR_PAGE_UNAVAILABLE` for every other case; ticket 18's 60-second caching); `go.e-velope.co.za/v/<name>` on the share host by `/e/`'s code (the vendor's name, description cut to about 160, cover, canonical current link, on to `<frontend>/v/<name>`; unavailable the default preview; cached 60 seconds; `/e/` unchanged); migration `20261224123500_ticket_21_vendor_page`; `docs/public-api.md`; 41 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,511 passed, only the 2 known db-guard failures (234 files), with a test `.env` holding no real keys · Done (approved by Levy, merged into dev)
- 2026-12-24 · `2026-12-24-1038-ticket-16-product-gallery-frontend.md` · Ticket 16, UI polish, Round 12 (frontend, `feat/ticket-16-product-gallery-frontend`, paired with backend `feat/ticket-16-product-gallery`; the two merge together): services have no picture (no upload in their dialog, none on any screen; cards show name, category, description and hours); each product has a gallery of up to 20. The product dialog's `app-product-gallery-editor` picks or drops several at once and sends them one at a time (the signature limiter), each with progress and Cancel; thumbnails in order, the first "Cover"; Move left/right (focus follows) and dragging; remove; "7 of 20", past 20 refused before anything is sent; a 429 stops the queue with Retry; unsaved uploads released on cancel, removal and close. The save sends `images` (the whole ordered `{ url, publicId }` list) only when the gallery changed, never `imageUrl`/`imagePublicId`; the four gallery codes in the server's words; 409 `VENDOR_MEDIA_CHANGED` offers "Reload pictures" (`GET …/products/:id`), keeping what was typed. Product cards (`app-product-cover`) show `coverImageUrl` or the default card with a count past one, and open `app-product-view` (the gallery grid; the shared lightbox, which now keeps Escape to itself) on the vendor page, the portal, the Discover profile and the super admin's products. Old single image fields stripped from services and products on read. Real run against the local backend with real uploads (cleaned up); the 10-per-5-minutes signature limit met there is raised to 60 for product pictures by backend 1127e05.
- 2026-12-24 · `2026-12-24-0949-ticket-16-product-gallery.md` · Ticket 16, UI polish, Round 11 (backend, `feat/ticket-16-product-gallery`, paired with the Round 12 frontend): a service takes no picture, a product has a gallery (Levy, 24 Dec). `ProductImage` (id, productId, url, publicId, position, createdAt; index on productId, position; migration `20261224100000_ticket_16_product_gallery` copies each product's single image to position 0 and retires every kept `VENDOR_SERVICE` file); services ignore image fields, answer without them, and their upload signature is a 422; products save `images`, the whole ordered list of `{ url, publicId }` (at most 20, else 422 `VENDOR_MEDIA_LIMIT`; kept rows kept, removed files retired, foreign uploads 422, the old single fields 422 `VENDOR_MEDIA_INVALID`, a gallery changed meanwhile 409 `VENDOR_MEDIA_CHANGED`) and answer with `images` (with `publicId` in management reads, `{ url, position }` in discovery and `/public/v1`) and `coverImageUrl`; the space image and `cardImageUrl` unchanged; retention rule 6 on galleries (`ProductImage` a documented hard-delete exception); `docs/public-api.md`; 21 revert-and-fail mutations caught, 1 equivalent; db:check-drift passes; full suite 2,461 passed, only the 2 known db-guard failures (229 files), with a test `.env` holding no real keys · Done, pushed, not merged (waits for the frontend); decisions await Levy
- 2026-12-24 · `2026-12-24-0047-ticket-16-vendor-portal-polish.md` · Ticket 16, UI polish, Round 10 (frontend, `feat/ticket-16-vendor-portal-polish`): the vendor admin's portal. Collapsed, the menu is an icon rail like the organisation's (no "My Vendors" heading; each vendor a 32px round avatar, its card image or else its first letter on the brand blue, named by tooltip and `aria-label`; the open one ringed; 44px entries); expanded and the phone drawer unchanged. `/vendor-portal` decides before rendering (`vendorChooserResolver`): one vendor goes straight to it (`RedirectCommand`, `replaceUrl`), none or several open the chooser with the list in hand; none reads "You haven't been given a vendor to manage yet. Ask your account admin." "Back to my vendors" only with several vendors, once the list is known (Retry and "Go to <vendor>" otherwise); only `/mine`, never the organisation's list; `loadAssignedSpaces` shares a request on its way. Role badge "Vendor Admin", title "My Vendors". Edit Vendor for a vendor admin at `/vendor-portal/:id/edit` (the organisation's form; `roleGuard` + `assignedVendorGuard`, their own `/mine` list; back, Cancel and saving to the portal page; "Discard your changes?" as on the tenant form); the backend refuses no field to them (read from the code). The super admin console says "Vendor Admin" too (`CONSOLE_ROLE_LABEL`, an organisation's user badges in words).
- 2026-12-23 · `2026-12-23-2348-ticket-16-service-hours-frontend.md` · Ticket 16, UI polish, Round 9 (frontend, `feat/ticket-16-service-hours-frontend`, on the backend's Round 8): the service dialog's free-text Operating days and hours replaced by an hours picker (seven day pills, a clock button per open day opening a modal with a two-handle slider 00:00 to 23:59 in 15-minute steps, "Open 24 hours" by default, "Same hours for all open days", "Clear hours"); the save sends `operatingSchedule` only when changed (a list, `[]` closed every day, null hours not set) and shows the 422 as the server words it; one shared summary (`app-service-hours`, "Mon–Fri 08h00–17h00 · Sat 08h00–13h00 · Sun closed", "Open 24 hours") on the vendor page, the Discover profile and the super admin's services ("Hours not set" for null except on the profile); a Vendors column on Users for vendor admins (`vendorSpaces`, archived marked as events are, "None assigned"); `operatingDays` and `operatingHours` gone from the frontend.
- 2026-12-23 · `2026-12-23-2250-ticket-18-public-reads.md` · Ticket 18, upcoming events and vendors on the public website, Round 2 (backend, `feat/ticket-18-public-reads`): `GET /public/v1/events` (Public, `showOnWebsite`, published with a day not yet ended, the organisation active, not internal, its own plan with `publicEventsOnWebsite`, a share token; q over name, description, venue and area, region over the area, unaccented, every word; with a location and no q by the nearest day not yet ended in the vendors' rings, soonest within, no-distance events last; otherwise soonest; public-safe items with `url`, `format`, `admission`, `days`, never the address, coordinates or online link), `GET /public/v1/vendors`, `/vendors/:id` and `/categories` (the discovery engine unchanged, `WEBSITE` audience, behind `vendors`); always paged (25, at most 100); coordinates rounded to 2 places before the search; a 60-second server cache plus `Cache-Control: public, max-age=60` and `Vary: X-Api-Key` (a change reaches the website within about 2 minutes); switching the website on makes the event's share token if none, with a backfill migration (`20261223230000_ticket_18_share_token_backfill`, the app's 256-bit hex format); `docs/public-api.md` · Done (merged into dev)
- 2026-12-23 · `2026-12-23-2238-ticket-16-service-hours.md` · Ticket 16, UI polish, Round 8 (backend, `feat/ticket-16-service-hours`): a vendor service's hours as one field, `VendorService.operatingSchedule` (jsonb, nullable; migration `20261223223000_ticket_16_service_hours`), a list of `{ day, open, close }` (a day not listed is closed, `[]` closed every day, 00:00 to 23:59 all day, null not set); checked on create and edit (at most 7, each day once, `MONDAY` to `SUNDAY`; `HH:MM` 00:00 to 23:59, open before close, so no past-midnight hours) and saved sorted Monday to Sunday, else 422 `VENDOR_SCHEDULE_INVALID`; null clears, left out keeps; the old `operatingDays`/`operatingHours` not converted, ignored when sent and out of every response (tenant, discovery and profile, super admin), columns kept for the clean-up; `GET /api/users` rows add `vendorSpaces: [{ id, name, isArchived }]` for `EVENT_VENDOR` (the organisation's own spaces, oldest link first; `[]` for other roles); 19 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,350 passed, only the 2 known db-guard failures (220 files), with a test `.env` holding no real keys · Done, decisions confirmed by Levy; merged into dev
- 2026-12-23 · `2026-12-23-2035-ticket-18-foundations.md` · Ticket 18, upcoming events and vendors on the public website, Round 1 (backend, `feat/ticket-18-foundations`): API keys (`ApiKey` table, publishable only, SHA-256 stored with a 14-character prefix, exact allowed origins within CORS's own list; super admin create (key shown once), list, change (name, `rateLimitPerMinute`) and revoke at `/api/admin/api-keys`, audited `API_KEY_CREATED`, `API_KEY_UPDATED` and `API_KEY_REVOKED`); `publicApiGuard` for `/public/v1` (`X-Api-Key`, Origin required and checked, 60 a minute per caller and the key's own `rateLimitPerMinute` (default 10,000, Levy), last use at most once a minute), `GET /public/v1/ping` only; plan settings `publicEventsOnWebsite` (Celebrate and Elevate; with no row, not Free or Spark) and `publicVendorListing` (Elevate), the organisation's own (never a pass or grant), on `/me` and `/api/config/plans`; `PUT /api/events/:id/visibility` (Edit event's own code) and `PUT /api/events/:id/website` (`Event.showOnWebsite`, on only while Public and on the plan, cleared whenever an event goes Private); the dashboard's `vendors.onWebsite` from the discovery engine's `WEBSITE` audience; the `publicWebsite` flag (production lists it in `FEATURES_DISABLED` until ticket 18 launches) · Done (merged into dev) · Ticket 16, UI polish, Round 7 (frontend D, `feat/ticket-16-ui-polish-frontend-d`, on the backend's Round 6 discovery engine, already on dev): the sidebar group "Workspaces" with "Events" and "Vendors", and every reader-facing "vendor space(s)" now "vendor(s)", super admin and plan limits included ("Max vendors"; URLs, API fields and code names unchanged); the vendor-level category gone from the form, models and badges, the service form's categories from `GET /api/vendors/categories`; Discover on `/browse`: `q`, category toggle chips, "Use my location" (only `near=me` in the address, never the point) or, declined or unavailable, a region box, never both; nearest first under ring headings ("Within 10 km" … "Further away") with each distance, by name without a location; "Load more" (25); the organisation's own vendors shown with "Yours" (Levy, 23 Dec); the event's Nearby the same from the venue, `radius=50` with "Show further away", no radius dropdown; the profile from Discover always asks `/discover/:id` with the searcher's location (same distance), from Nearby shows what the search had (Event Pass exception), a 404 the shared not-found page; the super admin dashboard's Vendors card (links to `/admin/vendors?state=…`) and Guests by event state (plain numbers); the service dialogs' missing field styles fixed; 75 revert-and-fail mutations caught, 1 equivalent; a real run against a local backend on dev; full suite 3,631 passed, 0 failed · Done, not committed
- 2026-12-23 · `2026-12-23-2027-ticket-16-ui-polish-frontend-d.md` · Ticket 16, UI polish, Round 7 (frontend D, `feat/ticket-16-ui-polish-frontend-d`, on the backend's Round 6 discovery engine, already on dev): the sidebar group "Workspaces" with "Events" and "Vendors", and every reader-facing "vendor space(s)" now "vendor(s)", super admin and plan limits included ("Max vendors"; URLs, API fields and code names unchanged); the vendor-level category gone from the form, models and badges, the service form's categories from `GET /api/vendors/categories`; Discover on `/browse`: `q`, category toggle chips, "Use my location" (only `near=me` in the address, never the point) or, declined or unavailable, a region box, never both; nearest first under ring headings ("Within 10 km" … "Further away") with each distance, by name without a location; "Load more" (25); the organisation's own vendors shown with "Yours" (Levy, 23 Dec); the event's Nearby the same from the venue, `radius=50` with "Show further away", no radius dropdown; the profile from Discover always asks `/discover/:id` with the searcher's location (same distance), from Nearby shows what the search had (Event Pass exception), a 404 the shared not-found page; the super admin dashboard's Vendors card (links to `/admin/vendors?state=…`) and Guests by event state (plain numbers); the service dialogs' missing field styles fixed; 75 revert-and-fail mutations caught, 1 equivalent; a real run against a local backend on dev; full suite 3,631 passed, 0 failed · Done, not committed
- 2026-12-23 · `2026-12-23-1633-ticket-16-discovery-engine.md` · Ticket 16, UI polish, Round 6 (backend, `feat/ticket-16-discovery-engine`): one vendor discovery engine (`vendor-discovery.ts`, plain inputs and outputs for ticket 18) behind Browse, Nearby (coordinates or an event, the Event Pass exception kept) and `discover/:id`; inputs q (name, description, live service names; case and accent-insensitive via `unaccent`, migration `20261223120000_ticket_16_discovery_unaccent`), category (on services only: a space with a non-archived service in it; a space-level category stays ignored), coordinates or region (the area's words), radius (a hard cap, at most 200 km; none: every ring) and page/pageSize (`data` stays the array, sibling `page: { page, pageSize, total }`); nearest first with `distanceKm` and `ringKm` (10/30/50/100/null), else by name; findable = listed, not archived, its organisation not suspended or archived and on a plan with the marketplace (new, Levy: a behaviour change), platform-level spaces found, vendors feature on; service category checked on create and edit (422); `GET /api/vendors/categories`; `GET /api/admin/stats` adds `guests.byEventState` (the events list's rule; plus-ones in, archived guests out) and `vendors` (listed, hidden, archived, total; the vendors list's rule); 39 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,307 passed, only the 2 known db-guard failures, with a test `.env` holding no real keys · Done, decisions confirmed by Levy; merged into dev

- 2026-12-22 · `2026-12-22-2130-ticket-16-ui-polish-frontend-c.md` · Ticket 16, UI polish, Round 5 (frontend C, `feat/ticket-16-ui-polish-frontend-c`, paired with the backend's `feat/ticket-16-single-image-fields`, the two merging together): one image per vendor space, service and product (`imageUrl` and `imagePublicId`, sent together: both strings set or replace it, both null remove it, both left out keep it; nothing sends or reads `imageUrls`/`imagePublicIds`, normalised in one place, `singleImage()`); "Create Vendor" and "Edit Vendor" (header, empty state, form, detail, route titles; shared labels), the phone header on one row with Discover vendors left; Discover cards (Browse, Nearby) only the card picture, name, location and the description clamped to 3 lines; every vendor, service and product image in the tenant detail and the public profile (which now shows the cover and service images too) opens the shared media lightbox, whole and fitted, named after the item, closing on Esc, the close button or a tap outside, with focus trapped and returned (for the Memory Hub too); a shared "Visit website" link (http and https only, a new tab, `rel="noopener noreferrer"`, nothing shown otherwise) on the tenant detail, the public profile while the server sends it, and the super admin vendor list; the toggle's off track `--eg-line-strong` (4.7:1), locked sidebar entries at full contrast with a padlock and no opacity, the admin console's name and organisation links 44px; 49 revert-and-fail mutations all caught; a real image create, replace and remove of each against the backend branch passed; full suite 3,582 passed, 0 failed · Done, not committed; decisions await Levy
- 2026-12-22 · `2026-12-22-2004-ticket-16-single-image-fields.md` · Ticket 16, UI polish, Round 4 (backend, `feat/ticket-16-single-image-fields`): one image per vendor space, service and product (Levy), in nullable `imageUrl` and `imagePublicId` as event covers; migration `20261222200000_ticket_16_single_image_fields` adds them, fills them from each list's first item (the public id only when the lists pair up) and retires every other image's StoredFile as a removed image's (DELETE_REQUESTED, the worker deletes; only that kind, organisation and space's, still kept, and no record's image); the old `imageUrls`/`imagePublicIds` columns stay, omitted from every vendor query, dropped later with `maxGuestsPerEvent` and the priority columns; saves take `imageUrl` and `imagePublicId` together (both null removes, the old file retired), the old lists are a 422 `VENDOR_MEDIA_INVALID`; responses and the public listing carry `imageUrl`, `cardImageUrl` uses it; `VENDOR_MEDIA_MAX_IMAGES`/`VENDOR_MEDIA_TOO_MANY` gone; the super admin's list gains `website` (the public listing keeps the `showWebsite` switch); local DB has no vendor rows, the audit SQL for dev and production is in the changelog; 21 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,290 passed, only the 2 known db-guard failures · Done, decisions confirmed by Levy; pushed, merges into dev with the Round 5 frontend; dev/production counts await Levy
- 2026-12-22 · `2026-12-22-1942-ticket-16-ui-polish-frontend-b.md` · Ticket 16, UI polish, Round 3 (frontend B, `feat/ticket-16-ui-polish-frontend-b`): the super admin's Vendors (directly below Events in the admin menu; `/admin/vendors` from `GET /api/admin/vendors` like the events console: the state pill, Active by default and always sent, search, paged, each row's picture, organisation and state; Restore on archived spaces confirms first and is disabled with `restoreRefusal` before it is clicked, checked once per organisation; View services and View products, archived ones included, last); the old restore requests page, its menu entry, the shell's pending count and the tier editors' priority switch removed (the old addresses redirect to Vendors); the toggle and the upload's Replace and Remove 44px, "Back to Vendors" border `--eg-line-strong`; locked sidebar entries are buttons that open the upgrade prompt where the person is; archived events say "Archived. Contact support to restore it." with the support address (shared with vendor spaces); "Edit your feedback" 44px ("← Back to Events" already was); creating an event asks "Discard your changes?" about anything since the draft was last saved; "Skip to content" readable (18:1) and 44px; menu rows 44px in the drawer; the drawer closes as a navigation starts, so a leave question shows over the page; 45 revert-and-fail mutations all caught; full suite 3,550 passed, 0 failed · Done, decisions confirmed by Levy; merged into dev
- 2026-12-22 · `2026-12-22-1044-ticket-16-ui-polish-frontend-a.md` · Ticket 16, UI polish, Round 2 (frontend A, `feat/ticket-16-ui-polish-frontend-a`): events and Vendor Space look, feel and behave the same; every event card and vendor space card shows `cardImageUrl` through the shared `app-card-picture` (the archived event card's picture made a component: 16:9, cover, lazy, sized for a card; null or a failed picture shows the e-velope default card: blue, the logo, "Make it Memorable", e-velope.co.za); a shared `app-filter-pill` replaces the Active/Archived tabs (events: Active, Draft, Published, Completed, Cancelled, Archived, All; Vendor Space: Active, Listed, Hidden, Archived, All; kept in `?state=`, the old `?view=archived` still opens Archived); Discover vendors moved into Vendor Space (`/vendor-space/discover`, a "Discover vendors" button on Vendors, the sidebar entry gone, the old addresses redirect keeping ids, the plan guard and Nearby's Event Pass exception unchanged); restore requests and every tenant-side Priority badge removed (an archived space says "Archived. Contact support to restore it." with admin@e-velope.co.za); vendor prices and coordinates read as numbers; Vendor Space's header, loading, error, empty, cards, archive dialog, toast, 404, back links and leave check brought in line with events; the super admin's restore requests page and tier switches left for the super admin round; event space inconsistencies reported, not changed · Done, decisions confirmed by Levy; merged into dev
- 2026-12-22 · `2026-12-22-0700-ticket-16-ui-polish-backend.md` · Ticket 16, UI polish, Round 1 (backend, `feat/ticket-16-ui-polish-backend`): vendor spaces behave like events (Levy, 22 Dec); the vendor restore request gone (its three tenant routes, rate limit, both emails, the super admin's request pages and pending count; the `VendorRestoreRequest` table and the two old audit names kept, nothing reads them): archiving or restoring emails nobody, the organisation asks support and a super admin restores (`POST /api/admin/vendors/:id/reactivate`, held to the plan under the vendor-space lock, one `VENDOR_SPACE_RESTORED` with the name and the count before); the super admin's `GET /api/admin/vendors` (every space, archived ones included, `state` ACTIVE, LISTED, HIDDEN, ARCHIVED or ALL, search, organisation, paged), `/:id` (coordinates and prices now numbers, `canRestore` and `restoreRefusal`), `/:id/services` and `/:id/services/:serviceId/products` (archived ones included), super admin only; vendor priority placement removed from the settings, `planSettings`, ranking (nearest first, browse by name) and every response (`isPriority` gone; its columns stay, dropped later like `maxGuestsPerEvent`); `GET /api/events?state=ACTIVE|DRAFT|PUBLISHED|COMPLETED|CANCELLED|ARCHIVED|ALL` (the console's rule, shared) and `GET /api/vendors?state=ACTIVE|LISTED|HIDDEN|ARCHIVED|ALL`, ACTIVE by default, the older flags kept; each event's `cardImageUrl`/`cardImageSource` (cover, else the design's card, else null) and each space's `state` and `cardImageUrl` (its first image, else null); no migration; 29 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,285 passed, only the 2 known db-guard failures · Done, not committed; decisions await Levy
- 2026-12-21 · `2026-12-21-2335-hotfix-checkout-back-button.md` · Production hotfix (frontend, `hotfix/checkout-back-button` from main): the browser's Back from Paystack no longer leaves Subscriptions stuck with the plans hidden (the page came back from the back/forward cache with its confirm dialog open, the once-off's busy, and a waiting checkout shown as a spinner for 30 minutes); audit of backend main: subscribe, credits and once-off record a pending checkout (same choice reuses its link, another is 409 PAYMENT_ALREADY_PENDING for 30 minutes), no cancel endpoint but verify and the reconcile end an abandoned checkout, so nobody waits for the sweep and no backend change; on a restore (`pageshow` persisted) or a full load by Back every busy state and dialog resets and the state is read again; a checkout still pending shows one note, "Continue to payment" (its own link) and "Cancel and choose again" (verify or the reconcile; if Paystack still holds it, says when another choice is allowed), scrolled into view; double clicks start one checkout; Update Card, guest tickets' Pay and the order page recover too; checked at 390px in real Chrome with and without the cache; 31 new tests, 13 revert-and-fail mutations all caught; full suite 3,447 passed, 0 failed · Done, merged into main and dev; ready for Levy to deploy
- 2026-12-21 · `2026-12-21-1439-credits-ui-polish.md` · Credits UI polish after Ticket 14 (frontend, `fix/credits-ui-polish`, from Levy's testing on dev): the "Credits: …" pill gone from the menu and the top bar on every screen size (the component and its specs deleted; the balance stays on Subscriptions & Billing); fulfilment statuses are the number followed by a small dot instead of a "300 PROCESSING" tag, via a new shared `app-status-dot` (no tooltip component existed: hover, keyboard focus and tap show its word, which is also its accessible name; 44px tap area, focus outline; the dot goes under a word only in a cell too narrow for both): yellow Processing on Subscriptions, the calculator's "Your credits" and "After this purchase", the credits callback ("75 SMS credits (1 000 ●)"), refusals and the send-blocked modal; the super admin's request lists show the dot after the SMS figure, "Fulfilled" renamed "Replenished" (green), Auto-approved neutral and Cancelled muted dots, the dashboard's "3 ●" beside its link; the "being set up" sentence kept; Processing and Next refill no longer collide; checked at 360, 390 and 1280px (no sideways scrolling, no console errors); 12 new tests, 15 revert-and-fail mutations all caught; full suite 3,416 passed, 0 failed · Done, decisions confirmed by Levy (21 Dec), merged into dev
- 2026-12-21 · `2026-12-21-1340-ticket-14-terms-wording.md` · Ticket 14, Plans and subscriptions, Terms of Service pricing wording (frontend, `fix/terms-pricing-wording`): only what ticket 14 made wrong; §3 Paystack takes plans, once-offs and extra credits, a sentence each on extra credits (SMS, email, reminder rounds, announcements) and once-offs (a paid plan's limits for 30 days, one payment); §4 Event Passes no longer sold, one already bought still lasting until 30 days after its event (as `resolveEventPassExpiry` does; the brief said until the event ends, flagged), the per-pass guest numbers removed; §5 plan SMS and other credits refill monthly from the subscription's start, yearly plans too, unused plan credits not carried over, bought credits carried over until used; ticket sales, ticket refunds and POPIA untouched; "Last updated" 21 December 2026 with `TERMS_VERSION` kept at 2026-12-01, no re-acceptance (Levy); 1 new test, 4 updated, revert-and-fail caught by 5; full suite 3,413 passed, 0 failed · Done, decisions confirmed by Levy (21 Dec), merged into dev
- 2026-12-21 · `2026-12-21-1034-ticket-14-round-9b-end-now.md` · Ticket 14, Plans and subscriptions, Round 9b (`feat/ticket-14-round-9b-end-now`): `prisma/release-ticket-14.ts --end-now <ids|all-subscribed>` ends subscriptions at once on our side through the refund's shared end-now path (`end-subscription-now.ts`: Free, PROCESSING plan holds cancelled, a `SUBSCRIPTION_TIER_CHANGED` ledger row with reason `RELEASE_ENDED`), with no refund and no Paystack call, then `settleOnFree` and the seat rule, audited `RELEASE_SUBSCRIPTION_ENDED` with the billing state before; Levy's rule (21 Dec): organisations on a current custom tier and the internal organisation are never touched (not ended even if named, not moved to Free, never paused; the dry run says "custom tier, unchanged"), everyone else the same, Ndofire's special case removed; a named excluded or unsubscribed id is skipped with its reason, an unknown id refused; a WARNING to disable it in the Paystack dashboard first where our records show it still active; dry run unless `--apply --actor`, refuses pauses unless `--allow-pause`; `docs/release/ticket-14.md` (disable in Paystack, dry run, `--end-now` plus `--apply`; custom tiers first); no migration; 9 script tests (replacing 5) plus the refund's ledger row, 26 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,271 passed, only the 2 known db-guard failures · Done, merged into dev
- 2026-12-20 · `2026-12-20-1335-ticket-14-round-8-frontend.md` · Ticket 14, Plans and subscriptions, Round 8 (frontend, `feat/ticket-14-round-8-frontend`): once-offs replace Event Passes and SMS bundles; Subscriptions' "Once-off" section from `GET /api/once-offs` (each tier's price, "30 days of [tier]", the backend's refusal with Buy off; Buy asks `POST /api/once-offs/quote` first and shows the dates, new/extend/replace and the quote's notice as sent, then the checkout and Paystack; 409 pending names the once-off, 409 not an upgrade or custom tier read the options again; only `canBuy` sees Buy, others "Ask your account admin"; shown only with payments on); `/billing/once-off/callback` (reconcile, the plan read again, "You're on Elevate until …", the Round 7b SMS sentence); "[Tier] once-off until [date]" in the Current plan card while `onceOff.inForce` (from `/api/subscriptions`, else `/api/tenants/me`); tier gating already followed `planSettings` (now tested with a once-off); every place selling passes or bundles removed (the pass purchase page and SMS bundle modal, EventPassGate in Manage Event and the wizard, now the shell's prompt mentioning once-offs; the pass panel read-only; `/events/:id/pass/purchase` redirects to `/subscription#once-off`; the old callbacks kept, their cancelled action "See once-offs"); 410 `EVENT_PASS_RETIRED` / `SMS_BUNDLE_RETIRED` as a plain message pointing to once-offs with a "See once-offs" link; the pricing page's once-off cards from `onceOffPriceCents` / `onceOffDays` in place of the pass tiers; the super admin Event Passes page read-only with a retired note (the editor removed); labels for the `ONCE_OFF` fulfilment kind, the once-off ledger and `NOT_GRANTED`; the terms page untouched; then (backend Round 9) the calculator's "After this purchase" shows `after.sms.processingAfter` as the yellow Processing count and `availableAfter` as sent; 46 new tests, 43 revert-and-fail mutations all caught; full suite 3,412 passed, 0 failed · Done, decisions confirmed by Levy (21 Dec), merged into dev
- 2026-12-20 · `2026-12-20-1150-ticket-14-round-9-release.md` · Ticket 14, Plans and subscriptions, Round 9 (release preparation, `feat/ticket-14-round-9-release`): a send short only of SMS still being set up says "Your SMS credits are being set up and will be ready soon." (never buy more, fewer guests or how; same code as before); the purchase quote's `after.sms` keeps SMS being bought out of `boughtAfter`/`availableAfter` and adds `processingNow`/`processingAfter`; the release switches audited, both already global flags (paid ticket sales `ticketing`, vendor space, discovery and listing `vendors`; `FEATURES_DISABLED=…,vendors,ticketing` on production, confirmed by `GET /api/config/features`), no new flag; `prisma/release-ticket-14.ts` (dry run by default; `--apply --actor <super admin>`; refuses while anyone would be paused unless `--allow-pause`; organisations on a non-Free tier with no paid subscription move to Free via `settleOnFree`, audited `RELEASE_MOVED_TO_FREE`; Ndofire Silent Moves, the internal organisation and paid ones never moved); `docs/release/ticket-14.md` (env vars, super admin settings, switches, the 20 migrations in order, `db:status`, rollback); no migration; 18 new tests, 24 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,267 passed, only the 2 known db-guard failures · Done, choices confirmed by Levy (21 Dec), merged into dev
- 2026-12-17 · `2026-12-17-1700-ticket-14-round-8-once-offs.md` · Ticket 14, Plans and subscriptions, Round 8 (Part D, once-offs replace Event Passes, `feat/ticket-14-round-8-once-offs`): a standard tier's full limits for 30 days as a one-time Paystack payment (Spark R299, Celebrate R599, Elevate R1,099, `ONCE_OFF_PRICES_CENTS`), the organisation's own (`/api/once-offs`: overview, quote, purchase, reconcile; tenant admins and the creator); the plan is the higher of the subscription and the once-off, custom tiers first; one at a time (same tier extends 30 days from its end, higher replaces from now without refund, lower or not above the subscription 409 `ONCE_OFF_NOT_AN_UPGRADE`, custom tier 409 `ONCE_OFF_ON_CUSTOM_TIER`), decided again at payment under the organisation's lock; credit periods are 30-day blocks from the purchase, the plan's own anchor after; a `ONCE_OFF` fulfilment request with the plan SMS held; the hourly job ends it and applies the seat drop, and any unprompted seat drop emails the creator once; refunds take away its remaining days and cancel its request; new Event Passes 410 `EVENT_PASS_RETIRED` and SMS bundles 410 `SMS_BUNDLE_RETIRED`, active passes keep working; `GET /api/config/plans` adds `onceOffPriceCents`; one additive migration; 29 new tests, 26 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,249 passed, only the 2 known db-guard failures · Done, choices confirmed by Levy (20 Dec), merged into dev
- 2026-12-17 · `2026-12-17-1655-ticket-14-round-7b-frontend.md` · Ticket 14, Plans and subscriptions, Round 7b (frontend, `feat/ticket-14-round-7b-frontend`): SMS being set up shows as a yellow "Processing" wherever the SMS balance shows (the top bar's credits, Subscriptions, the calculator's balance and "After this purchase", the payment callback), with `planOnHold` the plan's SMS too (Remaining reads Processing, an unlimited plan stays Unlimited), and only the brief's sentence ("Your SMS credits are being set up. This usually takes a few hours."), never why; a shortage with `processing: true` keeps the server's message as it is, shows Processing in place of "Buy more credits" for that SMS (refusal actions, the refused send's dialog, the quote before a send), anything else short still offered; the super admin organisation page's "Credit and plan requests" (newest first, status filter; Processing yellow, Fulfilled green, Auto-approved neutral, Cancelled muted; what was bought, SMS, amount, payment reference, dates, who fulfilled and their note) with "Mark as replenished" on Processing ones (confirm, optional note up to 1,000, `alreadyFulfilled` quiet, 409 read again with the server's message, the audit log refreshed and labelled "Marked SMS as replenished"); the dashboard's yellow "N processing" from `fulfilment.processing`, only above 0, to the new `/admin/fulfilment-requests` (every Processing request, each linking to its organisation, with the same action; in the admin menu under Plans); the 1280px top bar's role badge kept clear of the credits pill, a long email cut with "…" and its full address as its title; 43 new tests, 36 revert-and-fail mutations all caught; full suite 3,397 passed, 0 failed · Done, not committed
- 2026-12-17 · `2026-12-17-1014-ticket-14-round-7-frontend.md` · Ticket 14, Plans and subscriptions, Round 7 (frontend, `feat/ticket-14-round-7-frontend`): the credits calculator at `/credits`, reached from Subscriptions and every "Buy more credits": SMS, email, reminder rounds and announcement packs of 5 (each with its guests) in any mix, a live preview from `GET /api/config/credit-prices` and the server's numbers from the debounced `POST /api/credits/purchase/quote` (line totals, the volume price, unmet minimums in its words, the total and the R20 note, "After this purchase you'll have"), Buy to Paystack with 409 `PAYMENT_ALREADY_PENDING` (continue that checkout) and the 422 codes, and `/billing/credits/callback` (reconcile, then the new balance); every refusal's "Buy more credits" pre-fills what is missing, guests from the shortage's `reach`; the guests start at `largestPendingGuests` / `largestEventGuests`; buying follows `canBuyCredits` only (Levy, 17 Dec), anyone else sees the balance and "Ask your account admin"; each plan card's credits a month in a smaller card with "Add more credits", bought rounds and announcements by guest size, the refill note; billing history labels `CREDITS`; the super admin Credit Prices editor (only changes sent, in cents); the pricing page's numbers from `GET /api/config/plans` (Round 7c contract checked against backend dev at c0288e1); the Event Pass Guests row gone (`guestCap` dropped in Round 7); terms of service left as is (Levy); 58 new tests, 25 revert-and-fail mutations all caught; full suite 3,354 passed, 0 failed · Done, not committed
- 2026-12-17 · `2026-12-17-0911-ticket-14-round-7b-sms-fulfilment.md` · Ticket 14, Plans and subscriptions, Round 7b (SMS fulfilment requests, plus ticket 17 / EG-72 admin emails CC, `feat/ticket-14-round-7b-sms-fulfilment`): a `FulfilmentRequest` for every successful credit purchase and every plan subscribe or upgrade (none for renewals or downgrades; never deleted; organisation, buyer, items, amount, payment reference, status, timestamps, who fulfilled), idempotent per purchase or subscription; no SMS is `AUTO_APPROVED`, credited at once; SMS is `PROCESSING`: bought SMS lots held (`MessageCreditLot.held`, shown as `processing`, not usable), on a subscribe or upgrade that period's plan SMS held (`planOnHold`; bought SMS already owned stays usable, later periods not held), everything else released at once; `POST /api/admin/fulfilment-requests/:id/mark-replenished` (super admin, optional note, row-locked, idempotent, audited `FULFILMENT_REQUEST_FULFILLED`, 409 `FULFILMENT_NOT_PROCESSING`), an organisation's requests (newest first, status filter) and all `PROCESSING` with a count (also on `GET /api/admin/stats` as `fulfilment.processing`); a refund or lost chargeback of a `PROCESSING` request cancels it and removes the held SMS; every request emails Levy (organisation, what was bought, amount, status, link to `/admin/tenants/:id`), no credits used; `GET /api/credits` SMS gains `processing` and `planOnHold`, shortages `processing`; every admin email to `ADMIN_EMAIL` with `ADMIN_CC_EMAILS` in CC (no hard-coded admin address, malformed CC logged and skipped at start-up, `PAYMENTS_ALERT_EMAIL` as the fallback), the email engine gains `cc`, `.env.example` added; one additive migration; 22 new tests, 30 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,211 passed, only the 2 known db-guard failures · Done, not committed
- 2026-12-17 · `2026-12-17-0859-ticket-14-round-7c-reads.md` · Ticket 14, Plans and subscriptions, Round 7c (three reads for the Round 7 frontend, `feat/ticket-14-round-7c-reads`): `GET /api/config/plans` gives each standard plan's `maxSmsPerMonth`, `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod`, `maxSeats` and `maxEvents` (null unlimited; same 300 s cache, no custom tiers); `GET /api/credits` adds `canBuyCredits` (one shared check, `canBuyCredits` in `credit-buyer.util.ts`, which the purchase routes now refuse with) and `largestPendingGuests` / `largestEventGuests` (counting queries over active events: published, not archived, not finished; Event Pass and granted events included; plus-ones, archived guests and registrations awaiting approval never counted; 0 with none); no migration; 9 new tests, 18 revert-and-fail mutations all caught; full suite 2,198 passed, only the 2 known db-guard failures · Done, choices confirmed by Levy (17 Dec), merged into dev
- 2026-12-17 · `2026-12-17-0825-ticket-14-round-7-bought-credits.md` · Ticket 14, Plans and subscriptions, Round 7 (Part E, buying extra credits, `feat/ticket-14-round-7-bought-credits`): SMS, email, reminder rounds (per guest reached) and announcement packs (5, per guest per announcement) bought in any mix from one calculator, every price, the SMS volume price (every SMS in an order of 1,000 or more) and every minimum (25 SMS, 50 emails, R10 of rounds, R15 of packs, R20 a purchase) a super admin setting (`CreditPriceSettings`, audited `CREDIT_PRICES_CHANGED`; `GET /api/config/credit-prices` public and cached), Part E's numbers the defaults; `POST /api/credits/purchase/quote` (lines, total, unmet minimums, "after this purchase") and `POST /api/credits/purchase` (priced again from the settings, minimums refused, the SMS top-up's Paystack pattern scoped to the organisation, `CreditPurchase`), tenant admins and the creator only (403 `CREDITS_PURCHASE_FORBIDDEN`); bought credits are lots (`MessageCreditLot`, every BOUGHT use names its `lotId`), granted once by the webhook with billing history, rolling over and surviving plan changes, used after the plan's; a bought round or announcement covers up to its own guest count (the smallest that fits, then the oldest; `shortage.guests` when none is big enough); a full refund or lost chargeback removes only the unused, the used recorded and Levy alerted, never negative; `maxGuestsPerEvent` neither returned nor accepted (tier settings, custom tiers, `/api/tenants/me`, an event's plan, `tenantLimit`, the Event Pass settings' `guestCap`), the columns kept; yearly plans already refilled monthly (a test added); one additive migration; 29 new tests, 25 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,189 passed, only the 2 known db-guard failures · Done, not committed
- 2026-12-16 · `2026-12-16-2016-ticket-14-round-6-frontend.md` · Ticket 14, Plans and subscriptions, Round 6 (frontend, `feat/ticket-14-round-6-frontend`): reminder rounds and announcements on Subscriptions and in the credits indicator (allowance, used, remaining, bought, refill, "Unlimited"); the `REMIND` quote before a manual reminder ("This uses 1 reminder round (N left)" plus SMS credits; no round for texts only or nobody) and `POST /api/events/:eventId/announcements/credit-quote` before an announcement ("This uses 1 announcement (N left)"); scheduling off with the upgrade message when the plan has no rounds, and the `NO_REMINDER_ROUNDS` / `REMINDER_ROUNDS_NOT_IN_PLAN` skips in plain words with "Buy more credits" or "See plans"; credit refusals read each shortage's `type` ("this needs 1 reminder round"), the monthly SMS wording gone; skipped registration emails: the note on Subscriptions linking the public events that owe them (each probed, Levy, 16 Dec), and on the event the list (no-email guests shown, not selectable), quote, send all or selected, retry for `failed`, 409 and 422 handled; approvals out of email credits go through with a warning; "Max guests / event" removed from both tier editors (not sent), the plan summary, pricing, the Event Pass and pass purchase (no guest question or preselection, Levy, 16 Dec) and the custom plan request (Levy, 16 Dec), 5,000 cap kept; credits hints for rounds and announcements; about 60 new tests, 22 revert-and-fail mutations all caught; full suite 3,296 passed, 0 failed · Done, not committed
- 2026-12-16 · `2026-12-16-1725-ticket-14-round-6-reminders-announcements.md` · Ticket 14, Plans and subscriptions, Round 6 (Part C, reminder rounds and announcements per billing period, `feat/ticket-14-round-6-reminders-announcements`): a reminder (manual or scheduled) that queues any email uses one reminder round however many guests, its texts one SMS credit each and no round; an organiser announcement uses one announcement; neither uses email credits; `reminderRoundsPerPeriod` and `announcementsPerPeriod` from the organisation's plan per credit period with no carry-over, through the Round 5 service and ledger (additive: nullable `MessageCreditUse.creditType` with enum `MessageCreditType`, filled from `channel`; `emailSendId`, `announcementId`); reserved in the send's transaction under the credit lock, a round and its texts all or nothing; empty unlimited, 0 `CREDITS_NOT_IN_PLAN`, none left `CREDITS_INSUFFICIENT` (shortages gain `type`); a reminder none of whose emails went, and an announcement none of whose emails went, give their use back, rejected texts their SMS credits; the cancellation email and the daily limits unchanged; a scheduled reminder with no round left is SKIPPED (`NO_REMINDER_ROUNDS`, `REMINDER_ROUNDS_NOT_IN_PLAN`) and the organiser emailed, scheduling refused with none in the plan; the monthly SMS quota removed (the pass bundle stays); `GET /api/credits` adds `reminderRounds` and `announcements`, quotes `action: 'REMIND'` and `POST .../announcements/credit-quote`; the organisation and plan read before any lock (a pool-starvation timeout under concurrent sends, Round 5's queue included); no plan setting changed (Levy, 16 Dec, decisions recorded); one additive migration; 33 new tests, 26 revert-and-fail mutations all caught; db:check-drift passes; full suite 2,160 passed, only the 2 known db-guard failures · Done, not committed
- 2026-12-16 · `2026-12-16-1659-ticket-14-round-5-credits-frontend.md` · Ticket 14, Plans and subscriptions, Round 5 (frontend, `feat/ticket-14-round-5-credits-frontend`): invitation credits in the screens; the balance from `GET /api/credits` on Subscriptions (plan allowance, used, remaining, bought, next refill; "Unlimited") and a credits indicator in the app shell (tenant admins; in the drawer on phones); `POST /api/events/:eventId/invites/credit-quote` before a bulk send and a resend (which now asks first), "This uses N email credits and N SMS credits. You have X and Y." beside Send, Send disabled with what is missing and "Buy more credits" (to Subscription until Round 7) when it doesn't fit, no count for an unlimited type, an active pass's texts as "uses N of this event's texts"; `CREDITS_INSUFFICIENT` and `CREDITS_NOT_IN_PLAN` recognised in one place and shown in the send-blocked dialog (the server's message, what is missing, "Buy more credits" or "See plans"), the selection kept; approvals quoted on the screen from the balance (1 email credit per registrant with an email) and `emailSkipped: 'NO_CREDITS'` worded on its own (Levy, 16 Dec: the quote route refuses public events); the per-event guest limit's blocks, bar and upsell removed (5,000 ceiling and capacity kept); "SMS credits / period" and the Seats and credit hints in both tier editors and the plan summary; skipped registration emails left to the Round 6 frontend (Levy, 16 Dec); 44 new tests, 33 revert-and-fail mutations all caught; full suite 3,236 passed, 0 failed · Done, not committed
- 2026-12-16 · `2026-12-16-1602-ticket-14-round-5b-skipped-emails.md` · Ticket 14, Plans and subscriptions, Round 5b (registration emails skipped for lack of credits, `feat/ticket-14-round-5b-skipped-emails`): each `MessageCreditShortfall` row is resolved once (`resolvedAt`, `resolution` SENT, GUEST_REMOVED or GUEST_DECLINED, `resolvedBy`), never deleted; `registrationEmailsSkipped` counts open rows in any period; removed or declined guests (archived, gone, no live invite, a declined registration or RSVP no) resolved by a sweep before every count, list, quote and send; `GET /api/events/:eventId/registration-emails/skipped` (one entry per guest with name, email, skippedCount), `POST .../send-skipped` and `.../send-skipped/quote` (`{ guestIds? }`): one email credit per guest, rows claimed and credits reserved in one transaction under the credit lock, all or nothing with `CREDITS_INSUFFICIENT` or `CREDITS_NOT_IN_PLAN`, a provider refusal refunded and reopened, at most 500 per send, a cancelled or finished event 409; any registration email that goes resolves what was owed; guest management's access, another organisation's event 404; one additive migration; 12 new tests, 17 revert-and-fail mutations all caught; db:check-drift passes; full suite green apart from the 2 known db-guard failures · Done, not committed
- 2026-12-16 · `2026-12-16-0925-ticket-14-round-5-credits.md` · Ticket 14, Plans and subscriptions, Round 5 (Part C, invitation credits, `feat/ticket-14-round-5-credits`): every invitation email and text (bulk send, resend, public registration, registering again, approval) uses one credit of its channel, reserved in the send's transaction under a per-organisation lock and recorded in an append-only ledger (`MessageCreditUse`, refunds as negative rows); plan credits (`emailCredits`, `maxSmsPerMonth`) per credit period with no carry-over, then bought (the leftover of Event Pass SMS bundles whose pass has ended; an active pass's event still texts from its bundle); empty is unlimited, 0 refuses with `CREDITS_NOT_IN_PLAN`, short refuses the whole batch with `CREDITS_INSUFFICIENT` and `details.shortages`; a provider rejection or a dropped message gives the credit back, an unconfirmed text or later failure doesn't; a registration out of credits still goes through without its email (`MessageCreditShortfall`); `GET /api/credits` and `POST /api/events/:eventId/invites/credit-quote`; the per-event guest limit no longer blocks (5,000 ceiling stays); reminders, announcements and account, billing and ticket emails use none; the allowance always the organisation's plan, never the event's or an EventGrant (Levy, 16 Dec); no plan setting changed (Levy sets the numbers in the super admin); one additive migration; 31 new tests, 15 revert-and-fail mutations all caught; db:check-drift passes; full suite green apart from the 2 known db-guard failures · Done, not committed; Event Pass rule as built and the feedback request uncredited (Levy, 16 Dec)
- 2026-12-16 · `2026-12-16-0819-ticket-14-round-4-frontend.md` · Ticket 14, Plans and subscriptions, Round 4 (frontend, `feat/ticket-14-round-4-lockout-frontend`): 403 `SEAT_LOCKED` handled once, in the auth interceptor (request-otp, verify-otp, refresh-session and every authenticated request; exchange-session through its existing account-unavailable path): the server's message on the login screen, an open session signed out to it, nothing retried, never the suspended wording; Team ▸ Users shows paused members (`locked`) with a "Paused" badge and Reinstate (`POST /api/users/:id/reinstate`, the row replaced with the answer; the seat refusal with "See plans"; 409 `MEMBER_NOT_LOCKED` reads the list again with a note), "Paused members don't use a seat." by the seat line, and no Change role or Suspend on the creator's row (`isCreator`; a 403 `CREATOR_PROTECTED` shows the server's message and reads the list again); the super admin's standard and custom tier editors ask the seat-drop preview before saving a lower `maxSeats` and confirm when organisations would be over; the audit log labels `TEAM_LOCKED_SEAT_DROP` and lists `TENANT_REACTIVATED`'s `usersLeftSuspended`; 46 new tests, 38 revert-and-fail mutations all caught; full suite 3,202 passed, 0 failed · Done, not committed
- 2026-12-15 · `2026-12-15-1947-ticket-14-round-4.md` · Ticket 14, Plans and subscriptions, Round 4 (Part B, lockout and reinstatement, `feat/ticket-14-round-4-lockout`): a drop (the seat limit below the seat count, whatever the cause) locks every active team member but the creator (`User.lockedAt`, not suspended, assignments kept), cancels open invitations and revokes their sessions, through one function run after every plan or custom tier change and hourly, harmless twice; a locked member takes no seat and gets 403 `SEAT_LOCKED` with Levy's message at every sign-in step and request; tenant admins (and super admins) reinstate one at a time through `withinSeatLimit` (`GET /api/users/locked`, `POST /api/users/:id/reinstate`); organisation reactivation leaves locks and is seat-checked oldest first; only a super admin may suspend, delete or demote the creator (403 `CREATOR_PROTECTED`); the super admin's seat-drop previews for tiers and custom tiers, and saving applies the rule; one additive migration; 26 new tests, 42 revert-and-fail mutations all caught; db:check-drift passes · Done; full suite green apart from the 2 known db-guard failures; choices confirmed by Levy (16 Dec); not committed
- 2026-12-15 · `2026-12-15-2024-vendor-public-profile-frontend.md` · Vendor public profile (frontend, `fix/vendor-public-profile-frontend`): a Website field on the vendor space form under "Show website", checked with the backend's own rule and messages, sent as typed and shown as the server saved it, with a website 422 shown beside the field as written (matched by message; a backend code is backlog); the "no website" note only while the field is blank; the profile by direct link through `GET /api/vendors/discover/:id`, a 404 (archived, inactive or unknown) shown as a plain "This vendor isn't available" page; the website a link only when it is http or https; round 2 (Levy, 15 Dec): the profile route on browse's plan guard, letting through clicks from event-scoped Nearby (Event Pass), "Back" to Browse vendors when the profile is the app's first page, and fixes from the 360px, 390px and 1280px check; 30 new tests, 39 revert-and-fail mutations all caught; full suite 3,156 passed, 0 failed · Done, not committed
- 2026-12-15 · `2026-12-15-0619-vendor-public-profile.md` · Vendor public profile (backend, `fix/vendor-public-profile`): `GET /api/vendors/discover/:id`, one active, unarchived space's public listing (search's own allowlist and response, no distance), the same roles and plan gate as search (403 before the lookup), 404 for archived, inactive or unknown; a space's website checked on create and update (http or https with a dotted host, no user or password, at most 2,000 characters, a bare domain given `https://`, blank clears; path and rule confirmed by Levy, 15 Dec); search and the profile send a saved website only when it passes that rule (Levy, 15 Dec), the space's own reads unchanged; 8 new tests, 20 revert-and-fail mutations all caught; db:check-drift passes; full suite green apart from the 2 known db-guard failures (rerun after the website filter) · Done, not committed
- 2026-12-15 · `2026-12-15-0005-vendor-admins-frontend.md` · Vendor admins (frontend, `feat/vendor-admins-frontend`): Team ▸ Users offers "Vendor Admin" (invite and role change) only while vendors are on and the plan has the marketplace, with a required picker of the organisation's active vendor spaces (`vendorSpaceIds`) and invitation rows naming their spaces; a vendor space's members section for tenant admins (its vendor admins and invitations; invite with the space chosen, assign an existing vendor admin, remove saying the account and seat stay); the form's Area (filled from the address, refilled when cleared) and Public listing switches (show email, phone, website; off by default); search shows the area, whole kilometres ("under 1 km"), contact only when present, services with their products (no map exists); refusal codes in plain words, seat and marketplace refusals in the server's words with the shared see-plans rule; 37 revert-and-fail mutations all caught; full suite 3,126 passed, 0 failed · Done, not committed; Levy to decide on a Website field
- 2026-12-14 · `2026-12-14-2204-vendor-admins.md` · Vendor admins (backend, `feat/vendor-admins`): a tenant admin invites a vendor admin with vendor spaces through the team invitation (seat-checked), accepting links the spaces; assign, remove and list a space's vendor admins; a vendor admin reads and edits only their linked spaces in their own organisation (one rule; services and products held to the URL's space, closing the sibling-space hole); marketplace search returns only a public listing allowlist (organisation and user ids, Cloudinary ids gone; Levy, replacing the earlier contact-details decision): an editable `area` instead of the street address, coordinates rounded to 2 places, email/phone/website only behind per-space switches (off by default); direct create of a vendor admin, and a role change to one, need the marketplace; `distanceKm` in whole kilometres; Levy confirmed decisions 1 to 5 and the listing's service and product fields; Memory Hub and guest export refusals name no plan; two additive migrations (`TeamInvite.vendorSpaceIds`; `VendorSpace.area` with a backfill and the three switches); 23 new tests, every revert-and-fail mutation caught (43) · Done; full suite green apart from the 2 known db-guard failures; db:check-drift passes; nothing awaits Levy; not committed

- 2026-12-13 · `2026-12-13-1345-vendor-space-fixes-frontend.md` · Vendor space fix round (frontend, `vendor-continue`): the review's must fix and should fix items and the nice-to-haves; dev's API URL, `src/app.zip` and the route notes gone, every spec compiles, the dashboard's vendor card hidden (Levy; a platform-wide count is a backend item), reformatting undone hunk by hunk, the shared see-plans rule on the list and form, the restore dialog showing the server's limit message with no dead button, the 360px breaks fixed; archive and Approve asked first, archived spaces like archived events, Retry's URL, no `tenantId` on uploads, service images, the bell counted on open and after a decision; plain words, South African dates, rand prices; aligned with the backend's final contract (codes, images, no `vendorDraftId`, saves retried while the upload isn't ready); no vendor screen names a plan (Levy, with a spec); revert-and-fail 14 of 14 caught; older images (no public id) kept only while untouched, dropped on replace or remove (Levy, 13 Dec: as built); full suite 3,069 passed, 0 failed · Done, not committed
- 2026-12-13 · `2026-12-13-1348-vendor-space-fix-round.md` · Vendor space fix round (backend, `feature/vender-continue`): the review's must fix and should fix items; step 2 replaced by Levy: a migration drift check Levy runs on dev (scripts/migration-drift-check.ts), the vendor migration re-dated to 20261213120000 and made safe on any database (proven on a fresh database and a copy of dev; Product.imageUrls takes dev's default), a dev-only history cleanup script, `db:check-drift` and `db:status` with a STEERING rule; vendors kept to their own space's uploads, images through acceptUpload with archivedAt and a 30-day retention rule, restore under the shared limit check, wording and lock, restore emails and a rate limit, no plan named in vendor refusals; 41 new tests, 28 revert-and-fail mutations all caught · All steps done; full suite green apart from the 2 known db-guard failures; 2b proven 14 Dec; waits for Levy to run the dev cleanup (2c); not committed
- 2026-12-11 · `2026-12-11-1841-vendor-space-review-frontend.md` · Vendor space review (frontend, `vendor-continue`, Artmash's image upload and restore-request screens): dev merged in (9b7f9fb, local; admin-shell.html kept dev's sidebar, the two CSS conflicts kept both sides); audit: the dev build points at localhost:5000, `src/app.zip` committed, no spec compiles (members.spec calls deleted helpers), console.spec (35) and design-editor.source.spec broken by the branch, no screen puts a vendor admin on a space any more, plan wording outside the shared see-plans rule, the restore dialog's dead Send button at the limit, three 360px layout breaks; no seat path in the vendor screens (backend: restore touches no users); full suite 37 failures in 3 files, all from the branch; revert-and-fail 3 caught, 3 gaps · Done (merge commit only), not committed
- 2026-12-11 · `2026-12-11-1840-vendor-space-review.md` · Vendor space review (`feature/vender-continue`, Artmash's image upload and restore-request work): dev merged in (38bda14; `app.ts` and `admin-audit.types.ts` conflicted through whole-file reformatting, resolved on dev's file with the branch's router mount and twelve audit actions re-added); audit of plans, seats, images, retention, archive and restore, naming, safety and tests; must fix before dev: `EVENT_VENDOR` can sign event cover and Memory Hub uploads (probe-confirmed), archived vendor images never removed (no `archivedAt`, no retention), the restore limit not the shared 403 check, saving bypasses `acceptUpload`, an out-of-order migration referencing one not in the repo, mutations M2 to M6 survive, no changelog · Done, merge committed (not pushed), review not committed
- 2026-12-11 · `2026-12-11-0702-ticket-14-round-3-frontend.md` · Ticket 14, Plans and subscriptions, Round 3 (frontend): seat usage on the Users page from `/me` `seatLimit` ("N of M seats used", with a note that the creator and expired invitations aren't counted; nothing while unlimited); 403 `SEAT_LIMIT_REACHED` from invite, resend, reactivate and a role change shown in the server's words with "See plans" (tenant admin, payments on), and in the super admin's reactivate toast; `EVENT_LIMIT_REACHED` at publish with "See plans"; the wizard's and duplicate's event-limit dialog removed; follow-ups: vendor admins named in the seat note (Round 3b); Levy's answers: "N of M active events" beside Create event from `/me` `eventLimit` (drafts not counted), "Ask your account admin to upgrade." for anyone other than a tenant admin (a tenant admin with payments off sees neither line), a role change's seat refusal beside the role select with the select back on the previous role · Done, not committed
- 2026-12-10 · `2026-12-10-2330-ticket-14-round-3.md` · Ticket 14, Plans and subscriptions, Round 3 (Part A, seats and active events): `maxSeats` enforced (active tenant, event and vendor admins other than the creator, plus unexpired pending invitations; vendor admins since Round 3b, Levy 11 Dec; vendor listings never count) at invite, resending an expired invite, direct create, reactivate and a role change into a seat, 403 `SEAT_LIMIT_REACHED`; the event limit counts only published, unfinished events and is checked at publish and restore, never at create (drafts always allowed); seats and active events with their limits on `GET /api/tenants/me` · Round 3 merged; Round 3b (vendor admins as seats) built and tested, not committed
- 2026-12-10 · `2026-12-10-0554-ticket-14-rounds-1-2-frontend.md` · Ticket 14, Plans and subscriptions, Rounds 1 and 2 (frontend): the four allowances (Seats, Email credits, Reminder rounds, Announcements) on the super admin's tier and custom tier forms, the account's creator on the tenant view; FREE as the free plan everywhere (R0, "Free", ranks FREE 0 to ELEVATE 3), the grant modal on FREE, CELEBRATE, ELEVATE. Follow-up 1: every plan price and "offered" from the public GET /api/config/plans (no copy kept) on the Pricing, Subscription and Event Pass screens; Spark shown, signed in or out, only while offered; Free always shown; no price while loading or on failure · Done, not committed
- 2026-12-09 · `2026-12-09-1821-ticket-14-round-2.md` · Ticket 14, Plans and subscriptions, Round 2 (the Free plan): SPARK renamed to FREE in place (D-R2), a new paid SPARK with its settings row (a copy of FREE's), sold only once its price and Paystack plans are set; every free-tier reference on FREE; the seed's steps split out, with both rows and creators · Built and tested, not committed
- 2026-12-09 · `2026-12-09-1709-ticket-14-round-1.md` · Ticket 14, Plans and subscriptions, Round 1 (settings only): Levy's answers to the 17 decisions; `maxSeats`, `emailCredits`, `reminderRoundsPerPeriod`, `announcementsPerPeriod` on tiers and custom tiers; `Tenant.creatorUserId` and `creditPeriodAnchorAt` with backfill; the credit period helper; nothing enforced · Built and tested, not committed
- 2026-12-09 · `2026-12-09-1642-ticket-14-plans-audit.md` · Ticket 14, Plans and subscriptions, Round 0 (audit): how plan settings, limits, team, billing, SMS and email, Event Passes and the plan enum work today; the proposal for Parts A to D (seats and active events, lockout, invitation credits, Free plan and once-off subscriptions), nine backend rounds, 17 open decisions; Levy's decisions of 8 and 9 Dec recorded · Done, not committed
- 2026-12-08 · `2026-12-08-1850-chore-frontend-suite-green.md` · Chore: the frontend's full suite green: privacy-policy.spec expects SMSPortal, not Twilio; specs that change the time zone put it back by name (deleting `TZ` doesn't), and every spec file starts in Africa/Johannesburg (`src/test-setup.ts`); full suite: run 1 five check-in / online-days timeouts, run 2 green (open item) · Done (committed); follow-up: the check-in hang was a real network request (`TenantSelfService` unstubbed), stubbed, and `subscription.payments.spec` left sessionStorage behind; `src/test-setup.ts` now refuses real network requests and puts timers, mocks and storage back after every test; three full runs green · Done, not committed
- 2026-12-07 · `2026-12-07-2257-events-calendar-frontend.md` · Events calendar (frontend): the Calendar entry under Team, after Users (F-placement), the month view and phone agenda from `GET /api/events/calendar`, the upgrade message, the super admin switches; follow-ups: dev merged in, multi-day events joined across the grid's edges and "Day N of M" from the backend's `dayNumber` and `totalDays`; the sidebar heading renamed Team with Users then Calendar · Done (committed); placement follow-up Done, not committed
- 2026-12-07 · `2026-12-07-2030-events-calendar-backend.md` · Events calendar (backend): the plan setting `eventCalendarEnabled` (Celebrate and above), `GET /api/events/calendar` (62 days at most, the events list's visibility, bounded queries), the `eventCalendar` flag; follow-up: each event's `firstDate`, `lastDate`, `totalDays` and each day's `dayNumber` · Done (merged, PR #101); follow-up Done, not committed
- 2026-12-07 · `2026-12-07-0420-ticket-9-round-c-frontend.md` · Ticket 9, Ticket sales, Round C (frontend): tickets on the organiser's guest list, the payout restriction and held change notices, the public commission rates on the Pricing page · Done, not committed
- 2026-12-06 · `2026-12-06-2115-ticket-9-round-c.md` · Ticket 9, Ticket sales, Round C (backend): tickets on the organiser's guest list, `restricted` and `pendingChangeHeld` on the payout account, the public ticket commission rates (cached 5 minutes) · Done, not committed
- 2026-12-06 · `2026-12-06-1850-ticket-9-frontend.md` · Ticket 9, Ticket sales (frontend): the screens for Rounds A, A2 and B · Done, not committed
- 2026-12-06 · `2026-12-06-1529-ticket-9-round-b.md` · Ticket 9, Ticket sales, Round B (backend): ticketing terms, hosting confirmation, refund policy, the seller shown to buyers, refund records, super admin controls, D10, D12 · Done
- 2026-12-06 · `2026-12-06-1443-ticket-9-round-a2.md` · Ticket 9, Ticket sales, Round A2 (backend): ticket commission per plan, stored on each order · Done
- 2026-12-06 · `2026-12-06-1340-chore-test-tier-settings-cleanup.md` · Chore: test files put the shared plan tier rows back exactly as found · Done
- 2026-12-06 · `2026-12-06-1100-ticket-9-round-a.md` · Ticket 9, Ticket sales, Round A (backend): the buyer becomes a guest; named tickets · Done

## Project rules

One line each, newest first. Where an older section below disagrees, the
rule here wins; its changelog has the detail.

- A count that joins an event's guests to their invitations, answers, orders or tickets uses `inBoth`, `withAny` or `without` (`src/shared/prisma/set-join.util.ts`), each side limited to its event or day, never an ordinary JOIN, EXISTS or Prisma relation filter: just after a big import or sale Postgres can plan those to read the whole table once per guest. A page of a list reads its tables one at a time, by the ids it has. (`2026-12-31-0754-eg-80-seat-count.md`)
- The frontend sends a request again by itself in one place, `core/http/network-retry.interceptor.ts`: after `SERVER_BUSY` anything, after `SERVER_BUSY_UNCERTAIN` or a lost answer only what `core/http/safe-to-resend.ts` lists (a copy of the backend's "Safe to send again": add a route only when that has it), never after a 4xx. A time limit on such a request is `TRY_TIMEOUT_MS`, not a `timeout()` around it. A screen with a write that isn't on the list calls `rereadWhenUnknown` (`core/http/busy.ts`), so an unknown outcome is read again, not guessed. (`2026-12-30-2230-eg-80-busy-retry.md`)
- Whatever records or undoes a check-in calls `doorCounts.changed(dayId)` (`check-in/door-counts.ts`) once it is saved, or a scanner is shown a number without its own scan. Nothing that records a check-in waits for a count or starts one, and no counter of arrivals is kept: every scan at a gate would wait its turn for that one row. (`2026-12-30-2146-eg-80-door-counts.md`)
- Database connections (`src/shared/prisma/database-pool.ts`): at most 20 a server and 5 seconds' wait for one. While others queue for one, a new request waits at the door in turn (`database-busy.middleware.ts`), signed-in people first (both tokens checked with the keys in memory, never a call to Google, and not again by `authenticate`), for at most 5 seconds: then 503 `SERVER_BUSY` with `Retry-After`. A write that was let in and then got no connection is 503 `SERVER_BUSY_UNCERTAIN`: it may have been done. `/health`, Paystack's webhook and the feature flags never wait (`NEVER_HELD`: only what must be answered at once and needs no database, or has its own answer). Settings: `DATABASE_POOL_MAX` (20), `DATABASE_POOL_WAIT_MS` (5000), `DATABASE_BUSY_AFTER_MS` (5000). (`2026-12-30-1500-eg-80-speed.md`)
- The browser sends a request again by itself after a 503 "busy" or a lost answer, so a new POST, PUT or DELETE is safe to repeat (the second changes nothing and answers like the first), or is left out of "Safe to send again" in the changelog. A purchase with no payment link after a minute is one whose start died: the same purchase starts afresh (`standingPending`, `src/shared/payments/pending-checkout.util.ts`). Test with `tests/payments/safe-to-repeat.ts`. (`2026-12-30-1500-eg-80-speed.md`)
- Nothing holds the event loop for more than about 100 ms. A list that grows with an event is paged or read in batches; a download is sent as it is made (`sendAsWritten`, with `restBetweenBatches` between batches). Check with `node load-test/run.mjs roster`. (`2026-12-30-1500-eg-80-speed.md`)
- A Firebase token is checked with `verifyFirebaseIdToken` (`src/shared/firebase/firebase-token.ts`), never the Admin SDK's `verifyIdToken`: no request waits for Google. (`2026-12-30-1500-eg-80-speed.md`)
- Whatever changes who attends a day (a reply, an attendance, an approval, a guest removed or restored) runs between `attendingCount.begin` and `finish` (`event-day/attending-count.ts`), or the event page and checkout go by a wrong number. (`2026-12-30-1500-eg-80-speed.md`)
- The HTTP server keeps unused connections 120 seconds (`src/http-server.ts`), longer than the 75 seconds Render's proxy keeps them; `headersTimeout` is 125. Lower than the proxy's and visitors get rare 502s. Start the server with `startHttpServers`, never `app.listen`: it sets `LISTEN_BACKLOG` (Node's 511 waiting connections overflow in a rush) and, on Linux, opens 16 sockets on the port, since Node lets in one new connection per socket on each turn of its event loop. (`2026-12-29-2128-eg-80-sales-correctness.md`)
- A webhook is a duplicate only if its own dedupe key is already stored (`markDelivery`); any other unique clash is a failure Paystack must send again. (`2026-12-29-2128-eg-80-sales-correctness.md`)
- Load tests run only on the local Docker stack in `load-test/`, never against dev, staging or production. A variable that points the backend at a fake (Paystack, Firebase, Resend, the database) is added to `LOAD_TEST_SWITCHES` in `src/shared/load-test/load-test.config.ts`, which stops the server starting with one in production, on staging or on Render. (`2026-12-29-1911-eg-80-load-testing.md`)
- The organisation's dashboard reads one endpoint, `GET /api/dashboard/summary` (`src/modules/dashboard/`). A section the caller may not see is absent, never empty or zero. Who sees what is asked on every request from `resolveCalendarScope` and `moneyService`, never decided there or cached; only the numbers are kept, 60 seconds per user. A new number is an aggregate query, never one per event. (`2026-12-29-1010-eg-87-dashboard-summary.md`)
- Tabs that open screens are links to real addresses, built with the shared `TabStrip` (`shared/components/tab-strip/`: the ARIA tabs pattern with manual activation, 44px tabs, a sideways strip on phones keeping the open tab in view); the page keeps one `role="tabpanel"` named by the open tab. Never a second tab strip. The super admin areas and an activity's page use it. (`2026-12-29-0947-eg-84-polish.md`)
- An activity's page is tabs at child addresses (`activity-tabs.ts`): Overview at `/calendar/activities/:id`, `…/todos` ("To-do list (n)", the open count), `…/budget` only with `permissions.canSeeMoney` (without it the Budget address lands on Overview, no money call). A link opens the matching tab through `activityLink()`: a to-do (To-dos, the Calendar's to-do badge) the To-do list, a row on Finances the Budget, anything else the Overview. Each tab's part stays on the page, hidden, so its notices last across tabs. (`2026-12-29-0947-eg-84-polish.md`)
- The super admin console's menu is its areas (`ADMIN_AREAS`, `features/admin/admin-areas.ts`): an area of several screens is one page (`AdminAreaPage`) with a tab per screen, each tab its own address `/admin/<area>/<tab>`. A new super admin screen becomes a tab of an area (or an area of its own), never a dropdown; an address that moves keeps working through `ADMIN_OLD_ADDRESSES`, as a relative redirect (Angular drops an absolute redirect's query string and fragment). A count of things waiting shows on its tab and its area's menu entry through `AdminBadgesService`, asked when the console opens and on moving to another area, never polled. (`2026-12-28-2134-eg-86-super-admin-regroup.md`)
- A component's `@keyframes` used by an `animation` inside `@media` are declared inside that same `@media` block: Angular renames top-level keyframes, but in the minified production CSS it misses an `animation:` that opens a nested rule, which then names keyframes that don't exist and never plays (development builds look fine). `npm run check:keyframes` checks the website's cards in the built output; the pipeline runs it after the staging and production builds. (`2026-12-28-2134-eg-86-super-admin-regroup.md`)
- Every event has exactly one activity (`Activity.eventId`), written only by `syncEventActivity` (`src/modules/activity/event-activity.sync.ts`): any path that creates an event, or changes its name, days, status or archiving, calls it last, in the same transaction. `event-activity-writers.test.ts` lists every file that writes `Event` or `EventDay`, and a new one fails there. (`2026-12-28-1055-eg-84-activities.md`)
- Who sees and manages an activity, and later its money, is the caller's scope by role from `resolveCalendarScope` (`event-calendar-access.util.ts`) applied by `activity-access.util.ts`, for the feed, the detail and every write: tenant admins all, event admins their events', vendor admins their vendors', and anyone what they created (custom ones only) or were added to; a member sees and doesn't edit. Whom a caller may add is `addablePeopleWhere` there too, which events they may link `linkableEventsWhere`, and which vendors they may own for `ownableSpacesWhere`: the options list and the save query with the same one, never a copy. To-dos and budgets ask the same two files, money only through `canSeeMoney`. (`2026-12-28-1055-eg-84-activities.md`, `2026-12-28-1251-eg-84-activity-options.md`)
- An activity's money (its budget, entries, proofs, totals) is read and changed only by whoever has `canSeeMoney`: `activityPermissions` for one activity, `moneyActivitiesWhere` for a read across them, both in `activity-access.util.ts` and one rule. Anyone else is told nothing, not even that there is any: a field about money is left out, never empty or zero, a refusal is the same whatever the budget holds, and a write about money never touches the `Activity` row (its `updatedAt` is shown to members). (`2026-12-28-1700-eg-84-budgets.md`)
- The frontend offers a money screen only from what isn't a money route: an activity's `permissions.canSeeMoney` (its budget) and `/me`'s `money` flags through `TenantSelfService.money` (Team ▸ Money, `moneyGuard`, the categories), false until `/me` says true. It never calls a money route to find out, so nobody gets a 403 on load or a sign that money exists. (`2026-12-28-2050-eg-84-todos-budgets-frontend.md`)
- A budget entry's proofs outlive its deletion, or its activity's, by 30 days: whatever archives or restores an entry or an activity calls `settleProofs` (`activity-proof-retention.ts`) after it, in the same transaction and holding the activity's row. (`2026-12-28-1829-eg-84-proof-retention.md`)
- Budget amounts are whole cents, ZAR, exactly as entered: VAT is an optional part of the amount someone typed in, and nothing works it out. They are added up only by `moneyTotals`. (`2026-12-28-1700-eg-84-budgets.md`)
- An `ActivityAuditEntry` with `money` true holds amounts: whatever reads the history leaves it out for anyone without `canSeeMoney`. A new money action joins `MONEY_ACTIONS` (`activity-audit.ts`). (`2026-12-28-1700-eg-84-budgets.md`)
- A sensitive image or PDF the browser uploads itself is delivery type `AUTHENTICATED`, set in `signUpload` and signed: Cloudinary serves a `private` image's resized copies to anyone, without a signature. It is read only by a signed link of 5 minutes, and its address is never given out. (`2026-12-28-1700-eg-84-budgets.md`)
- Every change to an activity is recorded in `ActivityAuditEntry` (who, what, before, after) in its own transaction, never in the super admin's `AdminAuditEntry`. (`2026-12-28-1055-eg-84-activities.md`)
- A to-do is someone's only while they see its activity: every read asks (`resolveActivityScopeOf` and `seesActivity`), none trusts `ActivityTodo.assigneeUserId` alone, and nothing clears it when access is lost. The scope of anyone other than the caller always comes from `resolveActivityScopeOf`: `resolveCalendarScope` reads the signed-in user's event assignments, whatever user id it is given. (`2026-12-28-1702-eg-84-todos.md`)
- The website's pages at a fixed address whose content comes from the API (the guide, Upcoming events, Discover vendors: `WEBSITE_PAGE_SHELLS` in `core/seo/public-pages.ts`) are prerendered as shells: such a page asks the API only in the browser (`isPlatformBrowser`), its loading state is the shell, its tags are said when the navigation ends (`keepWebsitePageTags`) and its robots tag comes from `listPageRobots`. A shell is served whatever the flags say (`page-shells.spec`). (`2026-12-27-2044-ticket-19-seo.md`)
- Nothing is compiled while the app runs: `main.ts` imports no `@angular/compiler`, no source uses a runtime compiler or builds code from strings, and an Angular library from npm must ship partial declarations (`no-jit-compiler.source.spec` names each one and checks its bundle). (`2026-12-27-2044-ticket-19-seo.md`)
- Every public page's title, description, share tags (Open Graph, Twitter) and canonical come from `writePageTags` (`core/seo/seo-tags.ts`): a title ends "| e-velope" in at most 60 characters (a vendor's own page, `/v/<name>`, is the vendor's name), the canonical is on www, and a page whose subject isn't there takes its address away (`removePageAddress`) and says noindex. No other file writes a share tag (`seo-tags.spec`). (`2026-12-27-2044-ticket-19-seo.md`)
- An address no route knows shows the not-found page, the last `**` route in `app.routes.ts` (noindex, with `WebsiteHelpLinks`): a new route goes above it, and a public page that finds its subject gone shows the help links too, except `/v/<name>`, which stays a clean page. Hosting answers 200 for it all the same. (`2026-12-27-2044-ticket-19-seo.md`)
- e-velope's email and profiles come only from `shared/brand/contact.ts` (`EVELOPE_PROFILES`, in the order shown): the footer, the contact page and the home page's structured data (`sameAs`) read it, each profile opening in a new tab with `rel="noopener noreferrer"`. (`2026-12-27-2044-ticket-19-seo.md`)
- "Skip to content" is `<a class="eg-skip-link" href="#<id>">` with its target in the same page: the root's listener (`shared/utils/skip-link.util.ts`) moves focus there, because `<base href="/">` makes a bare `#<id>` the home page's address. Any other in-page `#<id>` link needs the same. (`2026-12-27-2044-ticket-19-seo.md`)
- The brand-blue tokens (`--eg-gold-*`, `--eg-brand-blue-*`) are the same in both themes, so text in them is checked in the dark theme too: the label over a page's title (`.eg-eyebrow--static`) takes the dark theme's accent there (`eyebrow-contrast.source.spec`). (`2026-12-27-2044-ticket-19-seo.md`)
- `src/test-setup.ts` starts every spec file with the worker's own `window.matchMedia` and the Johannesburg time zone, and puts timers, mocks and storage back after each test: Angular's runner runs a worker's spec files in one set of globals, so a spec that changes any other global, or memory a module keeps, puts it back itself (as `resetRevealMemoryForTests` does). (`2026-12-27-2044-ticket-19-seo.md`)
- The website's feature pages come from one list, `core/seo/feature-pages.ts` (`/features/<slug>`, prerendered; the header's Product menu, `/features` and the footer read it): a new one also gets a line in the backend's `website-pages.ts`, whose sitemap is the site's only one (robots.txt names it, and `/sitemap.xml` redirects to it; Round 4, `2026-12-27-2044-ticket-19-seo.md`), and a line in `seo/production/llms.txt` with its name and description (`llms-txt.spec`). Their copy describes what v1 runs whatever the flags say (the website is prerendered with every flag off), so it names only what is live and how: invitations and the button's reminders by email or SMS, scheduled reminders by email only. (`2026-12-27-1726-ticket-19-look.md`)
- On the website an event opens its own page, `websitePath` (`/upcoming-events/:ref`, `features/public/website/event-page/`); a card links there, never straight to `/register`, which stays the page's Register/Get tickets button and noindex. (`2026-12-27-1602-ticket-19-guide-frontend.md`)
- A Get Started Guide video plays only in `GuidePlayer` (one `<video>` at the app's root, `GuidePlayerService`): pages call `open`, and a new website page that should keep it playing joins `WEBSITE_PLAYER_SECTIONS`. (`2026-12-27-1602-ticket-19-guide-frontend.md`)
- The Get Started Guide (`src/modules/guide/`) is the platform's: written only at `/api/admin/guide` (super admin, audited, every write under the `get-started-guide` lock), read only at `GET /public/v1/guide`, the one public read that stays up while `publicWebsite` is off (key, origin and limits as the rest). (`2026-12-27-1122-ticket-19-guide-sitemap.md`)
- A guide video's versions are made when it is uploaded (`GUIDE_VIDEO_EAGER`), because Cloudinary refuses to make them later for a large original; every address given out names exactly one of them, so the two change together, in `guide-video-delivery.util.ts`. (`2026-12-27-1122-ticket-19-guide-sitemap.md`)
- A stored file that isn't in the main Cloudinary account names its account (`StoredFile.cloudName`), and every call about it uses that account's keys: today only guide videos can (`GUIDE_CLOUDINARY_*`, all three or none). Keep an account's keys set while it still holds files. (`2026-12-27-1122-ticket-19-guide-sitemap.md`)
- An event's address on the website is `websitePath`, `/upcoming-events/<name>-<websiteId>`, made only by `event-ref.util.ts`: the id (`Event.websiteId`, given the first time the website reads the event, never changed) finds it, the name is decoration, and an outdated one is answered with the current. (`2026-12-27-1122-ticket-19-guide-sitemap.md`)
- The website's sitemap is `GET /sitemaps/website.xml` on the share host: a new website page that search engines should find gets a line in `website-pages.ts`; vendor pages and events come from the listing rules themselves (`listLiveVendorPages`, `listWebsiteEventPages`), never a copy of them. (`2026-12-27-1122-ticket-19-guide-sitemap.md`)
- On the website, the visit's place is `VisitorPlace` alone (`features/public/website/visitor-place.service.ts`): the visitor's location or a place picked from `/public/v1/places/suggest` (through `PublicWebsiteService.places` and `WebsitePlaceSearch`, never `/api/geocoding`), one replacing the other, held in memory only (never stored, never in the address); every website page and section searches from its `location()`. (`2026-12-27-1035-ticket-18-website-places.md`)
- HERE is called only from the server, through `here.client.ts`, always limited to South Africa: its key and its own error text never reach a browser. The public website's place search is `/public/v1/places/suggest` alone (`public-places.service.ts`: its own limit per visitor, a day's cache, 503 `PLACES_UNAVAILABLE`), never the signed-in `/api/geocoding`. (`2026-12-27-0840-ticket-18-public-places.md`)
- Analytics hold counts only (`AnalyticsDailyCount`): nothing about a visitor (address, hash, cookie, user agent, account, time of day) is ever stored, logged or sent, and no such column is added. A route counts through `analytics-recorder.ts` alone, in memory; only `analytics-buffer.ts` writes the table, in batches, and no request waits for it. One thing is counted in one place: what the server sees, on the server; the beacon only what a browser alone sees. A source counts while its own feature is on (`FEATURE_OF` in the recorder): a new source is added there. (`2026-12-26-2114-ticket-18-analytics.md`)
- Whether a vendor's public page is live, and its current name, is decided by `livePageSlug` alone (`vendor-discovery.ts`: switched on, named, and found by the discovery engine's `PAGE` audience), for `/public/v1/vendor-pages/:slug`, the share host, the settings screen's `live` and the public vendors' `pageSlug`; anything new that links to or shows a page asks it, never the `publicPageEnabled` and `pageSlug` columns. (`2026-12-26-1401-ticket-18-vendor-page-slug.md`)
- Whether an event may be shown on e-velope's website is decided by `planWebsiteSwitch` and written by `applyWebsiteSwitch` alone (`event-switches.service.ts`), for `PUT /api/events/:id/website` and the full event update (`event.showOnWebsite`); any new path that sets `showOnWebsite` calls them, inside its own transaction. (`2026-12-26-0949-ticket-18-full-update-website.md`)
- Every frontend place that shows or sets an event's "Show on e-velope's website" takes its wording and its rule (hidden, private, not on the plan, ready) from `core/models/event-website.util.ts`, and reads the plan from the organisation's `/me` planSettings, never an event's own plan. (`2026-12-26-0925-ticket-18-app-switches.md`)
- Who may use which back office screen is decided once per area, by role: under Vendors, an event admin only discovers (`vendor.router.ts`'s four discovery routes, above `router.use(requireVendorManagement)`; every route below it, and any added later, refuses them with the standard 403); on the Calendar, `event-calendar-access.util.ts` alone decides who is let in (`CALENDAR_ROLES`, every role, under the organisation's `eventCalendarEnabled`) and what each sees (`resolveCalendarScope`: of events, admins and event admins the events list's scope, vendor admins none; of activities, see EG-84's rule above). (`2026-12-24-1848-ticket-23-foundations.md`)
- A vendor admin (`EVENT_VENDOR`) reaches no event of their organisation: who may is `src/shared/utils/event-access.util.ts` alone (`EVENT_ACCESS_ROLES`), read by the event routes' guards (`requireEventAdmin`, `requireEventAdminHidden`) and by `resolveEventScope` (anyone else gets no events), so a route that lets them past still finds nothing; `GET /api/events` is their one event route, an empty list. A new event route uses `requireEventAdmin`, never `requireEventAdminOrVendor`. (`2026-12-24-1848-ticket-23-foundations.md`)
- In the frontend, menus, routes and on-load calls follow those role rules, never more open: who manages vendors is `core/models/vendor-access.ts` alone (`canManageVendors`, mirroring `requireVendorManagement`); the vendor admin's menu is their vendors plus the shared `TEAM_NAV_ITEM`, never `TENANT_NAV_CONFIG`; a role check that must stop a request made by another guard sits on a parent route (the router finishes a parent's guards first); no screen calls a route its role is refused on load; the shell's upgrade prompt offers "Go to Subscription" only to a tenant admin, the one role that can open it. (`2026-12-24-1950-ticket-23-foundations-frontend.md`)
- An event on e-velope's website always has a share token: switching `showOnWebsite` on makes one if it has none (`eventRepository.ensureShareToken`, never replacing one), and every share token is `newShareToken()`'s format (32 random bytes, 64 hex digits). The public API's answers may be up to about 2 minutes old (a 60-second server cache, `public-cache.util.ts`, plus `max-age=60`); nothing else caches them, and every search the server runs checks every rule. The public API is described for integrators in `docs/public-api.md`, kept in step with its routes. (`2026-12-23-2250-ticket-18-public-reads.md`)
- The public website reads e-velope data only through `/public/v1` behind `publicApiGuard` (a publishable API key, its allowed Origin, the per-key limits), never by bypassing sign-in. An event is on the website only while it is Public, its `showOnWebsite` is on and its organisation's plan (`resolveTenantPlan`, never a pass or grant) has `publicEventsOnWebsite`; going Private clears `showOnWebsite` by every path (the event repository's update). A vendor is on the website only under the discovery engine's `WEBSITE` audience (Round 6's rules plus the organisation's `publicVendorListing`). Every public read checks these at read time. (`2026-12-23-2035-ticket-18-foundations.md`)
- 22 Dec: vendor restore request emails and the request flow were removed (ticket 16); the admin email rule no longer covers them. (`2026-12-22-0700-ticket-16-ui-polish-backend.md`)
- The plan in force is decided only by `resolvePlanIdentity` (`effective-plan.util.ts`): a current custom tier first; else the higher of the tier billing gives and an active once-off (`Tenant.onceOffTier` / `onceOffStartsAt` / `onceOffEndsAt`, `resolveStandardTier`), a tie to billing. One once-off at a time, changed only by `once-off.service.ts` under the Tenant row lock; while it is in force its credit periods are 30-day blocks from its start, and the plan's own anchor takes over when it ends. A seat drop nobody triggered (`notifyCreator`) emails the creator once. Event Passes and SMS bundles are no longer sold (410); their existing purchases still confirm, reconcile and refund. (`2026-12-17-1700-ticket-14-round-8-once-offs.md`)
- Admin email addresses: every admin notification (custom plan requests, vendor restore requests, payment alerts and their copies, SMS fulfilment requests, any new one) goes through `src/shared/messaging/admin-recipients.util.ts` to `ADMIN_EMAIL` with `ADMIN_CC_EMAILS` (comma-separated) in CC; no admin address is written in code; an empty CC list means `ADMIN_EMAIL` alone; a malformed address is logged at start-up and left out, never failing a send; `ADMIN_EMAIL` unset falls back to the older `PAYMENTS_ALERT_EMAIL`, neither set sends nothing (logged). Customer emails that only name admin@e-velope.co.za as a contact (`LAUNCH_CONTACT_EMAIL`) are not admin emails. Both variables are in `.env.example`. (`2026-12-17-0911-ticket-14-round-7b-sms-fulfilment.md`)
- Every successful credit purchase and every plan subscribe or upgrade creates one `FulfilmentRequest` (`fulfilment-request.service.ts`; never deleted; one per source): with SMS in it, `PROCESSING`, its bought SMS lot `held` and, for a plan, that credit period's plan SMS held (`planOnHold`), shown as processing and never usable anywhere the credit service counts, until a super admin marks it replenished (`FULFILLED`, audited, once under a row lock); without SMS, `AUTO_APPROVED`. Renewals and downgrades create none; the next period's plan SMS is never held; a refund or lost chargeback of a `PROCESSING` request cancels it and removes the pending SMS. Every request emails the admin addresses; customers only ever see "Processing". (`2026-12-17-0911-ticket-14-round-7b-sms-fulfilment.md`)
- Bought credits are lots (`MessageCreditLot`, one per line of a paid `CreditPurchase`) and every BOUGHT `MessageCreditUse` names its `lotId` (the old Event Pass bundle pool alone has none): they never expire, are used after the plan's, and a bought reminder round or announcement covers a send reaching up to its lot's `guestCap` only; a full refund or lost chargeback closes the purchase's lots under the organisation's credit lock, removing only what is unused, never below zero. Credit prices and minimums come only from `CreditPriceSettings` (super admin, audited), and the backend always prices an order itself. (`2026-12-17-0825-ticket-14-round-7-bought-credits.md`)
- A seat drop (an organisation's `maxSeats` below its `countSeats`, whatever the cause) is applied only by `seatLockoutService.applySeatDrop` (`src/modules/user/seat-lockout.service.ts`): every active team member but the creator gets `User.lockedAt` (not suspended, assignments kept), open team invitations are cancelled, sessions revoked; it runs after every plan or custom tier change and hourly, and finds nothing the second time. A locked member takes no seat and is refused on every request and sign-in step with 403 `SEAT_LOCKED`; only reinstatement (`POST /api/users/:id/reinstate`, through `withinSeatLimit`) clears the lock, never reactivation. The creator (`resolveCreatorUserId`) is never locked, and only a super admin may suspend, delete or change the role of them. (`2026-12-15-1947-ticket-14-round-4.md`)
- Vendor admins are `User` rows with role `EVENT_VENDOR`, linked to spaces only through `VendorSpaceUser` (a link is never a seat; the person is one); they join by the team invitation with `vendorSpaceIds`. A vendor admin reaches a space only when linked to it and it is in their own organisation, through the one rule in `vendor.repository.ts` (`vendorAdminSpaceWhere`), and a service or product only under its own space's and service's URL. Marketplace search returns only `publicListingSelect`: the `area` (suburb and city), never the street address; coordinates rounded to 2 places, `distanceKm` in whole kilometres (the exact distance filters and sorts, server-side); email, phone and website only when the space switches each on (`showEmail`, `showPhone`, `showWebsite`, off by default); never users or internal ids. The exact address and coordinates are for the space's own organisation and its vendor admins. Creating, inviting or changing someone's role to a vendor admin needs the plan's `vendorMarketplace`; assigning doesn't. (`2026-12-14-2204-vendor-admins.md`)
- Migrations reach shared databases only through committed files in `prisma/migrations` and Render's deploy; nobody runs `prisma migrate` (or SQL that changes the schema) against dev or production by hand. `npm run db:check-drift` (the committed migrations build exactly `schema.prisma`, replayed on a local shadow database) must pass before a merge into dev, and `npm run db:status` against production (`NODE_ENV=production`) before every production deploy. A shared database's history is checked with `scripts/migration-drift-check.ts`, run by Levy with the URL in the shell's environment only. (`2026-12-13-1348-vendor-space-fix-round.md`)
- The events calendar is organisation-wide: `eventCalendarEnabled` is read from the tenant's plan (`resolveTenantPlan`) only, so an Event Pass or a grant never unlocks it, and an event's `plan.settings` leaves it out; `GET /api/events/calendar` shows exactly what the events list would (`resolveEventScope`; since ticket 23 for admins and event admins only, vendor admins see none, `event-calendar-access.util.ts`), days on the date the organiser picked with their wall-clock times, never converted. (`2026-12-07-2030-events-calendar-backend.md`)
- Frontend rounds sync their changelog to the backend themselves: on a clean backend tree, a docs/<changelog-name> branch from dev with the changelog file and its STEERING index line, verified with cmp and SHA-256; only STEERING.md and docs/changelog/ are touched in the backend, and nothing is committed. (`2026-12-07-0420-ticket-9-round-c-frontend.md`)
- The backend repo is the source of truth for `STEERING.md` and `docs/changelog/`: a changelog file written in the frontend is copied into the backend's `docs/changelog/` with its index line added there, then both repos' copies are checked identical with `cmp` and SHA-256. (`2026-12-06-1850-ticket-9-frontend.md`)
- e-velope's ticket commission is a plan setting, `ticketCommissionBps` (basis points, 0 to 1000, 422 `TICKET_COMMISSION_OUT_OF_RANGE`), on standard tiers, Event Pass tiers and custom tiers (null there: the base plan's); nothing reads `PLATFORM_COMMISSION_PERCENT`. (`2026-12-06-1443-ticket-9-round-a2.md`)
- An event's commission rate comes from `resolveEventPlan` when checkout starts (the lowest rate among the plans that apply: the tenant's plan or custom tier, an active Event Pass, a grant) and is stored on the order (`TicketOrder.commissionBps`); nothing after checkout re-prices an order. (`2026-12-06-1443-ticket-9-round-a2.md`)
- Who pays the ticket fees (`Event.ticketFeePayer`, `GUESTS` or `ORGANISER`) is read from the event only when an order starts; after that everything reads the order's own `feePayer`. Ticket prices come only from `priceTicketOrder`, and an order's money only from `orderMoney` (`TicketOrder.transactionChargeCents` is 0 when the organiser pays: use `paystackChargeOf`). (`2026-12-29-1406-eg-63-who-pays-fees.md`)
- The Ticketing Terms and buyers' notices are published from `docs/legal/ticketing-terms-<version>.md` (the source of record; old versions are kept), copied word for word into `ticketing-terms.config.ts` with a new version; a test holds the two together. How: `2026-12-29-1406-eg-63-who-pays-fees.md`, "To publish the lawyer's version later".
- Buyers' prices and fee wording come only from the backend's numbers: a ticket type with no fees shows its plain price (never "incl. fees"), a fee line, fee note or "fees are non-refundable" shows only when the guest pays a fee, and where a quote or order has a `checkoutNotice` it is shown above Pay in place of the seller lines (`seller-terms`'s `notice`; null shows nothing). (`2026-12-29-1620-eg-63-who-pays-fees-frontend.md`)
- A page that reads its event id once is built afresh when the address's id changes: its route has `data: { [RELOAD_ON_ID_CHANGE]: true }` (`EventIdRouteReuseStrategy`, `manage-event-scope.ts`; Manage event has it), so Back, Forward or a link between two events never shows the first one; when Manage event goes, its event's reads still in flight are cancelled (`manageEventRequestsInterceptor`), writes are left to finish. (`2026-12-29-1620-eg-63-who-pays-fees-frontend.md`)
- A ticket type with no quantity is never sold: checkout refuses it, the public page leaves it out, and sales can't be switched on or resumed while one is on sale (422 `TICKET_SALES_TYPE_QUANTITY_REQUIRED`). (`2026-12-06-1100-ticket-9-round-a.md`)
- Every check of the 5,000 cap on ticket quantities runs under the event's row lock, the full update's inside its write. (`2026-12-06-1100-ticket-9-round-a.md`)
- An email has one button; any other link is a plain `link` block below it. (`2026-12-06-1100-ticket-9-round-a.md`)

- A ticket buyer becomes a guest of the event only once their payment is confirmed: the live guest with their email (normalised), or a new one (`Guest.source` `TICKET_PURCHASE`) with the invited guest's portal; a second order attaches to the same guest. (`2026-12-06-1100-ticket-9-round-a.md`)
- A guest's places come from their tickets while they hold a valid one, and always for a purchase-created guest: their RSVP is never counted as well (day capacity, `acceptedGuestCount`, the door list), and they can't send an RSVP reply (409 `RSVP_TICKET_HOLDER`). (`2026-12-06-1100-ticket-9-round-a.md`)
- When every ticket of a purchase-created guest is voided they are not attending and their record stays; an invited guest goes back to their own answer. (`2026-12-06-1100-ticket-9-round-a.md`)
- Purchase-created guests don't count toward the plan's guest limit or the 5,000 guest count; instead an event's guests plus its ticket types' total quantity can't exceed 5,000 (checked when types are saved and sales switched on, and on every guest path while it sells). (`2026-12-06-1100-ticket-9-round-a.md`)
- Every ticket is named for its buyer, "Lerato Mokoena · Ticket 2 of 3", wherever it is shown; the position is fixed at confirmation and never renumbered after a void. Forwarding still works: each code admits one person. (`2026-12-06-1100-ticket-9-round-a.md`)

---

## 1. Working principles

**Verify, don't assume.** Route shapes, field names, and response
bodies in a task prompt are written from memory or specification and
have been wrong before. Read the actual code first. Report any mismatch
rather than working around it silently.

**Stay in scope.** Fix what the task asks for. Anything else you find
gets **flagged in the report, not fixed** — unless leaving it would make
the task itself pointless, in which case fix it and say so prominently.

**Report honestly.** State plainly what you could not test and why.
"I could not verify this because X" is always better than a claim that
sounds like verification but is not. Do not soften findings to be
agreeable; do not manufacture findings to seem thorough. "This area is
genuinely fine" is a valid, valuable finding.

**A passing build is not a passing test.** `npm run build` proves types
line up. It proves nothing about behaviour. It also checks `src/` only:
`npm run typecheck:tests` (`tsconfig.test.json`) checks the tests with the
same strict settings, and must be clean too. vitest runs a test without
checking its types, so a changed signature used to leave tests calling the
old one until they failed at run time. Automated tests run against
the test database; manual smoke runs use the dev database with real seed
accounts (see §6).

**Prove your tests bite.** When adding a regression test, temporarily
revert the fix, confirm the test fails, restore it, confirm it passes.
Report both runs. A test that only ever passes proves nothing.

### Branches and environments

**Every prompt states which branch to work on.** If it doesn't, ask
before writing code.

| Branch | Is | Deployed to |
|---|---|---|
| `main` | what production runs | staging automatically; production only by hand, after checking staging |
| `dev` | the bigger picture: everything in progress | the dev environment |

Staging is its own Render service, Neon database and frontend site
(`staging.e-velope.co.za`), running `main`'s code with production's
feature flags and `SENTRY_ENVIRONMENT=staging`.

Staging shares dev's Firebase sign-in, with its own database. On staging,
always use +staging email addresses (e.g. name+staging@gmail.com), never
an address used on dev.

**A bug fix for production** goes on `hotfix/<name>`, branched from
`main`: fix it, merge it into `main`, check it on staging, deploy
production, then merge `main` into `dev` **the same day**, so `dev`
never lacks a fix production has.

**A hotfix never includes a database migration.** If one truly seems
needed, stop and say so: the human decides first.

**A new feature** branches from `dev`. `dev` is merged into `main` every
one to two weeks; a feature that isn't finished by then goes in switched
off by its flag (see "Feature flags").

---

## 2. Architecture

### Backend — `EventGenie-back`

```
model → repository → service → router
```

Four files per module, all in `src/modules/<name>/`:

```
<name>.types.ts        DTOs and interfaces
<name>.repository.ts   Prisma queries only, no business logic
<name>.service.ts      Business logic, validation, authorisation
<name>.router.ts       Express routes, auth middleware, req/res only
```

Shared code lives in `src/shared/` — middleware, Prisma client, Firebase
admin, messaging engines, utilities.

**Never** put Prisma calls in a router, or business logic in a
repository.

### Frontend — `eventgenie-front`

```
src/app/core/       auth, http, models, guards — app-wide singletons
src/app/shared/     reusable presentational components
src/app/features/   feature modules (admin, events, auth, public)
```

Modern Angular throughout: `signal()`, `computed()`, `effect()`,
`input()`, `output()`, and the `@if` / `@for` control flow. Not
`@Input()`, `*ngIf`, or `*ngFor`.

Forms use signals with explicit `(input)` handlers, **not** Angular's
Forms API. `@angular/forms` is installed but unused — do not reach for
it without raising it first.

---

## 3. Non-negotiable rules

### Tenant scoping

Every repository method that fetches or mutates a record **by id** must
verify the record belongs to the caller's tenant.

Reference implementation: `src/modules/event/`.

```ts
findById: (id: string, tenantId?: string) =>
  prisma.x.findFirst({
    where: { id, isArchived: false, ...(tenantId ? { tenantId } : {}) },
  })
```

- Optional param, conditional spread — existing internal callers that
  legitimately need unscoped access keep working
- Service threads `tenantId` from the authenticated user
- `SUPER_ADMIN` passes `undefined` to bypass — that is the role's purpose
- Router passes `(auth.user.role, auth.user.tenantId)`

**Transitive scoping.** Entities without their own `tenantId` (event
days, invites, attendance) scope through their parent event by gating on
the already-scoped `eventService.getById()`. See `src/modules/event-day/`.

Cross-tenant access has been found and fixed in this codebase **six
separate times** — most recently tickets and custom RSVP fields, which did
no scoping at all. Assume it is missing until you have read the code.

**A sub-resource must belong to the event in its URL, not merely to the
caller's tenant.** Gate on the URL's `:eventId` first, then 404 unless the
record's own `eventId` matches it — the same tenant's other event is as
much a 404 as another tenant's. A by-id lookup that only checks the
record's OWN event is the gap to look for. A record two levels down checks
both: a Memory Hub item under `/memory-hub/:hubId/items/:id` must be that
hub's, and the hub the URL event's (`hubInScope`/`itemInScope`). An id in a
**body** is held to the same rule: it must be one of the URL event's own
records, or the refusal is the endpoint's own (a 422 or 400 naming no other
event), never a write to another event's.

Every route with a sub-resource id under `/api/events/:eventId`, swept
before the pilot merge:

| Route | |
|---|---|
| `/days/:id` (GET, PUT, DELETE) | safe (`eventDayService.getById`) |
| `/tickets/:id` (GET, PUT, DELETE) | safe (`ticketInScope`) |
| `/rsvp-fields/:id` (GET, PUT, DELETE) | safe (`fieldInScope`) |
| `/program/:programId/items/:id` (all) | safe (`assertProgramInScope`, then the item's own program); a body `eventDayId` must be the event's |
| `/program/:id` (GET, PUT, DELETE) | **fixed** (gated on the program's own event) |
| `/invites/:id` (GET, PUT, DELETE), `/:id/reactivate`, `/:id/resend` | **fixed** (`inviteInScope`; gated on the invite's own event) |
| `/invites/send`, `/invites/remind` (body `guestIds`) | safe (queried by the URL's event; a guest of another event the caller can see is skipped and named, any other id refuses the whole request naming nobody: `sortOutUnsendable`) |
| `/memory-hub/:id…`, `/memory-hub/:hubId/items…` | **fixed** in the wave 2 follow-ups |
| `/check-in/days/:dayId`, `…/counts`, `…/guests/:guestId` (and an `inviteToken`) | safe (the day from the event's own days; guest and token looked up by event) |
| `/check-in/scan` (body `eventDayId`, a pass id in the payload) | safe (the day from the event's own days, else 404; a pass of another event is `WRONG_EVENT` and names nothing; a ticket the same) |
| `/check-in/days/:dayId/tickets/:ticketId`, body `ticketId` | safe (the ticket's own `eventId` must be the URL's, else 404) |
| `/ticket-sales/orders/:orderId/cancel` (body `ticketIds`) | safe (the order looked up by id and event; a ticket not the order's is 404) |
| `/guests` create and import (body `eventDayIds`, the file's days) | safe (the event's own days) |
| `/announcements` (body `eventDayId`) | safe (one of the event's live days, else 422) |
| `/registration-settings` (body `openDayIds`) | safe (422 `REGISTRATION_SETTINGS_OPEN_DAY_UNKNOWN`) |
| `/feedback` (body `selectedPhotoIds`) | safe (the event's own eligible photos only) |
| `/pass/purchases/:purchaseId/reconcile` and the SMS bundle's | safe (looked up by id and event) |
| `/full` (every row id) | safe (matched against the event's own live rows, else that part's 404) |
| `/documents/:documentId/link` | safe (`getScoped` on the URL's event, then the document's own `eventId`; vendors the global 404) |

`/api/guests/:id` has no event in its URL and goes through
`resolveEventScope` (see "The assignment lock").

**Tickets are organiser-only on `/api/events/:eventId/tickets`.** Guests
read tickets only through their invite token (`/rsvp/validate`'s
projection, `POST /api/rsvp/ticket-quote`, the invitation purchase path
Round B removes) and, since ticket sales Round A, on a paid public event's
page (`GET /api/public-events/:shareToken`'s `ticketSales`): its own
hand-built projection, ACTIVE types only, no counts or payout details (see
"Ticket sales"). Do not reopen the organiser's reads to the public.

**Fails closed.** A non-`SUPER_ADMIN` caller with no `tenantId` must never
reach the unscoped branch above — `tenantId ?? undefined` looks harmless
but is exactly how it happens: `null` becomes `undefined`, and an optional
param quietly matches every tenant instead of none. Route it through
`resolveTenantScope` / `isTenantScopeEmptyForList`
(`shared/utils/tenant-scope.util.ts`) instead: a by-id lookup gets the same
404 a real cross-tenant record would, a list gets an empty array. This
state is not only theoretical — a platform-level `EVENT_VENDOR` (assigned
to a `tenantId: null` `VendorSpace` by design, see `vendor.service.ts`)
reaches exactly this path today. Found and fixed once already (Security
Sweep Before G3); it now lives in one shared helper so it can't happen a
second time.

**Refused at creation, for the two roles that must always have one.**
`userService.create` rejects a `TENANT_ADMIN` or `EVENT_ADMIN` with no
resolved `tenantId` — 422, not merely tolerated and caught later by the
fail-closed reads above. Both roles are operationally tenant-scoped
everywhere (`requireTenantAdmin`/`requireEventAdmin`, and every
`resolveTenantScope` call), so a row without one is the same "should never
exist" state, stopped one step earlier. `SUPER_ADMIN` (platform-wide by
design) and `EVENT_VENDOR` (scoped by `VendorSpaceUser` membership, not
`tenantId`) are exempt on purpose — see `ROLES_REQUIRING_TENANT`'s own
comment. Existing rows are never touched by this; it only gates new ones.

**The assignment lock — one rule for every resource with assignments.**
For a locked role, a user with **no** assignments of a kind sees **every**
resource of that kind in their tenant; a user with **any** sees **only**
those. Anything else is a 404, the same as another tenant's record. It
only ever narrows what tenant scoping already allows; it never replaces
it. Written once, `createAssignmentLock`
(`shared/utils/assignment-lock.util.ts`), and instantiated per resource:

- **Events** (`event-assignment-lock.util.ts`): `EVENT_ADMIN` locked by
  `EventAssignment` rows. `TENANT_ADMIN` and `SUPER_ADMIN` are never
  locked. Enforced in exactly one place, `event.service.ts`'s
  `resolveEventScope`, which every event lookup (`getById`, `getScoped`,
  `getScopedWithPass`) and the list (`getAll`) goes through, and through
  those every event sub-resource: days, program, guests, invites, RSVP
  fields and responses, check-in, Memory Hub, Event Pass, tickets and
  purchases, invitation design, uploads. `/api/guests/:id`, which has no
  event in its URL, calls `resolveEventScope` directly. Never build an
  event `where` anywhere else.
- **Vendor spaces**, later: `EVENT_VENDOR` locked by `VendorSpaceUser`,
  through another `createAssignmentLock` call. This replaces the earlier
  vendor-visibility convention ("a member, or an unassigned space in their
  tenant") as the pattern for both spaces. Not switched over yet (vendors
  are off for the pilot): vendor spaces still enforce membership only
  (`getSpaceForViewer`), and services and products have the same gap.
  Since 2026-12-14 the membership check is one rule with the organisation
  in it, and services and products are held to the URL's space (see the
  vendor admin rule in "Project rules").

The lock needs the signed-in user's id, which routers do not thread (they
pass `(role, tenantId)`). `authenticate` puts the viewer in a request
context (`shared/context/request-viewer.context.ts`, `AsyncLocalStorage`),
and the lock reads it there, so no call site can forget to pass it. It
supplies identity only; services still decide on the role and tenant they
are passed. **A locked role with no viewer fails closed**: a lookup 404s
and a list is empty. That covers a script or a test calling a service
directly (wrap it in `runAsRequestViewer`), and a callback API that loses
the async context. Node doesn't guarantee the context through stream-event
callbacks, so wrap one in `bindRequestViewer`, as the guest import route
does for multer (multer kept the context in testing; the bind is
insurance). A new callback-style middleware on an authenticated route
does the same, and gets a test as a locked member.

**Releasing the lock widens access.** Removing a user's **last**
assignment moves them from a few resources to all of them, so it is 409
`ASSIGNMENT_LOCK_RELEASE` unless the request carries `confirmWidening:
true` (`assertReleaseConfirmed`). A row for an archived resource still
counts as an assignment, so archiving someone's last event never widens
them either. A locked member who creates an event (direct create, the
wizard's materialize, or duplicating one) is assigned to it in the same
transaction.

### Guest-facing responses

An unauthenticated or token-authenticated endpoint (RSVP, public event
registration, Memory Hub guest routes, ticket purchase callbacks — any
route without `authenticate`) never returns a raw Prisma row or an
`include` wider than what the page shows. Project an explicit shape by
hand, the way `rsvp.service.ts`'s `validate()` and
`event-public.service.ts`'s `toPublicView` already do. A raw
`Invite`/`TicketPurchase`/`MemoryItem` row carries fields a guest must
never see — `editToken`, `createdBy`/`updatedBy`,
`commissionCents`/`ticketPriceCents`/`paymentRef` — and a field added to
the model later leaks automatically unless the projection is an explicit
allowlist, not a spread of the row. Found leaking on `rsvp.service.ts`'s
`submit()` and `memory-hub.service.ts`'s `createGuestItem()` (Security
Sweep Before G3) — both returned the just-written row directly.

**Tier and plan language never reaches guests.** A guest route (no
`authenticate`) never surfaces a subscription tier name, "plan",
"upgrade", or a storage/limit figure derived from billing — that
language only means something to an organiser looking at a pricing
page. Where an organiser-facing error names the plan
(`memory-hub-tier-enforcement.util.ts`'s `assertMemoryHubAccessible`/
`assertMemoryHubQuotaAvailable`, `memory-hub.service.ts`'s
`assertItemAcceptableOrDestroy`), the guest-facing call site passes
`audience: 'guest'` for wording with none of that in it — e.g. "This
event's photo album is full, so new photos can't be added right now."
instead of naming a plan and its MB ceiling. A guest-facing
**availability** endpoint (POST `/api/rsvp/program`, POST
`/api/memory-hub/guest-view`) goes further and gives no reason at all —
`{ available: false }` covers every blocked state (cancelled event, no
program/hub, unpublished, not yet open, tier without the feature)
identically, so the response itself can never leak which one applies.
The product's own internal name for a feature is billing/organiser
vocabulary too, same as a tier name — a guest sees "photo album", never
"Memory Hub" (`memory-hub.service.ts`'s `requestGuestUploadSignature`/
`createGuestItem`, `memory-hub-tier-enforcement.util.ts`'s
`assertMemoryHubAccessible`); the organiser-facing branch of the same
functions keeps saying "Memory Hub".

**The share-link gallery is for anyone holding the link.** `GET
/api/memory-hub/:shareToken` (`memory-hub.service.ts`'s `viewByShareToken`)
reaches whoever the link was forwarded to, not only guests, so:
- **Only what the gallery page uses** (the frontend's
  `public-memories-page`): `eventName`, `isOpen`, `isCancelled` and the
  items, each `id`, `mediaUrl`, `mediaType` and `caption`
  (`toGalleryItem`). No hub title or description, no host name, no
  `createdAt` (the server orders them, newest first). A field the page
  starts showing is added then, not before.
- **No uploader name at all**, guest or organiser. Guest-view
  (`toPublicItem`) still shows a display name, to invited guests only.
- **A plan without Memory Hub answers as an unknown link.** The event's
  entitlement (an Event Pass included, `isMemoryHubTierEnabled`) is checked
  on every view; without Memory Hub it is the same 404 as an unknown,
  revoked or archived token, so a link holder learns nothing about the
  organiser's billing.
- **An archived event answers as an unknown link** too, from the moment it
  is archived (`findByShareToken` requires a live event), not only once its
  media is purged. Until 2026-10 the gallery kept serving an archived
  event's photos.
- **The 404 assumes no viewer:** "This link isn't active."
  (`INACTIVE_SHARE_LINK_MESSAGE`), never "ask the organiser".
- **Videos only while `memoryHubVideo` is on.**
- **600 requests / 5 minutes per IP** (`memoryHubGalleryLimiter`,
  `MEMORY_HUB_GALLERY_REQUESTS_PER_5_MIN`; it was 60). There is no
  per-person credential to key by, since every viewer holds the same
  token. The link is usually posted to a group chat at the event, so a
  whole room opens it at once on the venue Wi-Fi as one IP; one page open is
  one request (the photos come from Cloudinary), and 60 refused the 61st
  guest. A lower limit does nothing against scraping, since one response is
  the whole gallery; it only bounds load.

**Guest rate limits are keyed by credential, not by IP, whenever the
credential is available.** The Memory Hub guest upload endpoints
(`guest-upload-signature`, `guest-items`) used to be keyed purely by
IP — wrong for the identical reason `/exchange-session`'s limiters
are not (see "Session and tokens" below): guests at one venue's WiFi,
or on South African mobile networks behind one shared carrier-grade
NAT IP, all present as ONE IP, so an entire event shared a single
~10-photos-per-5-minute budget, nothing to do with abuse.
`memoryHubGuestUploadLimiter` is now keyed by the SHA-256 hash of the
invite **token** from the request body (never the raw token, same "a
rate limiter's own in-memory store must not hold a live credential as
a literal key" rule as the device-token limiter) — 60 requests / 5
minutes **per invite**, so one guest's budget is never affected by how
many others share their network. `memoryHubGuestUploadIpLimiter` sits
alongside it as the abuse backstop a per-credential limiter alone can't
provide (a script minting a fresh token per request would get a fresh
per-invite budget every time) — 100 **failed** requests / 5 minutes per
IP, `skipSuccessfulRequests`, generous enough that real multi-guest
traffic on a shared IP never approaches it. The budget itself is never
hardcoded on the frontend — `POST /api/memory-hub/guest-view`'s
`limits.uploadRequestsPer5Min` reports the same constant the limiter
enforces (`upload-constants.ts`'s
`MEMORY_HUB_GUEST_UPLOAD_REQUESTS_PER_5_MIN`). The same `limits` carry
what may be uploaded right now (`videosAllowed`, `videoMaxBytes`,
`allowedFormats`), so the picker never offers a file the signature refuses.

**Guest-view is limited per invite too** (`memoryHubGuestViewLimiter`, 60 /
5 minutes per invite, `MEMORY_HUB_GUEST_VIEWS_PER_INVITE_PER_5_MIN`, keyed
by the SHA-256 of the invite token; with no token, the IP through
`ipKeyGenerator`). It fires when a guest opens their page, and at the event
that is a whole room on the venue Wi-Fi at once; keyed by IP (60/5min, as
it was) the 61st guest's photo tab failed to load. The page asks once per
open, so 60 per invite leaves a household sharing one invite on several
phones far below it, and no guest less room than they had per IP. Its
backstop is its own `memoryHubGuestViewIpLimiter`: 100 **failed**
requests / 5 minutes per IP, `skipSuccessfulRequests`, for the same
made-up-token-per-request reason as the upload backstop, and never
sharing the upload limiters' budgets. **The guest's Program tab works the
same way** (`POST /api/rsvp/program`: `rsvpProgramLimiter`, 60 / 5 minutes
per invite, `RSVP_PROGRAM_VIEWS_PER_INVITE_PER_5_MIN`, keyed by the SHA-256
of the invite token; backstop `rsvpProgramIpLimiter`, 100 failed / 5
minutes per IP), for the same room-on-one-Wi-Fi reason, each with its own
budget.

Public self-registration has no credential before it succeeds, so it is
limited three ways: per **email** (5 an hour, keyed by the SHA-256 of the
normalised address, never the address: a repeat registration re-sends
that person's link, so this stops anyone flooding an inbox from many
IPs), per **IP** (500 per 15 minutes, `PUBLIC_REGISTRATIONS_PER_IP_PER_15_MIN`,
counting successes, since every success writes a guest and sends an
email), and per **event** (300 per 5 minutes,
`PUBLIC_REGISTRATIONS_PER_EVENT_PER_5_MIN`, a pace guard against a script
spread across many IPs). Both are sized for a company's staff registering
from one office network: a 300-person office in the first 15 minutes, at
about 1.5 attempts each (a mistyped address, a refused domain, a double
tap), is ~450 requests from one IP, front-loaded after one all-staff email
(~180 in the first five minutes, ~90 in the peak minute). The old 30 per 15
minutes refused the 31st colleague and 30 a minute refused the burst; a
5-minute window absorbs the burst while the sustained pace stays at 60 a
minute. What bounds a script's total is still the event's cap, its allowed
domains and the per-email limit. The per-email limiter's fallback for a
request with no email is the IP through `ipKeyGenerator`, like every other
IP key: **every custom `keyGenerator` that reads `req.ip` calls
`ipKeyGenerator` itself**, inline, so an IPv6 visitor can't step around a
limit by moving within their /56. express-rate-limit checks each
keyGenerator's own source for it when the limiter is created and logs
`ERR_ERL_KEY_GEN_IPV6` otherwise; that warning must never appear at
startup. Forgot password's per-email limiter (`forgotPasswordEmailKey`, 3
per 15 minutes) works the same way: the SHA-256 of the normalised email,
or for a request with no email its IP through `ipKeyGenerator`. A shared
fallback bucket (it used to be one `'unknown'` key for every email-less
request) lets one caller refuse everyone else.

**Document uploads** (see "Document fields") follow the same two shapes.
`POST /api/rsvp/documents`: per invite, 20 / 5 minutes
(`documentUploadInviteLimiter`, `GUEST_DOCUMENT_UPLOADS_PER_INVITE_PER_5_MIN`,
the SHA-256 of the token; it runs after the file is read, since the token
is in the multipart body), behind an IP backstop of 100 failed / 5 minutes
(`documentUploadIpLimiter`, before the file is read). `POST
/api/public-events/:shareToken/documents`: registration's numbers with their
own budgets, 500 / 15 minutes per IP (`registrationDocumentIpLimiter`) and
300 / 5 minutes per event (`registrationDocumentEventLimiter`), both before
the file is read.

**RSVP submit is limited per invite** (`rsvpSubmitInviteLimiter`, 20 an
hour, every request counted, keyed by the SHA-256 of the invite token).
It bounds how fast one invite can test addresses through the email-change
refusal (see "Guest contact"). Per invite and not per IP, for the shared-IP
reason above; 20 because a guest replies once and edits rarely, and the
frontend submits once per tap, never on its own.

**The invitation page's QR code** (`POST /api/rsvp/qr`, `{ token }`, so
the token stays out of URLs and logs; `rsvp.service.ts`'s `getInviteQr`).
The page shows "Continue on your phone" on wide screens with the same code
as the guest's emails (see "The guest's QR code" under Email): `{ url,
image, width, height }`, `url` the guest's own link, `image` a
`data:image/png;base64,` PNG of exactly that link, 320 × 320. Refused as the
page itself is (`validate`): no token is 400 "token is required"; an
unknown token, or a removed, pending or declined guest's, the standard 404
with the page's own words (`findTokenForQr` uses `INVITE_TOKEN_USABLE`,
`findByToken`'s `where`); an archived event, the page's 410. The code is
built from the invite's stored token, so it can only be the caller's own.
**Never cached**: `Cache-Control: no-store`, and nothing on the server
keeps a drawn code, so no one guest's code can reach another. Limited per
invite like the program, with its own budgets: `rsvpQrLimiter`, 60 / 5
minutes per invite (`RSVP_QR_VIEWS_PER_INVITE_PER_5_MIN`, the SHA-256 of
the token), behind `rsvpQrIpLimiter`, 100 failed / 5 minutes per IP.

### Client-supplied Cloudinary assets

**A client-supplied Cloudinary publicId is accepted only through its
StoredFile** (`storedFileService.acceptUpload`, see "Storage"): a row this
server wrote when it signed the upload, of the right kind and resource type,
for this exact tenant and event (a cover: for this event, or for none yet),
still unsaved (SIGNED or UPLOADED; a cover held by this very wizard draft
too). Anything else (another owner's upload, one signed for another event,
one never uploaded) is **422 `UPLOAD_NOT_FOUND`** on every route (covers,
Memory Hub for organisers and guests, designs, logos), with the route's own
words (`uploadNotFound`), and **nothing is requested for deletion**: another
owner's file is never this request's to delete. A route's own invalid code
(a logo's `FEEDBACK_LOGO_INVALID`) is only for something else wrong with
it, such as a link that isn't its own. PublicIds are readable in
any Cloudinary URL, which every guest sees, and this server holds the API
secret, so a folder match alone proves nothing. The URL stored beside it is
still tied to exactly that publicId by `isCloudinaryDeliveryUrlFor`,
checked first, so a mismatched pair is refused before anything else: Memory
Hub items, designs, logos and covers (an event's `coverImageUrl`, checked
whenever it or the cover's public id changes, on create, update, the full
update and the wizard's materialize; 422). An id
already stored on a record is not re-checked when re-sent unchanged. An id
already stored is checked against its owner's folders before it is ever
sent to Cloudinary (`isSignedPublicIdInAnyFolder`, this environment's
folder or the legacy one) by the purge, the download and documents.

### Private storage: guests' documents

**A file a guest uploads for a DOCUMENT question is never publicly
reachable.** A proof of payment can hold bank details, so unlike every other
upload it never goes browser-to-Cloudinary with a signature: the browser
sends it to this server, which checks it (see "Document fields") and
stores it itself (`uploadPrivateRawAsset`,
`shared/cloudinary/cloudinary-private-asset.util.ts`) as a `raw` asset of
delivery type **`private`**, in the event's own documents folder
(`guestDocumentFolder`: `<env>/t/<tenantId>/e/<eventId>/document`; before
2026-11, `eventgenie/<tenantId>/documents/<eventId>`), its StoredFile
written before the file is sent (see "Storage"). No delivery URL
serves a private original, and none is ever stored or returned. The only
way to read one is a **signed Cloudinary `download` link that expires
after 5 minutes** (`buildPrivateDownloadUrl`), minted per view for an
organiser who can open the event, never stored, never emailed, never in
the export. Deleting one names its type: `destroyAssets(ids, 'raw',
'private')`. The public id is `<folder>/<uuid>/<safe name>.<ext>` (the safe
name is what the download is called), checked with
`isGuestDocumentPublicIdInAnyFolder` (this environment's folder or the
legacy one) before any delete or link. A new kind of
sensitive upload follows the same path; it never gets a public URL "for
now".

### Storage

Storage is a selling point, so **every file this app puts in Cloudinary
has a record, and is deleted only through it** (`src/modules/storage/`).

- **One record per file: `StoredFile`.** `publicId` (unique),
  `resourceType` (IMAGE, VIDEO, RAW), `deliveryType` (UPLOAD, PRIVATE,
  AUTHENTICATED),
  `kind` (COVER, MEMORY_ITEM, INVITATION_DESIGN, FEEDBACK_LOGO,
  GUEST_DOCUMENT, and for a CANVAS design DESIGN_ASSET, an image placed in
  it, and DESIGN_RENDER, its rendered card; for a starter design
  STARTER_ASSET and STARTER_RENDER, with `starterId`; GUIDE_VIDEO, a Get
  Started Guide video; ACTIVITY_PROOF, an invoice or proof on a budget
  entry, with `activityEntryId`), `cloudName` (its Cloudinary account; null: the main
  one), `tenantId`, `eventId`, `draftId` (a wizard draft
  holding a cover), the uploader (`uploadedByUserId` or
  `uploadedByInviteId`), `bytes` and `format` (Cloudinary's, never the
  browser's), `status`, timestamps, `deleteAttempts`,
  `nextDeleteAttemptAt`, `lastDeleteError`, `legacy`. Status only moves
  forward: **SIGNED → UPLOADED → ATTACHED → DELETE_REQUESTED → DELETED**.
  The row is written **when the upload is signed**
  (`storedFileService.signUpload`; a guest document: before it is sent),
  so a file whose save never happens still has one. Owners point at it:
  `Event.coverFileId`, `MemoryItem.storedFileId`,
  `InvitationDesign.storedFileId` (an UPLOAD's image),
  `InvitationDesign.pngStoredFileId` (a CANVAS design's card),
  `EventFeedback.logoFileId`, `GuestDocument.storedFileId`,
  `GuideVideo.storedFileId`, `ActivityBudgetProof.storedFileId`. A CANVAS
  design's images have no pointer: they are the event's ATTACHED
  DESIGN_ASSET files (one active design per event). Attaching is a conditional write, so one
  upload can't be saved twice (409 `UPLOAD_ALREADY_USED`, "This upload has
  already been saved.": the other save happened). A new kind of
  upload gets a kind here, signs through `signUpload` and saves through
  `acceptUpload`; it never signs its own.
- **Paths are fixed by the owner alone** (`upload-folders.ts`):
  `<env>/t/<tenantId>/e/<eventId>/<kind>/<uuid>` for an event's files
  (`cover`, `memory`, `design`, `document`, `design-asset`, `design-render`) and
  `<env>/t/<tenantId>/<kind>/<uuid>` for a tenant's (`feedback-logo`, and
  `cover` for a cover uploaded before its event exists: the wizard, a new
  event; its row is tied to the event when the event is created), and
  `<env>/platform/starters/<starterId>/<asset|preview>/<uuid>` for the
  platform's own (a starter design's: its rows held by the internal
  e-velope organisation, no event; see "Invitation designs: starter
  designs"), and `<env>/platform/guide/<uuid>` for the Get Started Guide's
  videos (also the internal organisation's), and
  `<env>/t/<tenantId>/a/<activityId>/proof/<uuid>` for an activity's proofs. Nothing depends on any other file existing. `<env>` is **`STORAGE_ENV`**: `dev`,
  `staging` or `prod`, required, checked at startup (`server.ts` refuses
  to start without it) and again whenever anything is signed. Dev and
  staging share one Cloudinary account; prod has its own. Files stored
  before 2026-11 keep their legacy paths (`eventgenie/<tenantId>/...`) and
  are never moved or renamed.
- **Sizes are Cloudinary's, never the browser's.** The `bytes` a browser
  sends with a cover, design, logo or Memory Hub item is accepted and
  ignored. The size checked (and stored on a Memory Hub item, and counted
  in the quota) comes from Cloudinary's signed upload notification when it
  has arrived (`POST /api/storage/cloudinary/notifications`, verified by
  `X-Cld-Signature` over the raw body, timestamp within 2 hours), else from
  one `explicit` call at save (the Upload API: signed, not rate-limited,
  unlike the Admin API's per-asset lookup). Over its kind's limit, or over
  the quota: refused and requested for deletion. Cloudinary unreachable:
  503 `UPLOAD_NOT_READY`, the file left for a retry. A signature never
  used: 422 `UPLOAD_NOT_FOUND`, its row closed. The notification is signed
  into every upload only when `STORAGE_NOTIFICATION_URL` is set, because
  the browser must then post that field too: the signature response's
  `params` holds every field to post, and the frontend must send exactly
  those before the variable is set. Its value is the webhook route on the
  environment's own API domain:
  `https://dev.api.e-velope.co.za/api/storage/cloudinary/notifications`
  (dev), `https://e-velope-staging.onrender.com/api/storage/cloudinary/notifications`
  (staging), `https://prod.api.e-velope.co.za/api/storage/cloudinary/notifications`
  (prod).
- **Deleting is only ever a request**, recorded in the same transaction as
  the change that made the file unwanted (`storedFileService.requestDeletion`).
  **The storage worker does the deleting** (`storage-deletion.worker.ts`,
  every minute, started by `server.ts` only): files marked
  DELETE_REQUESTED, a batch of 100 at a time grouped by resource and
  delivery type, each by its exact public id through the Upload API's
  `destroy` with `invalidate` (the CDN copy goes too). Never by folder.
  "Not found" is done. A failure is retried with backoff (1, 2, 4 ...
  minutes, at most 6 hours apart) and never given up; Sentry hears on the
  3rd failure in a row and every 10th after (ids only, never a public id,
  which can carry a document's file name). Each batch is a lease taken
  with `SKIP LOCKED` in a materialized CTE (`claimDue`; see "Claim queries"
  under Migrations and the databases), so servers never take the
  same file and a batch is never more than its limit. **It is the one
  deletion path** (since Round B, 2026-11): guests' documents (the worker
  marks the `GuestDocument` deleted with its file), an archived event's
  Memory Hub media and every retention rule below request deletion and the
  worker deletes. Where someone is waiting on it (a replaced document, an
  event deleted, a purge, a release) the caller also asks for it at once
  (`storageDeletionWorker.deleteNow`, claimed in batches of 100, never
  throwing); what isn't done then, the worker does. A file whose owner has
  no `StoredFile` (an unmatched legacy item) gets a legacy row first
  (`storedFileService.ensureRecorded` / `requestItemFiles`).
- **Only the current file is kept.** Replacing or clearing a cover (the
  event form, the full update), an uploaded design (or switching it to a
  CANVAS design) or a feedback logo requests the old file's deletion with
  the save. A
  CANVAS design's save requests its replaced card and every image of the
  event's design it no longer uses; switching away from CANVAS, or resetting
  to default, requests all of them. A
  wizard draft holds the cover its payload names (ATTACHED, `draftId`);
  a cover it stops naming is requested, discarding the draft (or its
  expiry) releases its
  cover, and materialising hands the cover to the event. The browser
  releases an upload it won't save (another cover picked, an upload
  cancelled) with `POST /api/storage/files/release` `{ publicId }`
  (organiser) or `POST /api/storage/files/guest-release`
  `{ token, publicId }` (guest): only the uploader's own SIGNED or UPLOADED
  file, deleted at once; anything else is 404 `UPLOAD_NOT_FOUND`.
- **Wizard drafts expire.** A draft untouched for 30 days
  (`DRAFT_EXPIRY_DAYS`, `event-draft.service.ts`; every autosave touches
  it) is deleted by the storage sweep, and the cover it holds is requested
  for deletion in the same transaction. A draft saved again in the meantime
  is kept (the delete is conditional on it still being untouched). Every
  draft read or saved (`GET`/`PUT /api/event-drafts/current`) carries
  `expiresAt`; the wizard shows it and keeps no copy of the 30 days.
- **Uploads never saved are swept**: SIGNED or UPLOADED files still
  unattached 24 hours after signing are requested for deletion by the
  storage sweep; **an image uploaded in the design editor (DESIGN_ASSET, and
  a starter's STARTER_ASSET) after 7 days** (`DESIGN_ASSET_UNSAVED_AFTER_MS`), since a design is often
  worked on over a weekend before it's saved (one gone is 422
  `UPLOAD_NOT_FOUND` at save). A guest document with its `GuestDocument` row is the
  documents sweep's; one whose row was never written (its upload failed or
  timed out, or the row's write did) is this one's.
- **Deleting an event** requests every upload signed for it and never
  saved, in the archive's own transaction. Everything saved waits 30 days
  and goes with the archived-media purge, after its reminder: its cover and
  uploaded invitation design, or a CANVAS design's images and card (the
  purge then clears the event's cover fields and archives the design), its
  Memory Hub photos and videos and its
  guests' documents (see "Archived events: Memory Hub retention"; until
  2026-11 the cover, design and documents were deleted at once). Restoring
  before the purge brings the event back with all of them. A cover or
  design replaced while the event is live is still deleted at once (above). A feedback
  logo is the company's and stays. Restoring the event never brings a
  deleted file back. An upload signed before the event was deleted and
  saved after is requested for deletion, organiser or guest.
- **Existing files** got legacy rows from the migration
  (`20261105090000_stored_files`) for every file a record referenced, so
  they are deleted properly from now on. Nothing was deleted by it. Files no
  record references are left alone.
- **Copying a file** (a duplicated event's cover and uploaded design, and a
  CANVAS design's card and images, `storedFileService.copyFile`) makes a new, independent file in the new
  owner's own folder, never a shared one: its row is written (SIGNED)
  before Cloudinary is asked, Cloudinary copies the source by its delivery
  URL (`copyAssetFromUrl`, `overwrite: false`), and the row becomes UPLOADED
  with Cloudinary's size, then ATTACHED inside the write that creates its
  owner. A source already gone (its row DELETE_REQUESTED or DELETED, or
  Cloudinary no longer has it) gives no copy and no error. Cloudinary
  failing is 503 `FILE_COPY_FAILED`, the started copy requested for
  deletion. Deleting or replacing either file never touches the other.
- **The weekly reconciliation** (`storage-reconciliation.service.ts`,
  claimed once per ISO week) lists this environment's prefix in Cloudinary
  (Admin API, read-only) against `StoredFile`: orphans (no row, or a row
  that says DELETED), rows whose file is missing, and size differences
  (legacy rows checked against the legacy prefix, never called orphans,
  since dev and staging share it). A report only: **it never deletes**.
  Super admins read it: `GET /api/admin/storage/reconciliations` (latest
  20, totals), `GET /api/admin/storage/reconciliations/:id` (with details,
  each list capped at 200, a document's file name never shown), `POST` to
  run one now; the global 404 for everyone else.
- **Behind `storageDeletion`** (on unless switched off): off, the worker
  deletes nothing (documents and the archived-media purge included: a purge
  then stays incomplete, "Waiting for the storage worker"); requests keep
  being recorded and are deleted once it is back on.
- **Retention rules** (`src/modules/storage-retention/`; the sweep every
  15 minutes, started by `server.ts` only, five minutes after startup).
  Each only requests deletion, in the transaction of its own claim; the
  worker deletes:
  - **Rejected and removed Memory Hub items: 7 days later**
    (`MEMORY_ITEM_DELETION_DAYS`, `memory-hub/memory-item-retention.util.ts`).
    Rejecting records `MemoryItem.rejectedAt` (rejecting again keeps the
    first time), removing (`DELETE .../items/:id`, an archive) records
    `removedAt`; approving clears `rejectedAt`, restoring clears
    `removedAt`. Both set: whichever came first. The claim marks the item
    purged (and archived) in one `UPDATE … RETURNING` whose WHERE re-checks
    the rule, and requests its file in the same transaction; approve and
    restore are conditional on `purgedAt` being null, so of a race exactly
    one wins. After the claim, approving or restoring is **409
    `MEMORY_ITEM_DELETED`**. Every item the organiser sees (the list, the
    detail, approve, reject, remove, restore) carries **`deletesAt`** (null
    when kept, and while `storageRetention` is off); the removed items still
    restorable are listed by `GET .../items?removed=true`. Items already
    rejected or removed got the migration's time (`20261106090000_storage_rules`).
  - **Guests' documents of an archived guest, invite or DOCUMENT question:
    when the event finishes** (the end of its last live day,
    `eventFinishesAt`, the rule `resolveEffectiveStatus` uses). Archiving
    any of them deletes nothing, and restoring before the finish brings the
    documents back. The claim (`EventDocumentPurge`, reason
    `ARCHIVED_AT_FINISH`, once per event) is taken under the event's row
    lock, re-checks that the event has finished, and requests only the
    documents whose owner is archived at that moment; guest and invite
    restores take the same lock, so a restore during the sweep keeps them.
    Archived after the finish: they go with the 90-day rule.
  - **A cancelled event's documents: 30 days after cancelling**
    (`Event.cancelledAt`, set by cancel; events already cancelled got the
    migration's time), every one, archived guests' included.
  - **A finished event's documents: 90 days after the finish**, every one
    left. Whichever deletion comes first (this, the finish rule, the
    cancel rule, an archived event's purge) wins: each requests only what
    is still kept.
  - **An archived event's documents: with its Memory Hub media**, 30 days
    after archiving, after the purge's reminder (see "Archived events:
    Memory Hub retention"). The purge requests them only with
    `storageRetention` on and past the floor below; a purge that ran
    without them leaves them, and this sweep requests them once it may
    (`findPurgesWithDocumentsLeft`: documents uploaded before a begun
    purge, still kept; reported as `archivedEventDocuments`).
  - **The organisers are emailed 7 days before** the 30- and 90-day
    deletions (see "Email"), claimed once per event and rule
    (`DocumentPurgeReminderClaim`) before it is sent, only while documents
    are kept. **The deletion never runs until a week after its reminder**
    (`documentPurgeDueAt`): a late reminder moves the date, as the
    archived-media purge's does.
  - **Behind `storageRetention`** (on unless switched off): off, none of
    these deletes anything or emails anyone, and no countdown is reported.
    The clocks keep being recorded.
  - **Never a deletion without a full countdown.** The sweep records when
    it last ran with the flag on (`StorageRetentionState`,
    `retention-state.util.ts`). Finding that run more than 6 hours old
    (`RETENTION_RESUME_GAP_MS`: the flag was off, the server down, or it is
    the first run after deploy), it records a **resume**, and no rule
    deletes anything until 7 days after it: every deletion is due at the
    later of its own date and the resume + 7 days, and every `deletesAt`
    and reminder date says so (with the last run stale and the sweep not yet
    run, a read reports now + 7 days). Reminders still go during the week.

### Email

**Every email is rendered by one layout,** `renderEmail`
(`shared/messaging/email-layout.ts`), and sent by the email engine
(`shared/messaging/email.engine.ts`): `sendEmail` for one message,
`sendEmailBatch` for many. Never call Resend directly, and never
hand-write email HTML.

**Guest sends: batched, or queued when they carry the QR code.**
Announcements and the cancellation email (and the other many-recipient
sends: feedback request, retention reminders) go through `sendEmailBatch`,
in the request: Resend's batch endpoint, up to 100 emails per call
(`RESEND_BATCH_LIMIT`), one call after another. Permissive validation: an
email Resend refuses fails alone, by its index, and the rest of its batch
goes; a batch call that is refused or throws fails exactly that batch's
emails, and the next batch still goes. **Invitations and reminders can't be
batched**: each carries the guest's QR code as an inline attachment (see
"The guest's QR code" below), and Resend's batch endpoint takes no
attachments, inline ones included ("The attachments field is not supported
yet"; the SDK's `CreateBatchEmailOptions` omits it). One call per email is
too slow to hold a request open (6 a second: 300 guests, 50 seconds), so
they are **queued and sent in the background** (see "Invitations and
reminders go out in the background" below). Either way each email is its
own message to one guest, with their own link, From and Reply-To, and every
guest's success or failure is recorded (delivered, reminder log and
cooldown, announcement delivery rows). The types hold the line:
`OutgoingEmail` (every builder, and all `sendEmailBatch` takes) has
`inlineImages?: never`; only `OutgoingEmailWithImages` (`sendEmail`,
`sendEmailAttempt`) can carry one. Invitation and reminder texts are queued
beside the emails (see "SMS (SMSPortal)"); registration and auth emails use
`sendEmail`, in the request.

**Invitations and reminders go out in the background** (the `email-send`
module). Send, Resend and Remind queue their emails **and texts**, one
`EmailSendItem` per message under an `EmailSend` (additive migrations
`20261110090000_email_send_queue`, and `20261117090000_sms_queue` for
`channel`, `EMAIL` or `SMS`), and answer at once with the send's id;
nothing is sent in the request. The queue is the database, so a send
survives a restart. What follows describes emails; a text's sending,
"never twice" and outcomes are under "SMS (SMSPortal)". The daily email
limit counts the emails only; texts are counted by the SMS quota or bundle.
- **The worker** (`email-send.worker.ts`, started by `server.ts` only, so
  tests start no timer) runs straight away at startup (whatever a restart
  left), every 5 seconds, and at once when something is queued; it never
  overlaps itself. It takes due emails 20 at a time in one statement
  (`claimDue`: a materialized CTE with `FOR UPDATE SKIP LOCKED`, a 5-minute
  lease, each take an attempt; see "Claim queries" under Migrations and the
  databases), so any number of workers on any number of servers
  never take the same email. An email
  whose lease ran out (a worker died mid-send) is taken again.
- **Each email is built when its turn comes**, from the invite as it is
  then (the guest's days, the event's design, their QR code), one after
  another (~10 ms of synchronous work each), and sent with
  `sendEmailAttempt`: one Resend call, paced by `waitForSendSlot` (one
  schedule shared by the process, at most `EMAIL_SENDS_PER_SECOND` a second,
  default 6: Resend allows 10 a second for the whole team, every key and
  server instance together, and 6 leaves room for what isn't paced).
- **Never the same email twice.** Every Resend call carries the item's own
  idempotency key (`email-send-item/<id>`): an email taken again after a
  crash or restart is the same email to Resend, which sends nothing new
  (`invalid_idempotent_request`, the key used with a different body, counts
  as sent). Queueing (`email-send.service.ts`'s `enqueue`, under the event's
  email lock, the daily-limit claim in the same transaction) leaves out an
  invite whose email of the same kind is QUEUED or SENDING
  (`ALREADY_QUEUED`, with the send that has it) or SENT in the last 10
  minutes (`RECENTLY_SENT`, `DUPLICATE_SEND_WINDOW_MS`): a second press of
  Send or Resend, a double click, or a browser retrying the request sends
  nothing twice. A partial unique index (one QUEUED or SENDING item per
  invite and kind) backs the first rule up in the database. After the
  window a deliberate re-send goes as it always did. Reminders also keep
  their cooldown, claimed when queued.
- **Outcomes.** Sent: an invitation marks the invite delivered, a reminder
  writes its `InviteReminderLog` row as whoever pressed Remind. A 429,
  Resend's own trouble (5xx), a concurrent call with the same key or no
  answer is retried: back to QUEUED, 30 seconds then doubling, up to 5 calls
  (`EMAIL_SEND_MAX_ATTEMPTS`). Anything else (an invalid address) is FAILED
  at once, as is the 5th failure. **SKIPPED** when no longer needed as its
  turn comes: the guest or invite removed, a registration not approved, the
  event no longer published and private (cancelled, completed, archived),
  or for a reminder the guest answered or replies closed. A reminder that
  fails or is skipped gives its cooldown back (only if still the one it
  claimed); a failed one is logged as failed.
- **Progress**: `GET /api/events/:eventId/invites/sends/:sendId`
  (organisers of the event, tenant-scoped like every invite route; 404
  otherwise) answers `{ id, kind: 'INVITATION' | 'REMINDER', createdAt,
  total, queued, sent, failed, skipped, sms: { sent, delivered,
  undelivered, awaitingReport }, done, finishedAt, failures,
  skippedGuests, undeliveredTexts }`. The counts cover emails and texts
  together; `sms` breaks down the texts that went by their delivery
  reports. `queued` counts waiting and in flight; `done` is `queued ===
  0`; `failures`, `skippedGuests` and `undeliveredTexts` are `{ guestId,
  name, contact, channel: 'EMAIL' | 'SMS', reason }` (`contact` the
  email, or the phone for a text), the reason in words.
  `undeliveredTexts` are the `sms.undelivered` texts: they went (counted in
  `sent`, never in `failures`) but their delivery report said they didn't
  arrive; `channel` is always `'SMS'` and `reason` the report's in words
  (the item's `deliveryError`, the same words as the guest's
  `smsStatusReason`). It fills as reports come in, so it can grow after
  `done`.
- **What the buttons answer.** `POST /invites/send`: `{ totalSelected,
  sendId, queued, sent, failed, failures, skipped, skippedGuests }`:
  `sendId` the new send (null if nothing was queued), `queued` its emails
  and texts, `sent` always 0 (kept for the shape), `failed`/`failures` the
  texts refused before queueing (`{ guestId, name, contact, reason, code }`,
  code `SMS_UNAVAILABLE` or an `SMS_NUMBER_*`), `skippedGuests`
  `{ guestId, name, contact, reason: 'ALREADY_QUEUED' | 'RECENTLY_SENT',
  message, sendId }`, or a guest who can't be sent to (below) with
  `sendId: null`. `POST /invites/remind`: as before plus `sendId` and
  `queued`; `queued + sent + failed + skipped === totalSelected` (each
  guest selected counted once). `POST
  /invites/:id/resend`: `{ guestId, name, contact, deliveryMethod, status:
  'QUEUED' | 'ALREADY_QUEUED' | 'RECENTLY_SENT' | 'FAILED', sendId,
  reason?, code? }` (FAILED only for a text refused before queueing, with
  its code; until 2026-11 a text was SENT or FAILED in the request).
  The daily limit is claimed for the emails queued only; refused, nothing
  is queued (429 `EVENT_EMAIL_DAILY_LIMIT`, as before).
- **A selection with guests who can't be sent to** (Send, a re-send of a
  selection, which is the same request, and Remind with `guestIds`;
  `invite-selection.util.ts`'s `sortOutUnsendable`). Everyone who can be
  sent to goes; each who can't is left out and listed in `skippedGuests`
  as `{ guestId, name, contact, reason, message }`, named by name and
  contact (email, else phone, else empty for a plus-one), never an id in
  the words. `reason`, first that applies: `NOT_IN_EVENT` (a guest of
  another event the caller can see), `REGISTRATION_DECLINED`, `ARCHIVED`
  (removed from the guest list), `PLUS_ONE`, `PENDING_APPROVAL`,
  `NO_INVITATION` (every invite of theirs archived). A Send of only such
  guests is 200 with nothing queued; a Remind with nobody left to remind is
  the 422 it always was, its message counting these reasons too, each in
  the singular or plural to agree with its number, as the reminder rules'
  own are ("1 was removed from the guest list", "2 are guests of another
  event", "1 has already responded"; `countPhrase`). **An id the caller can't reach** (no such
  guest, another tenant's, also for a `SUPER_ADMIN`, or an event the
  assignment lock hides) refuses the whole request: 400
  `GUEST_SELECTION_UNKNOWN`, "N of the selected guests aren't on your guest
  lists, so nothing was sent", naming nobody and no id, the same for all
  three so none can be told apart. Until 2026-11 any one such guest refused
  the whole send, and the message listed database ids.

A builder describes its message
as blocks of **plain text** (`seal`, `eyebrow`, `title`, `paragraph`,
`message`, `image`, `details`, `code`, `button`, `qr`). `message` is an
organiser's own multi-line words (an announcement, a cancellation note):
left-aligned, escaped like everything else, its line breaks turned into
`<br>` only after escaping. The layout turns the same blocks
into the HTML part and the plain-text part, so the two always match.
`sendEmail` requires `text`, so no email leaves without a plain-text part.
Builders: `invite-message.util.ts` (invitation, reminder, registration,
announcement, cancellation),
`auth-email.util.ts` (sign-in code, password reset),
`user-invite-email.util.ts` (team invitation),
`feedback-request-email.util.ts` (the feedback request) and
`media-purge-reminder-email.util.ts` (an archived event's photos about to
be deleted) and `document-purge-reminder-email.util.ts` (a cancelled or
finished event's guest documents about to be deleted).

**Escaping lives in the layout.** Every text and every URL in a block goes
through `escapeHtml` (`shared/utils/html.util.ts`) on its way into the
HTML, attribute values included. That covers organiser-typed values (event
name, host name, day label, venue, address, design alt text) and
guest-typed ones (a name captured at RSVP). Builders pass raw text and
never markup: an event named `<script>...</script>` must not become live
markup in a guest's inbox, sent under e-velope's own address. A block that
took HTML would bring back the gap the Security Sweep Before G3 found in
`buildInviteEmailHtml`.

**Headers are not HTML.** Organiser text that reaches a header (the
invitation's From name, the subject) goes through `email-address.util.ts`:
control characters, line breaks, Unicode line separators and bidi
overrides become spaces, angle brackets are dropped, the display name is
capped at 60 characters, and `formatFromHeader` always sends it as a
quoted string, with `\` and `"` escaped.

**The layout.** Table layout, inline styles, a 600px column, system serif
and sans-serif stacks (no web fonts, no SVG). Brand blue `#3452E1` for the
one button, ink `#14161F` for text, white card, and these email-only
neutrals: page `#F6F5F2`, muted text `#5C6070`, hairline `#E6E4DF`. A
`<style>` block only adds dark-mode overrides (Apple Mail, iOS Mail,
Outlook.com); everything reads correctly without it. Header:
`e-velope-logo-email.png` shown 200px wide, alt "e-velope". Footer: "Sent
with e-velope · e-velope.co.za" and a line saying why the reader got it.
Every email has a hidden preheader. **Every URL is built from
`FRONTEND_BASE_URL`** (`frontendUrl`, `shared/utils/frontend-url.util.ts`),
including the logo and seal under `<base>/brand/`. The only other URLs in an
email are the ones passed in: a Cloudinary design image and Firebase's reset
link. Never write a domain into an email. The same goes for every other
link the server hands out (payment callbacks; share links go through
`share-url.util.ts`, which uses the share host when `SHARE_BASE_URL` is set
and `frontendUrl` otherwise, see "Link previews and share links"):
`frontendUrl` is the only reader of `process.env.FRONTEND_BASE_URL`, and
a missing, blank or non-http(s) value stops the app at load
(`assertFrontendUrlConfigured` in `app.ts`), never an "undefined/…" link.

**Guest emails (invitation, reminder).** From `"<host name> via e-velope"
<RESEND_INVITE_EMAIL>`, where the host name is `Event.hostName`, falling
back to the event name. Reply-To is the organiser who created the event, so
replies reach a person; there is none if that user is archived. Subjects:
"You've received an e-velope from <host>" / "Your e-velope from <host> is
waiting". **Never "RSVP" in a subject.** Body: the seal, the eyebrow, the
event name in serif, "From <host>" when there is one, the design's image (an
UPLOAD's image or a CANVAS design's card, below), each invited day (date and UTC time via `guest-date.util.ts`,
venue, address, or for an online day "Online" and its link; labelled when
there are several), and one button, "Open
your e-velope", then the guest's QR code (below). The preheader is the event
name, plus the date and venue of the guest's first invited day. A reminder adds the reply deadline when
there is one. **The registration email** (public self-registration, see
"Public events and self-registration") is the same guest email: subject
"You're registered for <event>", eyebrow "You're registered", the days
the registrant said they'll attend, the same one button to their own
invite, and a footer saying they registered themselves. The same email
registering again gets **the re-send**: subject "Your link for <event>",
eyebrow "Here's your link again", a line saying the address was entered
again and that nothing changed if it wasn't them, the same button. Both
go through `inviteDispatchService.sendRegistrationEmail`, so their From,
Reply-To and design image are an invitation's.

**The guest's QR code.** Invitations (a company's year-end function above
all) mostly land on work laptops, but guests take their phones to the
event. The
invitation, the reminder, a single resend and both registration emails (and
an organiser-added guest's invitation sent through registration) end, under
the button, with "Opened this on a computer? Scan to take your invitation
with you." and a QR code of **exactly the guest's own link**
(`buildInviteRsvpLink`, the button's link; `invite-qr.util.ts`). It is
drawn on the server as a PNG (`qr-code.util.ts`: the `qrcode` package,
error correction M, the 4-module quiet zone in the image, 320px shown at
160px, ~3 KB) and sent as an **inline attachment** (`cid:invite-qr`,
`InlineImage`, base64 content), never a hosted image or a `data:` URI:
the link must not travel in an image address, an embedded image shows
without "load images" in Gmail and Outlook, and Gmail drops `data:`
images. The `qr` block puts it on a white panel so it scans in dark mode,
and leaves it out of the plain-text part (nothing to scan there). The
button and its link are unchanged. Announcements and the cancellation email
carry no code. The code opens nothing the link doesn't: a token that stops
working (a removed, pending or declined guest) stops the code with it. The
invitation page gets the same code from `POST /api/rsvp/qr` (see "The
invitation page's QR code" under Guest-facing responses).

**The announcement and cancellation emails** (see "Announcements") are
guest emails too, sent through `inviteDispatchService.sendGuestMessages`
with an invitation's From and Reply-To (`resolveReplyTo`). An
announcement: the organiser's subject as given (header-safe), the seal,
"A message from <host>", the event name, their body as a `message` block,
and the one "Open your e-velope" button to that guest's own invitation.
The cancellation email: subject "<event> has been cancelled", no seal, the
event name, its dates (every live day, labelled when several), the
organiser's note when there is one, and **no button**. A self-registered
guest gets the registration footer line on both.

**The design image** (`invite-message.util.ts`'s `designBlock`) is in the
invitation, the reminder and both registration emails, between the host line
and the days, displayed at 600px with the design's alt text (else
"Invitation to <event>"), and **links to the guest's own invitation** (the
button's link). Until 2026-11 the UPLOAD image was a bare image, not a link.
- **UPLOAD:** its stored URL rewritten to an explicit JPEG
  (`f_jpg,w_1200,c_limit`: at most 1200 wide, never enlarged). A URL not in
  the Cloudinary `image/upload` shape is left out, never sent as it is.
- **CANVAS:** the rendered card (`pngStoredFileId`), built from its public
  id in this account's cloud: `f_jpg,q_auto,w_1080,c_limit/<publicId>.jpg`,
  the card at its real width (1080), **never enlarged** (a "limit" resize,
  as for an UPLOAD; until 2026-11 it was scaled up to 1200), the height
  from the format (4:5 or 9:16). **Never the SVG.** A card counts only while its
  StoredFile is ATTACHED (`design-card-image.util.ts`'s `usableCardFile`);
  with no file, or one requested for deletion or deleted, the email goes
  without a card, exactly as with no design, and
  `invite-dispatch.service.ts`'s `toEmailDesign` logs it once per batch by
  event id only (no guest, no file).
- **Both are shown 600px wide** (the email's column), whatever their size.
- A leftover TEMPLATE row (until the clean-up migration) is no design: the
  email goes without one.

**Never `f_auto` in email**: image proxies fetch with their own `Accept`
header. The announcement and cancellation emails carry no design.

**The team invitation** reads like an auth email (same From, no seal):
subject "You've been invited to join <company> on e-velope", one button
"Accept invitation" to `<FRONTEND_BASE_URL>/join?token=…`, its 7-day
validity, the ignore line. The company name goes through
`sanitizeDisplayName` on its way into the subject.

**The feedback request** (see "Feedback and sharing permissions") reads
like the team invitation: From `"e-velope" <RESEND_FROM_EMAIL>`, no seal,
subject "How did <event> go?" (the event name header-safe), one button
"Share your feedback" to `<FRONTEND_BASE_URL>/events/<id>/feedback`, and a
line that every permission is optional and can be changed later.

**The archived-media reminder** (see "Archived events: Memory Hub
retention") reads like the feedback request: the same From, no seal,
subject "Photos from <event> will be deleted on <date>" (the event name
header-safe, the date UTC through `formatGuestDate`), a line that the event
is archived and its Memory Hub photos and videos will be permanently deleted
on that date, a line to download them first, then, when the event still
has them, "Its cover image and invitation design will be deleted with
them." (or just one of the two), then "The event itself is kept.", the same
in every variant below, and one button "Download your photos" to
`<FRONTEND_BASE_URL>/events/<id>/manage/memories`. With guests' documents
kept (and `storageRetention` on) it names them too: "Photos and documents
from <event> ...", "its Memory Hub photos and videos, and the documents its
guests uploaded,", button "Download your photos and documents" (same
link); documents only: "Documents from <event> ...", "the documents its
guests uploaded", "The event itself is kept.", button "Download your
documents" to `<FRONTEND_BASE_URL>/events/<id>/manage`. Never a count or a
file name.

**The documents reminder** (see "Storage", retention rules) is the same
kind of email: From `"e-velope" <RESEND_EVENT_EMAIL>`, no seal, subject
"Guest documents for <event> will be deleted on <date>"; a line that the
event was cancelled (or has finished), so the documents its guests uploaded
with their replies will be permanently deleted on that date; how to keep a
copy (open the guest list, each guest's details, View on their document);
for a cancelled event, to contact `admin@e-velope.co.za` before then if it
was cancelled by mistake, and for a finished one that deleted documents
can't be recovered; one button "Open the guest list" to
`<FRONTEND_BASE_URL>/events/<id>/manage/guests`. Placeholder wording: the
owner rewrites it; the facts each line carries are the contract.

**Auth emails** use the same layout, calm and functional: no seal, no
wordplay. From `"e-velope" <RESEND_FROM_EMAIL>`. "Your e-velope sign-in
code" (the code, its validity from `OTP_TTL_MINUTES`, the ignore line) and
"Reset your e-velope password" (one "Reset password" button, the link's
1-hour Firebase expiry, the ignore line).

**Firebase email.** Firebase's own email templates and its hosted action
page (`<project>.firebaseapp.com/__/auth/action`) are **not used**: their
settings are locked on our Firebase projects. Every auth email is ours,
rendered by `renderEmail` and sent through Resend, and every link in it
points at the frontend. Firebase only mints the code: `forgotPassword` calls
`generatePasswordResetLink` (`handleCodeInApp: false`, the web value),
keeps only the `oobCode`, and emails
`<FRONTEND_BASE_URL>/auth/action?mode=resetPassword&oobCode=…&continueUrl=<FRONTEND_BASE_URL>/dashboard&lang=en`,
every parameter URL-encoded (`password-reset-link.util.ts`). The frontend's
`/auth/action` page applies the code with the Firebase client SDK, then goes
to `continueUrl`. The `oobCode` is a live credential, so it is never logged.
If it can't be extracted, no email is sent (never a broken or
Firebase-hosted link), the failure is logged without the code, and the
response stays the generic one.

**Checking by eye:** `TEST_EMAIL_TO=<address> npx tsx
scripts/send-test-emails.ts` sends one of each email to that address and
nowhere else.

### SMS (SMSPortal)

**One provider interface, SMSPortal behind it** (South African provider;
REST API, docs.smsportal.com). `shared/messaging/sms-provider.ts` is the
interface (`SmsProvider.send`: one text to one number) and picks the
implementation from `SMS_PROVIDER`; `smsportal.provider.ts` is the one
implementation. The email-send worker is its only caller: nothing else
reaches a provider. **Twilio is gone** (2026-11): `sms.engine.ts` and the
`twilio` package were removed, and its `TWILIO_*` variables are unused.

**Environment variables** (names exact):

| Variable | Is |
|---|---|
| `SMS_PROVIDER` | `smsportal`. Unset or blank: no provider, every text fails with "Text messages aren't set up on this server" and nothing is sent. Any other value stops the app at load (`assertSmsProviderConfigValid`, `app.ts`). |
| `SMSPORTAL_CLIENT_ID`, `SMSPORTAL_API_SECRET` | The REST API key's Client ID and API Secret. Sent as Basic auth on every call (SMSPortal accepts it on every REST endpoint, so no token is fetched or cached). Never logged. |
| `SMSPORTAL_TEST_MODE` | **Test mode unless exactly `false`** (any case): SMSPortal's `testMode`, which answers as if it sent but sends nothing and appears in no report. Real texts only with `SMSPORTAL_TEST_MODE=false`. |
| `SMSPORTAL_WEBHOOK_SECRET` | The webhook Signature Secret Key from SMSPortal's Control Panel (base64, as shown there). Unset: every delivery report is refused. |
| `SMS_SENDS_PER_SECOND` | Optional pace, default 5 (SMSPortal documents no request rate limit). |

Tests never reach SMSPortal: `tests/setup.ts` installs a fake provider
(`tests/helpers/fake-sms.ts`) before every test and forces test mode; the
provider's own test stubs `fetch`.

**Sending** (`email-send.worker.ts`, the same queue as emails, see
"Invitations and reminders go out in the background" under Email). `POST
https://rest.smsportal.com/v3/BulkMessages`, one message per call (each
text carries its guest's own link): `{ messages: [{ destination:
'27821234567', content, customerId: <queue item id> }], sendOptions: {
testMode, allowContentTrimming: false } }`. Paced by `waitForSmsSlot`. Sent:
SMSPortal's `eventId` (`providerMessageId`) and `parts` are kept on the
item, an `SmsSendLog` row counts the parts against the pool the text was
queued under, the invite's `smsStatus` becomes `SENT`, and an invitation
marks the invite delivered (`deliveredAt`); a reminder writes its
`InviteReminderLog` row with `deliveryMethod: 'SMS'`.

**Never the same text twice.** SMSPortal has **no idempotency key**, so:
- the queue's duplicate rules apply to texts as to emails (one QUEUED or
  SENDING per invite and kind; not again within 10 minutes): a retried
  request or a double click texts nobody twice;
- `providerCallAt` is written and committed **before** the call. A text
  taken again with it set (a worker died mid-call, a restart) is **never
  called again**: it ends FAILED with "We couldn't confirm this text went…"
  (`UNCONFIRMED_SMS`);
- an answer that says it certainly didn't go is retried with the email
  backoff (30 s, doubling, 5 calls): 429, 503, 403 (out of credits or
  account off), SMSPortal unreachable before connecting. `providerCallAt`
  is cleared for the retry;
- an unclear answer (a timeout, a 500 or gateway error mid-call) may have
  gone: FAILED as unconfirmed, **never retried**; its delivery report, if
  one comes, makes it SENT (below);
- anything else (a 400 such as `DestinationAddress.Invalid`, an opt-out,
  401) is FAILED at once, the reason in words.

**Refused before queueing** (`smsRefusalFor`, invite-dispatch.service.ts;
checked again by the worker when the text's turn comes): `sms` off
(`SMS_UNAVAILABLE`, as before), or a number that can't take a text
(`smsDestinationFor`, `shared/messaging/sms-number.util.ts`):
`SMS_NUMBER_INVALID`, `SMS_NUMBER_NOT_MOBILE` (a landline or VoIP number),
`SMS_NUMBER_NOT_SOUTH_AFRICAN`. **Texts go to South African mobile
numbers only**: bundles and the monthly allowance count South African
parts, and an international text costs SMSPortal several credits. A guest
abroad can be saved with their number (see "Phone numbers" under "Guest
contact") but is invited by email. Each refusal is a per-guest failure
with `reason` and `code`; the rest of the send goes.

**The message** (`invite-message.util.ts`). South Africa doesn't allow a
named sender, so a text arrives from a number the guest doesn't know: it
**starts by saying who it is from and why**, then gives the guest's own
**short link**, and nothing else.
- Invitation: `<host> invites you to <event>: <link>`.
- Reminder: `Reminder from <host>: reply to <event> by <5 Dec> <link>`,
  without `by <date>` when there is no reply deadline.
- When the host name is the event's name, or there is none, the host isn't
  repeated: `You're invited to <event>: <link>`, `Reminder: reply to
  <event>…`. Never "RSVP", as in email subjects.
- **Always one SMS: at most 160 GSM-7 septets** (`SMS_SINGLE_PART_LIMIT`;
  an extension character such as `€` or `[` counts two). The short link is
  39 on production, so the names share about 100: they are **cut only when
  they don't fit**, and then the shorter keeps its full length when it fits
  in half, the other takes the rest, and a cut name ends in `...`. A
  32-character host and an 81-character event name, the longest example
  checked: the host whole, the event cut to 71 (invitation) or 54
  (reminder with a deadline), `...` included. Until the short link, the 98-character
  `/rsvp?token=` link left the two names about 25 between them.
- **Every name goes through `toGsmText`** first (`sms-segments.util.ts`):
  typographic apostrophes and quotes (`’ ‘ “ ” „ ′ ″ « »`), dashes and
  hyphens of every width, `…`, bullets and odd spaces become the plain
  ones; a letter outside GSM loses its accent (ô → o); anything else
  (emoji, symbols, other scripts) is left out. A single such character
  would switch the whole text to UCS-2 (70 characters a part) and double
  its cost.

**Short links** (`invite-short-code.service.ts`; additive migration
`20261117100000_invite_short_code`). A text carries
`<SHARE_BASE_URL>/r/<code>` when the share host is set (its link preview
shows the event, see "Link previews and share links"), else
`<FRONTEND_BASE_URL>/r/<code>`, `https://www.e-velope.co.za/r/<code>` on
production (`www` is the canonical host: the apex and `evelope` domains
redirect to it, and `FRONTEND_BASE_URL` is it), never the `/rsvp?token=`
link. Built by `share-url.util.ts`'s `shortLinkFor`. Emails keep the full
link and QR code. A `www…/r/<code>` text already sent keeps working as it
does: the frontend's `/r/:code` page, without the event's preview. The
longest example (32-character host, 81-character event) is exactly 160 on
every host the link may use: `www` (39-character link), `go` (38),
`dev.go` (42), `staging.go` (46); only the event's name is cut further
(`tests/config/share-base-url.test.ts`).
- **The code** (`Invite.shortCode`, unique, `Invite_shortCode_key`): 10
  characters drawn uniformly from the 62 letters and digits by
  `crypto.randomInt`, about 59.5 bits. Created by the email-send worker
  the first time a text for that invite needs one (`ensure`), written only
  where the invite has none (two workers racing end with the first code),
  drawn again if another invite has it, and **never changed or cleared**;
  invites are never hard-deleted, so a code never points at another guest.
  Nothing is backfilled.
- **`POST /api/rsvp/short-link`** `{ code }` → `{ token }`, public,
  `Cache-Control: no-store` (`rsvp.service.ts`'s `resolveShortLink`). It
  **opens exactly what the token opens**: `findTokenByShortCode` adds
  `INVITE_TOKEN_USABLE`, so an unknown code, a removed, pending or declined
  guest's, or an archived invite's is the standard 404 ("This invitation
  link isn't valid…"), identical in status and words to an unknown token;
  an archived event 410 (`EVENT_NO_LONGER_AVAILABLE_MESSAGE`). A string
  that isn't code-shaped is the same 404 (the answer never describes a
  code); only a missing `code` is 400.
- **Against guessing** (`rate-limit.middleware.ts`): 30 failed lookups per
  IP per 15 minutes (`shortLinkIpLimiter`, successes not counted, so a
  guest opening their own link is never slowed), and 30 lookups per code
  per 5 minutes (`shortLinkLimiter`, keyed by the code's SHA-256). Under
  3,000 guesses a day per IP against 62^10 codes. `code` is a sensitive key
  to the Sentry scrubber, so neither it nor the token answered reaches an
  error report.
- **The frontend needs a `/r/:code` route**: Firebase Hosting rewrites
  every path to the app, so `/r/<code>` reaches Angular. The page posts the
  code, then replaces the URL with `/rsvp?token=<token>` (so the code
  doesn't stay in history as the page's address) and opens the invitation
  as any link; a 404 or 410 shows the invitation page's own answers.

**Costs** (`sms-tier-enforcement.util.ts`, unchanged rules: a passed
event draws only from its bundle, any other only from the tenant's monthly
quota, all or nothing, never pooled). Counted in **SMS parts**:
`SmsSendLog.parts` is the `parts` SMSPortal reported (rows before
2026-11 are one each), and a text still QUEUED or SENDING is **reserved**
at one part (every text is built to fit one), so two sends a moment apart
can't spend the same last credits. The queued item carries the pool
(`smsSource`) its batch was resolved to, and its log row is written with
it. `SmsSendLog.emailSendItemId` is unique: a text is counted once.

**Delivery reports** (`sms-delivery` module): `POST
/api/sms/delivery-reports`, public, set up in SMSPortal's Control Panel
(Settings > Webhooks, delivery reports, POST, JSON, the default template;
it can't be set by API) with **signatures on** ("Activate Signatures").
- **The signature is the authentication**, checked first on the raw
  bytes: `SmsWebhookEngine-Signature: v1,hmac_sha256=<UPPERCASE HEX>`,
  HMAC-SHA256 keyed with the base64-decoded `SMSPORTAL_WEBHOOK_SECRET`,
  over `v1:{SmsWebhookEngine-Timestamp}|{METHOD}|{full URL with
  query}|{raw body}`; the timestamp within 10 minutes. Anything else: 401,
  nothing read or written, and nothing about it logged but the refusal.
  The URL is the one the request reached (`req.protocol`, the Host header,
  the path; `trust proxy` makes the protocol Render's https), so the
  webhook must be registered at exactly the public URL.
- The body is one report or a list. The text is found by `customerId`
  (our item id), else by `eventId`. Status: `DELIVRD` is DELIVERED;
  `UNDELIV`, `EXPIRED`, `BLIST`, `CANCELLED`, `NOROUTE` are FAILED with the
  reason in words; `SUBMITD`, `STAGED` and anything unknown are ignored.
  DELIVERED is final: a later FAILED never undoes it.
- Recorded on the item (`deliveryStatus`, `deliveryStatusAt`,
  `deliveryError`) and, when it is the invite's most recent text, on the
  invite: **`Invite.smsStatus`** (`SENT` | `DELIVERED` | `FAILED`, null if
  never texted), `smsStatusAt`, `smsStatusReason`, which `GET
  /api/events/:eventId/invites` returns per guest. `deliveredAt` is left
  alone by a FAILED report.
- A text that ended FAILED as unconfirmed and then gets a report went
  after all: SENT, its parts counted (once), an invitation marks the invite
  delivered, a reminder logs a sent row.
- Answers 200 for every signed report, ours or not (SMSPortal retries
  anything else); 500 only when recording failed, so it tries again.

### Soft delete

Nothing is hard-deleted. Records carry `isArchived: Boolean @default(false)`.

Nine documented exceptions:

- `Attendance` — a guest's **RSVP answer per day** ("will attend"), NOT
  arrival. RSVP submit rebuilds these wholesale on every edit, which is why
  they are hard-deleted rather than archived. Do not record who turned up
  here.
- `CheckIn` — a fact record: this person arrived on this event day, or they
  did not. Undoing a wrong tap is a delete of the row.
- `EventDraft` — transient wizard state, deleted on materialisation, on
  discard, and after 30 days untouched (see "Storage").
- `PaymentLedgerEntry` (Payments Foundation) — an append-only money ledger,
  never soft-deleted OR edited: no `isArchived`, no `updatedAt`, and
  deliberately no update/delete method anywhere in
  `payment-ledger.repository.ts`. Its payments-release-1 neighbours are
  records too, never archived: `PaystackWebhookEvent` (the dedupe guard),
  `PaymentReconciliationRun` (written once a day, finished once) and
  `PaymentMismatch` (kept; `resolvedAt` is for a later "mark resolved").
  An `EventPass` is the one payment row that is deleted: when a refund or a
  lost chargeback takes it back, the event falls back to its tenant's plan
  and its purchases (with their REFUNDED/REVERSED status) and ledger rows
  stay (see "Payments").
- The append-only send logs `SmsSendLog`, `InviteReminderLog`,
  `Announcement`, `AnnouncementDelivery`, `EventEmailClaim`,
  `FeedbackRequestClaim` and `MediaPurgeReminderClaim` — a message was sent, or failed to be, recorded
  once and never edited or archived. An `Announcement` is
  written when its send is claimed, so its failure count is summed from
  its delivery rows at read time, never written back onto it.
- `ConsentRecord` — every permission given or withdrawn, append-only like
  the ledger: no `isArchived`, no `updatedAt`, no update or delete method
  in `consent.repository.ts`, and the database refuses an `UPDATE` of a
  row (the `ConsentRecord_no_update` trigger). Withdrawing is a new record.
  See "Feedback and sharing permissions".
- Membership join rows, `VendorSpaceUser` and `EventAssignment` — "this
  person is on this space/event" is a current fact, set and unset as a
  whole; removing a membership deletes the row. The person and the
  resource are each archived (or suspended) on their own.
- `ProductImage` (Ticket 16, Round 11) — a product's gallery is the
  product's own value, saved as a whole list like `Attendance`: a picture
  left out of a save deletes its row (its file retired through the
  stored-file path), and storage retention deletes an archived product's
  rows after 30 days. The product itself is archived, never deleted.

- Activities' own rows (EG-84): `ActivityDay` (the activity's days, written as
  a whole list), and `ActivityMember` and `ActivityMoneyAccess` (membership
  rows). A custom `Activity` itself is archived and can be restored, and so is
  an `ActivityTodo`; `ActivityAuditEntry` is append-only. A budget entry and an organisation's
  money category are archived and can be restored; an entry's
  `ActivityBudgetProof` rows go with their files: when a proof is removed, or
  30 days after its entry or activity is deleted. Restored before then, an
  entry has them again; after, it has none.

`EventDraft` is a record that stopped mattering once consumed;
`PaymentLedgerEntry` and the logs record something that happened, which does
not stop having happened. A correction is a NEW entry, never an edit to an old one. What a tenant
has earned, whether a subscription is current, etc. are all summed from
entries at read time — there is no balance column to instead mark
`isArchived` on, and none should be added.

**Files are the one thing deleted**, always through their `StoredFile`
(see "Storage"), which is never deleted itself: it has no `isArchived`
and is the file's history, marked DELETED once the file is gone. A file is
deleted when it is replaced or released, never saved within 24 hours, or
its event is deleted (its cover, design, Memory Hub media and guests'
documents 30 days later, see "Archived events: Memory Hub retention"), and
guests' documents by the retention rules (see "Storage").
The
`MemoryItem` and `GuestDocument` rows stay (marked `purgedAt`, or
`deleteRequestedAt` then `deletedAt`); the purge itself is recorded
(`EventMediaPurge`). Restoring a guest or an event never brings a file
back. A feedback logo stays while it is the current one, and a live
event's saved media is never purged. `StorageReconciliation` is a report,
written once per run.

**Every archive needs a working restore.** And restore's own lookup must
**not** filter archived records out:

```ts
// The whole point is to find something that IS archived.
const record = await repo.findById(id, /* includeArchived */ true);
```

This exact bug has shipped **three times** — `user.reactivate`,
`tenant.reactivate`, `invite.reactivate`. Check it every time.

Also: if archiving hides a record from the only list an admin could use
to restore it, the feature is broken even though every method works.

**A removed guest's token opens nothing, nor does an archived invite's.**
Archiving (removing) a guest ends their access, and so does archiving one
invite while keeping its guest: every query that resolves an invite token
requires a live invite and a live guest (`registration-approval-gate.util.ts`'s
`INVITE_TOKEN_USABLE`, shared with registrations awaiting approval), so the
invitation, its online link, submit, the program, the photo album,
documents, ticket routes, storage guest-release, the invitation page's QR
code and check-in's QR scan all answer exactly as for an unknown token.
Restoring the guest or the invite opens it again. Until 2026-11 both a
removed guest's link and an archived invite's still opened the invitation.

**Restoring a guest** (`POST /api/guests/:id/reactivate`) is held to what
adding one is, under the event's row lock (the one registration takes):
the plan's guest limit (a plus-one excepted), the hard ceiling, and the
event's **registration cap**. The cap is counted after the write exactly
as registration counts it (`countSeats`); a restore that adds registered
seats past the cap is refused, 422 `GUEST_RESTORE_OVER_REGISTRATION_CAP`,
and nothing of it is restored.

An event restored after its Memory Hub media was purged comes back without
it (or its cover and uploaded design), and a purged item can't be restored
(409): its file is gone.

### Errors

Throw `HttpError(status, message)`, never a bare `Error`. The global
handler only maps `HttpError` to a real status code — everything else
becomes a 500 with one generic message in **every** environment (its raw
text can carry Prisma model names, query arguments and SQL), and the real
reason survives only in the server log.

| Status | Use for |
|---|---|
| 400 | Malformed input |
| 403 | Authenticated but not permitted, including tier limits and plan settings (e.g. `INVITATION_DESIGNS_NOT_ON_PLAN`) |
| 404 | Not found — **also** the correct response for cross-tenant access |
| 409 | State conflict (already published, duplicate) |
| 422 | Valid shape, unsatisfied preconditions |
| 429 | A product limit on how often (announcements per event per day), always with a code |

Messages are read by non-technical organisers. Write
"This event is still a draft. Publish it before sending invitations." —
not "Invalid state transition."

Cross-tenant access returns **404, not 403**. Confirming a record exists
in another tenant is itself a leak.

**Machine-readable codes.** `HttpError(status, message, code?)` — a
third, optional argument, backward compatible: every call site that
omits it keeps returning a plain response with no `code` field, exactly
as before. The global handler includes it only when present:
`{ status: 'error', message, code? }`. Add a code when — and only
when — a client needs to tell two same-status failures apart to decide
what to do next, not as a matter of course on every `HttpError`. Two
established pairs: `SESSION_EXPIRED`/`SESSION_INVALID` (`authenticate`
middleware and `POST /api/auth/refresh-session`, decide whether a
silent retry is worth attempting) and `FIREBASE_TOKEN_INVALID`/
`DEVICE_NOT_RECOGNISED` (`POST /api/auth/exchange-session`, Trusted
Devices — decide whether to refresh the Firebase token and retry once,
or discard the stored device token). The client acts on each code: see
"A 401 from the exchange is acted on by its code" under "Session and
tokens". It keeps the old behaviour (one refresh and retry, then discard)
only for a 401 with no code, so it stays correct against an older
backend mid-deploy.

One single code: `USER_EMAIL_TAKEN` (`POST /api/users`, 409, "A user
with this email address already exists. Use a different email
address."): the admin form marks the email field rather than showing a
banner. The same code covers the database's own unique-email error when
two creations race past the check (`isUniqueViolationOn`,
`shared/utils/prisma-error.util.ts`: never a 500), and an address that
already has an account on team invitation create, resend and accept
(the accept message tells the person to sign in instead). Email uniqueness is platform-wide, so this tells a `TENANT_ADMIN`
that an address has an account somewhere, possibly in another tenant.
The status already told them that before the code existed (500 instead
of 201); the code adds nothing to it. Accepted for now, not designed.

Team members: `ASSIGNMENT_LOCK_RELEASE` (`PUT /api/users/:id/assignments`,
409; see "The assignment lock" under Tenant scoping), `TEAM_INVITE_PENDING`
(`POST /api/users/invites`, 409, vs `USER_EMAIL_TAKEN`: resend the open
invite instead), and on `POST /api/team-invites/lookup` and `/accept`:
`TEAM_INVITE_INVALID` (404 — unknown, revoked, or the workspace is
suspended; told apart from a route 404), `TEAM_INVITE_EXPIRED` (422, vs a
blank name), `TEAM_INVITE_USED` (409, vs `USER_EMAIL_TAKEN`). An accept
signed in with a different email is a plain 403. Unknown and revoked are
deliberately one code.

Another single code: `OTP_SEND_FAILED` (`POST /api/auth/request-otp`, 503,
"We couldn't send your code. Try again in a moment."): the sign-in code
email could not be sent, so the client shows that and offers a retry
instead of a code step that will never receive one. The provider's reason
stays in the server log. Saying so is safe: this caller has already passed
the password step, so it reveals nothing about which emails have accounts.
`POST /api/auth/forgot-password` is the opposite case and has **no** code
for any failure: anyone can call it with any email, so every outcome
(unknown email, suspended account, a reset link that couldn't be built, a
failed send) returns the same generic 200.

One trio: `CONTACT_PHONE_INVALID`, `CONTACT_PHONE_COUNTRY_INVALID` and
`CONTACT_LAST_REMOVED` (`POST /api/rsvp/submit`, all 422) tell the RSVP
form which contact field to mark: a number that isn't a real one ("Enter a
valid phone number" when written with a country code, country-neutral; "Use
the format +27 82 123 4567" until 2026-11; "'082555' is not
a valid phone number" without one, "… for GB" with another country
selected), a `phoneCountry` that isn't a country code we know ("Choose a
country for this phone number from the list."), and a guest removing their
only contact. `CONTACT_PHONE_NOT_INTERNATIONAL` ("missing a country code")
is **no longer produced** (2026-11): a number without a country code is read
in the selected country (see "Guest contact"); the constant stays for
clients that still check it. With `sms` off,
a guest removing their email (or swapping it for a phone) is 422
`GUEST_EMAIL_REQUIRED`. Changing to an email the guest can't have (another
guest on the event has it) is 422 `CONTACT_EMAIL_UNAVAILABLE`, "That
email address can't be used for this invitation. Please use another
one.", one message and code for every cause (see "Guest contact"). A
phone is never refused for being another guest's. The phone codes are
set by `normalizePhoneToE164` and `resolvePhoneCountry`
(`guest-validation.util.ts`), so organiser guest create and edit carry them
too, still as 400, and an import lists each refused row with its `code`.
Texts have their own codes (`SMS_UNAVAILABLE`, `SMS_NUMBER_INVALID`,
`SMS_NUMBER_NOT_MOBILE`, `SMS_NUMBER_NOT_SOUTH_AFRICAN`), per guest in a
send's `failures` (see "SMS (SMSPortal)").

Public self-registration (`POST /api/public-events/:shareToken/register`)
tells the registration page which state to show:
`REGISTRATION_EVENT_CANCELLED` (410), `REGISTRATION_CLOSED` (410: the
closing date or RSVP deadline passed, the event is over or not yet open,
or no day is open to registration), `REGISTRATION_FULL` (409: the cap, or
the plan's guest limit, never named to a registrant),
`REGISTRATION_PARTY_TOO_LARGE` (409, vs FULL: room left, but not for this
many plus-ones; the form marks the plus-ones) and
`REGISTRATION_EMAIL_DOMAIN` (422, the email field; also at RSVP submit,
see "Public events and self-registration"). The rest of the
form's 422s say which field: `REGISTRATION_TOO_MANY_PLUS_ONES` (more than
the organiser allows each registrant, vs PARTY_TOO_LARGE),
`REGISTRATION_DAY_NOT_OPEN`, and `REGISTRATION_FIRST_NAME_TOO_LONG`,
`REGISTRATION_SURNAME_TOO_LONG`, `REGISTRATION_PLUS_ONE_NAME_TOO_LONG`,
`REGISTRATION_FIRST_NAME_REQUIRED`, `REGISTRATION_EMAIL_INVALID`,
`REGISTRATION_NO_DAYS_CHOSEN` (an empty `dayIds`) and
`REGISTRATION_PLUS_ONE_NAME_REQUIRED`. A missing email is 422
`GUEST_EMAIL_REQUIRED`, and a bad phone carries the contact codes, as at
RSVP. Only a malformed body (a wrong type) is an uncoded 400. A phone
another guest already has is never a refusal. A self-registered
guest whose RSVP edit asks for more seats than the cap has left gets 409
`REGISTRATION_FULL` too. `REGISTRATION_CLOSED` covers several causes; the
view's and the settings' `registration.code` says which (see "Public events
and self-registration").

Answers to the event's own questions, at RSVP submit and at registration
alike (`rsvp-answers.util.ts`, one helper for both): `RSVP_ANSWER_REQUIRED`
(422, a required question left blank by someone attending: "Please answer
'Dietary needs'. The organiser needs this to plan for you."),
`RSVP_ANSWER_INVALID` (422, not its question's type: EMAIL, PHONE ("Enter
a valid phone number for 'Emergency contact'.", or "Choose a country for
the phone number in 'Emergency contact' from the list." for an unknown
`phoneCountry`; see "Phone numbers" under "Guest contact"), NUMBER,
a DROPDOWN answer that isn't one of its options, "Choose one of the
options for 'T-shirt size'.", or a CHECKBOX answer other than exactly
"true" or "false", "Tick the box for 'Need parking', or leave it
unticked."; a blank answer is no answer),
`RSVP_ANSWER_DUPLICATE` (422, the same question answered twice in one
submission; checked first, it was a 500 from the unique
`(inviteId, rsvpFieldId)` index) and `RSVP_ANSWER_UNKNOWN_FIELD` (400, a
question this event doesn't have, archived ones included). Until 2026-10
all of these were uncoded at RSVP. MULTI_SELECT questions (see
"Multi-select fields") add `RSVP_ANSWER_UNKNOWN_OPTION` (422, a choice that
isn't one of the question's options: "Choose only from the options for
'Dietary needs'.") and `RSVP_ANSWER_NONE_CHOSEN` (422, a required one with
nothing chosen by someone attending, checked after `RSVP_ANSWER_REQUIRED`
and before `DOCUMENT_REQUIRED`: "Please choose at least one option for
'Dietary needs'. The organiser needs this to plan for you."); a choice
given twice, text for a MULTI_SELECT question or a list for any other is
`RSVP_ANSWER_INVALID`, and a list holding anything but text the uncoded
400 of any malformed body.

Document fields (see "Document fields"), at RSVP submit, registration and
the two upload routes: `DOCUMENT_REQUIRED` (422, a required DOCUMENT
question with no file from someone attending, checked after
`RSVP_ANSWER_REQUIRED`: "Please upload 'Proof of payment'. The organiser
needs it to confirm your place."), `DOCUMENT_TYPE_NOT_ALLOWED` (422, the
upload isn't a PDF, JPG, PNG or XLSX by its content (a CSV included), or
its name says another type: "This file type can't be uploaded. Use a PDF,
JPG, PNG or XLSX file."), `DOCUMENT_TOO_LARGE` (413, over the plan's size per
document, "This file is larger than <n> MB. Choose a smaller file.", or the
route's 20 MB ceiling, "This file is too large. Choose a smaller file."),
`DOCUMENT_STORAGE_FULL` (403, the upload would take the event's documents
over the plan's document storage, checked under the event's row lock: "This
event can't take any more files right now. Please contact the organiser.",
safe to show a guest),
`DOCUMENT_REFERENCE_INVALID` (422, an answer naming a document that isn't
this guest's or this registration's upload for that question on this event,
or one since deleted: one message, "The file for '<label>' couldn't be
found. Please upload it again.", whatever the cause, so it never says
whether another guest's document exists) and `DOCUMENT_FIELDS_UNAVAILABLE`
(422, `documentFields` off: an upload, or a DOCUMENT question added or a
question changed to one). An upload for a question that isn't one of the
event's DOCUMENT questions is 400 `RSVP_ANSWER_UNKNOWN_FIELD`; no file, or a
malformed multipart body (two files), an uncoded 400; Cloudinary failing an
uncoded 503. A question's description over 500 characters is 422
`RSVP_FIELD_DESCRIPTION_TOO_LONG` (every path that saves a question).
Changing a question's type to or from DOCUMENT or MULTI_SELECT once it
has answers (a blank answer, or none chosen, is none) is 409
`RSVP_FIELD_TYPE_LOCKED` ("'<label>' already has answers, so it can't be
changed to or from a file upload. Add a new field instead.", or "... to or
from multi-select. ..." when no DOCUMENT is involved), on
`PUT .../rsvp-fields/:id` and the full update, with nothing saved; any
other type change is allowed as before.

An answer is stored exactly as sent and returned as stored (the guest page's
`rsvpResponses`, the organiser's guest details, the export); the backend
never fills one in. A CHECKBOX the form didn't send stores nothing and
comes back as no answer; "false" is stored only when sent. Whether the
form sends "false" for a box the guest never touched is the frontend's
choice (`answersToSend`): until 2026-10 it sent nothing unless the box had
been ticked and then cleared, so the same "no" was stored two ways (as
"false", or as no answer at all).

Registration settings (`PUT /api/events/:eventId/registration-settings`):
every 422 carries a code, one per refusal, named for its field
(`REGISTRATION_SETTINGS_ERROR_CODES`, `registration-settings.service.ts`):
`REGISTRATION_SETTINGS_DOMAIN_INVALID`,
`REGISTRATION_SETTINGS_TOO_MANY_DOMAINS`,
`REGISTRATION_SETTINGS_CAP_INVALID`,
`REGISTRATION_SETTINGS_CAP_ABOVE_PLAN_LIMIT`,
`REGISTRATION_SETTINGS_CLOSES_AT_INVALID`,
`REGISTRATION_SETTINGS_CLOSES_AT_AFTER_DEADLINE`,
`REGISTRATION_SETTINGS_PLUS_ONES_INVALID`,
`REGISTRATION_SETTINGS_OPEN_DAY_UNKNOWN` and
`REGISTRATION_SETTINGS_NO_OPEN_DAYS`. A wrong type (400) and a cancelled
event (409) have none. Plus-ones per registrant is 0 to 20, the guest
rule below.

The plus-ones allowance (guest create, update and import, and the
registration settings' per-registrant one) is a whole number from 0 to 20
(`MAX_PLUS_ONES_ALLOWED`, `guest-validation.util.ts`). Anything else is
422 `GUEST_PLUS_ONES_INVALID` ("Plus-ones allowed must be a whole number
from 0 to 20."), a refused row on import, or
`REGISTRATION_SETTINGS_PLUS_ONES_INVALID` in the settings, never a value
that reaches the integer column and comes back a 500.

`GUEST_EMAIL_TAKEN` (409, "Another guest on this event already has this
email address."): an organiser adding a guest (`POST
/api/events/:eventId/guests`) with, or changing one (`PUT /api/guests/:id`)
to, an email another guest on the same event has; restoring an archived
guest whose email a live guest now has; and the database's own unique
index on a guest's email, on those paths and import (see "Guest
contact"). A plain message, unlike RSVP's neutral
`CONTACT_EMAIL_UNAVAILABLE`: the organiser can see their own guest list, so
it tells them nothing new.

`PLUS_ONES_OVER_ALLOWANCE` (`POST /api/rsvp/submit`, 422, "You can bring up
to N plus-one(s)…"): more plus-ones named than the guest's own allowance;
the form marks the plus-ones. It was an uncoded 400.

Announcements (`/api/events/:eventId/announcements`, see "Announcements"):
every 422 carries a code naming its field (`ANNOUNCEMENT_ERROR_CODES`,
`announcement.service.ts`): `ANNOUNCEMENT_SUBJECT_REQUIRED`,
`ANNOUNCEMENT_SUBJECT_TOO_LONG`, `ANNOUNCEMENT_BODY_REQUIRED`,
`ANNOUNCEMENT_BODY_TOO_LONG`, `ANNOUNCEMENT_AUDIENCE_INVALID`,
`ANNOUNCEMENT_DAY_INVALID`, and `ANNOUNCEMENT_NO_RECIPIENTS` (nobody in the
audience has an email). The daily limit is 429
`ANNOUNCEMENT_DAILY_LIMIT`, "You've sent the most announcements allowed in
24 hours. Try again later.": no clock time, because the server could only
write UTC. The frontend shows when the next one can go, in the organiser's
own time zone, from the history's `dailyLimit.nextAvailableAt`.
Cancelling with a note over 1000 characters is 422
`CANCELLATION_NOTE_TOO_LONG` (`POST /api/events/:id/cancel`), and
cancelling an event whose last day has passed is 409
`EVENT_ALREADY_HAPPENED` (vs the uncoded 409 for one already cancelled). A wrong type
(400) and a cancelled event (409) have none.

`MEMORY_HUB_VIDEO_UNAVAILABLE` (422): a Memory Hub upload signature for a
video while `memoryHubVideo` is off, on the organiser path (`POST
/api/uploads/signature`, purpose `MEMORY_ITEM`) and the guest path (`POST
/api/memory-hub/guest-upload-signature`, "Videos can't be added to this
photo album right now. You can still add photos."). The uploader tells the
person to pick a photo; any other 422 there is a bad file.

Before any route (`body-parse-errors.middleware.ts`, mounted right after
the body parsers): a body that isn't valid JSON is 400 `MALFORMED_JSON`
("The request body isn't valid JSON."; the parser's own message quotes
the body and is never sent); a JSON or URL-encoded body over the parsers'
10MB limit (`REQUEST_BODY_LIMIT_MB`) is 413 `REQUEST_TOO_LARGE` ("The
request is too large. It must be 10MB or smaller."); and a browser origin
that is neither the frontend's own (`FRONTEND_BASE_URL`'s origin, always
allowed) nor in `ALLOWED_ORIGINS` is an uncoded 403. All three used to be 500s
reported to Sentry; none is reported now.

System health (`GET /api/admin/system/errors`, super admin only):
`SENTRY_NOT_CONFIGURED` and `SENTRY_UNAVAILABLE` (both 503: fix the
server's configuration, or wait and retry). See "Error monitoring".

Safety limits (see "Safety limits" under Domain rules): venue capacity
outside 1 to 100,000 is 422 `EVENT_CAPACITY_INVALID` (a day's, on every day
save; the deprecated event-level one on event create, update and the
wizard's materialize). Day capacity (see "Venue"): 422
`EVENT_DAY_CAPACITY_ONLINE` for a capacity on an online day. Capacity never
refuses a guest or an approval (it warns organisers). A guest past the 5,000-per-event ceiling is
422 `EVENT_GUEST_CEILING` for an organiser (add, import, restore), while a
registrant or an RSVP gets registration's own `REGISTRATION_FULL` /
`REGISTRATION_PARTY_TOO_LARGE`, never the number; an import file of more
than 2,000 rows is 422 `GUEST_IMPORT_TOO_MANY_ROWS` and one over 5 MB is 413
`GUEST_IMPORT_FILE_TOO_LARGE`; invitation and reminder emails past the
event's daily allowance are 429 `EVENT_EMAIL_DAILY_LIMIT`.

Guest import, a file that can't be read: 422 `GUEST_IMPORT_UNREADABLE_FILE`,
"We couldn't read this file. Save it as .xlsx or .csv and try again." (a
file named .xlsx that isn't a workbook, a damaged one, one exceljs still
throws on, one that unpacks past 3 MB in any part or 4 MB in all, or a
CSV the parser refuses), never a 500. Was a 500 for a
workbook and an uncoded 400 with the parser's own words for a CSV. A file
that is neither .xlsx nor .csv stays an uncoded 400.

Memory Hub download (`POST /api/events/:eventId/memory-hub/download`): 422
`MEMORY_HUB_NOTHING_TO_DOWNLOAD` (no approved items) and 429
`MEMORY_HUB_DOWNLOAD_RATE_LIMIT`.

The plan's active-event limit: 403 `EVENT_LIMIT_REACHED`, on creating an
event (`POST /api/events`, the wizard's materialize, duplicating an event)
and on restoring an archived one (`POST /api/events/:id/reactivate`,
"Archive another of its events, then restore this one."), told apart from
the other tier 403s. It was uncoded until 2026-10. Every create path counts
it a second time inside its write, after taking the tenant's
**event-creation lock** (`eventRepository.lockEventCreation`, a
transaction-scoped advisory lock per tenant, not the Tenant row), so two
creations at once can't both pass a limit only one fits
(`assertWithinEventLimit` with the transaction). Until 2026-11 nothing
locked it. Duplicating an event (see "Duplicating an event"): 422
`DUPLICATE_EVENT_DATE_INVALID`, 422 `DUPLICATE_EVENT_GUESTS_PUBLIC_EVENT`,
503 `FILE_COPY_FAILED` (Cloudinary couldn't copy a file; nothing created). Archived-event media (see "Archived events:
Memory Hub retention"), `POST /api/admin/events/:eventId/media-purge`: 409
`EVENT_NOT_ARCHIVED` (a live event's media is never purged) and 409
`MEDIA_PURGE_ALREADY_STARTED` (this archiving's purge has begun or
finished; the message says which), and 422 `ARCHIVE_MEDIA_PURGE_OFF` while
`archiveMediaPurge` is off, checked first. Approving or restoring a
Memory Hub item whose deletion has been claimed (7 days after it was
rejected or removed, or by the archived-media purge) is 409
`MEMORY_ITEM_DELETED` (was an uncoded 409 for a purged one). A guest upload (signature or save) to an archived
event's album is an uncoded 404, "This photo album isn't available.", the
same words whatever the cause behind it, never "archived". The guest's
invitation for an archived event (RSVP validate, submit, ticket quote) is an
uncoded 410, "This event is no longer available.", like an expired link's
410 and with nothing to tell apart for the page: both show the message.

Dates on days and program items (see "Event days and program items"):
a new or changed day date before UTC today minus one day is 422
`EVENT_DAY_DATE_IN_PAST` ("The date of '<label>' has already passed. Choose
today or a later date."; day create and update, the wizard's materialize
and the full event update), and a program item whose start isn't on its
day's UTC date is 422 `PROGRAM_ITEM_DATE_NOT_ON_DAY` ("'<title>' is set to
'<day>', so it must start on <date>. Change its start date or choose
another day."; item create and update, materialize and the full update).
The full event update (`PUT /api/events/:eventId/full`) has no codes of its
own: every refusal is its part's own endpoint's, code included.

Online days (see "Venue"): `EVENT_DAY_ONLINE_URL_INVALID` (422, an online
day's link that isn't a full https address: "The link for '<day>' must be
a full https:// address, like https://example.com/tournament.") and
`EVENT_DAY_LOCATION_TYPE_INVALID` (422, a `locationType` other than
`VENUE` or `ONLINE`), on day create and update, the full update and the
wizard's materialize. A venue day without its venue name or address stays
the uncoded 422 it was.

A choice question's options (DROPDOWN, "Multiple choice" in the interface,
and MULTI_SELECT), once they are a valid list, all 422 and checked in this
order (`assertChoiceOptions`): `RSVP_FIELD_OPTION_BLANK` ("Each option for
'<label>' needs text. Remove the blank one."), `RSVP_FIELD_OPTION_DUPLICATE`
(the same option twice, compared trimmed and ignoring case: "'<label>' has
the option '<option>' more than once.") and `RSVP_FIELD_OPTIONS_TOO_FEW`
(fewer than two, none sent included: "'<label>' needs at least 2
options."). Checked when the question is created (POST `.../rsvp-fields`,
the full update, the wizard's materialize) or changed so that its type
becomes a choice one or its options differ from what is stored (PUT
`.../rsvp-fields/:id`, the full update). Stored options are never
rewritten: a question saved before the rule (one option, a blank, a
duplicate) keeps them, and still saves when re-sent as it is or edited
elsewhere (its label, required flag, order). Other types' options are not
checked.

Values that used to reach Prisma unchecked as a 500 (all 422):
`RSVP_FIELD_OPTIONS_INVALID` ("The choices for '<label>' must be a list of
text options.": a question's `options` that isn't a JSON-encoded list of
strings, which is what the RSVP page reads; POST/PUT `.../rsvp-fields`, the
full update, and the wizard's materialize, whose draft holds the choices as a
list and stores its JSON), `MEMORY_HUB_OPENS_AT_INVALID` ("The Memory Hub's opening
time isn't a valid date and time.": null or `''` is "open now", anything
else must parse; POST/PUT `.../memory-hub`, the wizard's materialize and the
full update) and `PROGRAM_VISIBILITY_INVALID` ("Program visibility must be
true or false."; PUT `.../program/:id`, materialize and the full update).

Feedback (`PUT /api/events/:eventId/feedback`, see "Feedback and sharing
permissions"): every 422 carries a code naming its field
(`FEEDBACK_ERROR_CODES`, `feedback-validation.util.ts`):
`FEEDBACK_EVENT_NOT_COMPLETED` (also on the logo signature),
`FEEDBACK_SCORE_INVALID` (missing on the first save, or not a whole number
0–10), `FEEDBACK_WORKED_BEST_TOO_LONG`, `FEEDBACK_TO_IMPROVE_TOO_LONG`,
`FEEDBACK_PHOTO_NOT_ELIGIBLE`, `FEEDBACK_LOGO_INVALID` and
`FEEDBACK_LOGO_TOO_LARGE`. A wrong type (400) and a `SUPER_ADMIN` saving
(403) have none. A guest asking to share a video publicly (`POST
/api/memory-hub/guest-items` and the public-sharing toggle) is 422
`PUBLIC_SHARING_PHOTOS_ONLY`.

Terms of Service (see "Terms of Service" under Non-negotiable rules):
`TERMS_NOT_ACCEPTED` (403, "Please accept the Terms of Service to
continue."), from every authenticated route except the exempt ones until
the caller has accepted the current version; the client shows the Terms,
it doesn't sign anyone out. Told apart from the uncoded 403 for an
inactive account. And `TERMS_VERSION_MISMATCH` (`POST /api/terms/accept`,
409): the version sent isn't the current one, because the page showed older
Terms; reload them. A missing or non-text `version` is an uncoded 400.

`EVENT_HOST_NAME_REQUIRED` (422, "Add the host's name. Guests see it on
their invitation."): event create, `PUT /api/events/:id`, the full update
and the wizard's materialize (see "Host name" under Domain rules). Checked
last on each, so any other refusal and its code comes first. A host name
over 200 characters stays the uncoded 422 it was.

`TENANT_SLUG_INVALID` (`POST /api/auth/register`, 422): a typed
organisation address that isn't lowercase letters, numbers and single
hyphens, up to 60 characters; the form marks the address field. A taken
one is never refused (see "Sign-up: the organisation address"); a
non-text `tenantSlug` is an uncoded 400.

A code must never subdivide a case that is already deliberately generic
for security reasons. `DEVICE_NOT_RECOGNISED` covers missing, wrong,
wrong-user, revoked, **and** expired device tokens — one code, matching
the one message already used for all of them — because splitting those
apart is exactly the oracle the single message exists to avoid.
`FIREBASE_TOKEN_INVALID` is safe to keep as its own code precisely
because whoever holds a Firebase ID token can already check its
validity directly with Firebase; there's nothing to leak.

### Error monitoring

**Sentry, permanent infrastructure, not a feature:** no flag. On when
`SENTRY_DSN` is set; without it nothing is initialised and nothing is sent.
`src/instrument.ts` is `server.ts`'s **first import**, so Sentry starts
before the app loads (keep it first). Environment from
`SENTRY_ENVIRONMENT` (falls back to `NODE_ENV`), release from
`RENDER_GIT_COMMIT`. All of it lives in `src/shared/monitoring/`.

**What is reported:** every unexpected error and every 5xx, an `HttpError`
503 included. **An `HttpError` below 500 never is**: a 404, 409, 422 or 429
is the app working as designed. One rule decides, `shouldReportError`
(`error-reporting.ts`); the global handler calls `reportError` for every
error it sees, and a handler that sends a 5xx itself is caught by the
`reportUnreportedServerErrors` safety net (or calls `reportError` with the
exception, as the Paystack webhook does). A deliberate, explained 5xx (the
system health endpoint's 503) calls `skipServerErrorReport`. Uncaught
exceptions and unhandled rejections are captured by Sentry's own handlers
and flushed before the process exits. **Tracing is off**: errors are what
we need, Render shows latency, and a span would carry URLs and query text
past the scrubber and spend the quota. Turn it on only for a specific
performance question, at a very low rate.

**Privacy rules for error data.** Error data leaves our infrastructure, so
every event and breadcrumb goes through one scrubber (`sentry-scrub.ts`,
wired as `beforeSend`/`beforeBreadcrumb`), and most of it is never
collected in the first place: Sentry v11's `dataCollection` defaults to
collecting everything (cookies, headers, bodies, query strings, user info,
local variables), so `sentry.config.ts` switches every category off, and
`maxRequestBodySize: 'none'` keeps the body out of the HTTP integration
too. Never sent: request bodies, cookies, query
strings, any header outside a short allowlist (`Authorization` and
`X-Session-Token` included), device and session tokens, invite, share and
team-invite tokens (in a URL path too: `/rsvp/validate/:token` is masked),
oobCodes, OTP codes, passwords, check-in QR payloads, and **any email address or phone number
anywhere** (message, URL, exception text, breadcrumb, extra, tags), all
masked. **A file's name** (a guest's document, which can carry their name)
is a contact detail too: a `fileName`/`originalname`/public id key goes
whole, and the name at the end of a document's public id in any text is
masked; no log line names a file either (ids and counts only). A JSON parse error's message is withheld whole, since it quotes the
body (a malformed request body is now a 400 and never reported; the rule
stays for any other parse error). The user is `id`, `role` and `tenantId`, never email, name or phone.
A new kind of credential is a new scrubber rule and a new value in
`tests/monitoring/sentry-scrub.test.ts`, never "it won't be logged".

**System health** (`GET /api/admin/system/errors?environment=&project=&status=`,
`src/modules/system-health/`): `SUPER_ADMIN` only, and everyone else gets
the global 404 (`requireSuperAdminHidden`), not a 403. It reads Sentry's
API with `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECTS`
("`<backend slug>,<frontend slug>`", in that order; `SENTRY_API_URL`
optional, defaulting to the DSN's region, e.g. `https://de.sentry.io`), and
returns both projects' issues merged, newest activity first, unresolved
unless `status` says `resolved` or `ignored`: `title`, `project`
(`backend`/`frontend`), `environment` (the filter, or `null` when the list
spans every environment: Sentry's list doesn't name one per issue),
`level`, `count`, `usersAffected`, `firstSeen`, `lastSeen`, `status`,
`link`. With it, `health`: the deployed `commit`, `environment`,
`uptimeSeconds`, `startedAt`, whether the database answers, and
`ticketSales` (null if it can't be read): the ticket email queue (`emails:
{ waiting, sending, retrying, failed, sentLastHour, oldestWaitingSeconds }`),
the payment checks (`paymentChecks: { overdue, oldestOverdueSeconds }`) and
`refundsDue`. Each answer,
a failure included, is **cached 60 seconds** per filter, so the screen
can't exhaust Sentry's API limits. Sentry not configured is 503
`SENTRY_NOT_CONFIGURED`; Sentry failing, timing out or refusing is 503
`SENTRY_UNAVAILABLE`; never a 500. Both 503s still carry `data.health`.
**The auth token never leaves the server**: not in a response, a log line
or an error message.

### Tier enforcement

Subscription limits are enforced **server-side**. Frontend gating is UX,
never the security boundary — for a period the frontend was the only
gate in the system and the API could be called directly to bypass it.

Read limits from `SubscriptionTierConfig` at runtime. Never hardcode
them; a `SUPER_ADMIN` can change them and enforcement must follow.
`null` means unlimited.

Enforcement points differ: `maxGuestsPerEvent` is checked whenever a live
guest is **added** (organiser add, import, and restoring an archived guest,
a plus-one excepted since the limit doesn't count them; a restore is also
held to the registration cap, see "Soft delete"), under the event's
row lock so two at once can't both take the last place;
`maxSmsPerMonth` at **send time**, all-or-nothing. A plan's limit is
never the last word: the hard limits under "Safety limits" (Domain rules)
apply after it, whatever a `SUPER_ADMIN` sets, `null` included.

**No feature is tied to a tier by name in code.** Every paid-only feature
is a `SubscriptionTierConfig` setting a `SUPER_ADMIN` can switch on for any
tier, the free one included: `memoryHubEnabled`, `guestExportEnabled`,
`vendorMarketplace`, `smsEnabled` (already settings), `invitationDesignsEnabled`
(the design editor; Elevate only at launch, switchable per standard and
custom tier like every setting; see "Invitation designs"), and
`publicEventsEnabled`, `paidTicketingEnabled`, `customRsvpFieldsEnabled` and
`vendorPriorityPlacement` (`tier-capabilities.util.ts`; they were tied by
name to the free plan, then called Spark, and to Elevate until the free
pilot). Their migration set every tier
to what the code did before. A tier with **no config row** keeps that old
rule for these four rather than switching them off, so a database the
seed never reached behaves as before. A new paid-only feature is a new
setting, never a tier name in an `if`.

**The frontend decides from settings, never from the plan's name.**
`GET /api/tenants/me` carries `planSettings`: the limits (`maxEvents`,
`maxGuestsPerEvent`, `maxSmsPerMonth`, `maxVendorSpaces`,
`maxMemoryHubBytesPerEvent`, `maxDocumentBytesPerEvent`, `null` =
unlimited, and `maxDocumentBytesPerFile`, always a number: the plan's, else
the 20 MB ceiling; the two document settings only while `documentFields`
is on) and the on/off settings
(`smsEnabled`, `memoryHubEnabled`, `guestExportEnabled`,
`vendorMarketplace`, `publicEventsEnabled`, `paidTicketingEnabled`,
`customRsvpFieldsEnabled`, `vendorPriorityPlacement`, `qrCheckInEnabled`,
`invitationDesignsEnabled`) of the tenant's
effective plan, a standard tier or a custom tier (see "Custom tiers"). They
come from the one resolution every check uses (`resolveTenantPlan`,
`effective-plan.util.ts`), with exactly the server's fallback when a
standard tier has no config row, turned into these by
`planSettingsFromValues` (`plan-settings.util.ts`); change an enforcement
point's fallback and it changes too. A setting of a switched-off feature is
left out, not sent as false. (`money: { canSeeAny, canManageCategories }`
beside it is the caller's own, not the plan's: which money screens to offer
them, false rather than left out.) Whether to show, lock or badge a feature comes
from these; `subscriptionTier` and `customTier` (the custom tier's name and
end date, else null) are for display (the plan's name on a billing screen)
and are never compared in code. They are the tenant's plan: an event's own
settings, which an Event Pass or a grant can raise, come with the event
(`GET /api/events/:id`'s `plan`, see "Custom tiers", and its
`guestLimit`, with `planName`). Whether to show, lock or badge an
event-scoped feature on an event comes from its `plan.settings`, never
from `/me`'s.

**Every tier check goes through the effective plan**
(`subscription-tier-config/effective-plan.util.ts`): `resolveTenantPlan` for
a tenant-scoped check, `resolveEventPlan` for an event-scoped one, and the
check reads the plan's settings (`plan.values`), never a tier's name; a
refusal names `plan.name` and passes the plan to `tierRefusalMessage`.
`resolveEffectiveTier` is the billing derivation only (grace,
cancel-at-period-end): called by the plan resolution, billing code and the
`/me` presenter, never by an enforcement point. Never call
`subscriptionTierConfigRepository.findByTier` from a check either: a custom
tier has no row there.

**A new tier column needs a per-tier `UPDATE` in its migration.** `null` on a
numeric limit means unlimited, so a migration that only does `ADD COLUMN`
leaves every existing row unlimited — it fails **open**. Follow the `ADD
COLUMN` with an `UPDATE "SubscriptionTierConfig" SET … WHERE "tier" = …` for
each tier, and update `TIER_CONFIGS` in `prisma/seed.ts` to match. The seed
cannot cover for you: it never touches a database it isn't pointed at, and it
does not overwrite existing tier configs. **Guests' documents have their own
allowance** (`guest-document/guest-document-allowance.util.ts`), never
counted in the Memory Hub's: `maxDocumentBytesPerEvent` (a `BIGINT`, every
kept document of the event) and `maxDocumentBytesPerFile` (one document,
1 byte to `GUEST_DOCUMENT_CEILING_BYTES`, 20 MB, the upload route's fixed
safety ceiling: anything else is 422 at the tier admin). Both 500 MB and
5 MB on every tier (`20261106090000_storage_rules`, seed to match), read
from the event's entitlement like every event-scoped limit. Guests have no
plan settings, so `/rsvp/validate` and the public event view carry
`maxDocumentBytes` (null while `documentFields` is off).
`maxMemoryHubBytesPerEvent` (bytes) is a `BIGINT`, so a limit can be above
2 GB (`20261017090000_memory_hub_bytes_bigint`); Prisma reads it as a JS
`bigint`, and `subscription-tier-config.repository.ts` hands every row on
with it as a plain number (a `bigint` can't be written to JSON). Read tier
configs only through that repository. The tier admin takes it, and
`guestExportEnabled`, with the other limits and switches: a whole number of
0 or more within JavaScript's safe-integer range (or null), and true or
false, else 422. `maxVendorSpaces` and
`maxMemoryHubBytesPerEvent` were both added without one, so on any database
the seed has never run against they are `null`, i.e. unlimited. There is no
production database yet, so nothing is broken today — the first one must be
populated by hand.

**While `payments` is off there is no upgrade path** (see "Feature
flags"): tier refusals carry free-trial wording and the contact address,
never a plan or a price.

**Role gates hide. Tier gates show, with an upgrade path.** A role
mismatch (an `EVENT_ADMIN` opening User Management) is an authorization
boundary — they will never have access, so hide it entirely. A tier
mismatch (a Free tenant opening Vendor Space) is a sales opportunity —
show the feature locked, badge the plan it requires, and let them act on
it. Nobody upgrades into something they never knew existed. This applies
to nav items, routes, and buttons alike; a tier-gated route must never
404 on a direct hit.

Where "act on it" leads depends on who is asking and what is gated — and
it is **never the public Pricing page for someone who is signed in**:

Whether a feature is locked at all is read from `/me`'s `planSettings`
(above), never from the plan's name.

- **Signed-in tenant, tenant-scoped feature** (Vendor Space, Vendor
  Discovery). A locked click, or a direct URL hit, raises a confirmation
  — nobody is moved somewhere unannounced — and confirming goes to
  `/subscription`, carrying the reason as the `feature` query param only.
  There is no `requiredTier` param: no plan is named, since the gate is
  read from `planSettings` and any tier can have the setting switched on.
  A direct hit lands on the dashboard with that confirmation open. With
  `payments` off it shows the free-trial wording and contact address instead,
  and confirming goes nowhere. (`TierGateService`, `tierGuard`.)
- **Signed-in tenant, event-scoped feature** (Memory Hub, which an Event
  Pass on that event also unlocks). No confirmation: the user goes to the
  event's Control Center with `?upgrade=<feature>`, which opens a
  two-option prompt — subscribe (`/subscription`), or unlock just this
  event with an Event Pass. (`eventTierGuard`.)
- **Logged-out visitor.** The public `/pricing` page is a marketing
  surface for them, and only them.

Exception: registration-time tier selection is not an upsell surface —
nobody is upgrading before they have an account.

**A custom tier asks for no payment.** A tenant on one is never asked to
pay for the custom tier, and its refusals use the contact wording with its
plan named ("... isn't available on your Free trial plan. Contact us at
admin@e-velope.co.za if you need it.", `tierRefusalMessage` with the plan),
payments on or off. Its Pricing, Subscriptions and upgrade surfaces show the
custom tier's name, limits and end date (`customTier` on `/me` and
`/api/subscriptions`). It pays only if it chooses to subscribe to a standard
plan (`canSubscribe` is true on a custom tier unless another reason applies):
a trial converting, which takes it off the custom tier. See "Custom tiers".

### Feature flags

Production can run a reduced feature set while dev keeps everything. One
codebase: a feature is switched off by configuration, **never deleted**.

- **Every new optional feature registers a flag** in the one registry,
  `FEATURE_NAMES` (`src/shared/features/feature-flags.ts`), under a
  stable name. Today: `vendors`, `ticketing`, `sms`, `wallet`,
  `settingsPage`, `invitationDesigns`, `teamMembers`, `publicEvents`,
  `announcements`, `payments`, `memoryHubVideo`, `memoryHubDownload`,
  `feedback`, `archiveMediaPurge`, `documentFields`, `storageDeletion`,
  `storageRetention`, `scheduledReminders`, `customTiers`, `qrCheckIn`,
  `eventCalendar`, `publicWebsite`.
- **Configured by `FEATURES_DISABLED`**, a comma-separated list of names
  (e.g. `vendors,ticketing,sms,wallet,settingsPage,invitationDesigns`).
  Unset means everything is on. An unknown name stops the app at load
  (`assertFeatureConfigValid` in `app.ts`); it is never ignored. Names are
  case-sensitive.
- **Routes are guarded on the server**, with one `requireFeature(name)`
  (`shared/middleware/feature.middleware.ts`) per router or route: after
  `authenticate`, before the role gate. Never as checks scattered through
  services. Off means a 404 with the global 404 body, for everyone except
  `SUPER_ADMIN`, the way a role gate hides. On a public route, off is a
  404 for everyone.
- **A shared path belongs to the feature it serves, not to whatever it
  touches.** The Paystack webhook, subscriptions and Event Pass use
  Paystack but are not ticketing; only the ticket routes and the payout
  bank-details (subaccount) routes are. Subscriptions, Event Pass and SMS
  bundle purchases belong to `payments`; the webhook belongs to nothing
  and is never switched off.
- **Beyond its routes, a switched-off feature can't be reached by any
  other path.** Every refusal is a 422 checked BEFORE any tier check, so
  a tenant never hears an upgrade pitch for a feature that isn't on offer:
  - `ticketing` off: `/rsvp/validate` offers no tickets, an RSVP carrying
    a `ticketId` is refused, and no path makes an event paid: create,
    update FREE → PAID, the wizard's materialize, and publishing a draft
    saved as paid. The ticket types, the paid switch
    (`/api/events/:eventId/ticket-sales`) and the payout account
    (`/api/payments/subaccount`, its cancel link included) are 404; the
    payout worker switches nothing (changes wait); a paid event is treated as
    free by the public page, registration and check-in passes; the wizard
    ignores ticket types. `/api/ticket-orders` (checkout, status, retry) is
    404 and the ticket order worker does nothing; webhooks for ticket orders
    still land (the webhook belongs to nothing). (With it on, an event is still only made paid by
    the switch: see "Ticket sales".)
  - `publicEvents` off: no path makes an event `PUBLIC`, the same way.
    The public view, registration, share links and
    `/api/events/:eventId/registration-settings` are 404.
  - **Only a change is refused.** Saving an event that is already paid or
    public, re-sending the stored value or leaving it out, succeeds, so
    older events stay editable. Past that check the switched-off value is
    kept out of the tier and payout checks, so the save isn't refused for
    a plan or for missing bank details either.
  - `vendors` off: an `EVENT_VENDOR` user can't be created, and
    `/api/tenants/me` has no `vendorSpaceLimit`.
  - `sms` off: nothing is texted; an SMS-only guest on a send, resend or
    reminder is a per-guest failure the organiser sees, never a silent
    skip. The guest import template asks for an email for every guest and
    its examples are emails. Nobody ends up reachable only by phone: phone-only is 422 on
    guest create, and on an update that changes the contact (an update
    that leaves the contact alone, a name or the plus-ones, is never
    refused for it, so a phone-only guest from before the switch stays
    editable) (public self-registration needs an email
    whatever the flag says: the link is emailed), phone-only
    rows are refused and listed on import while the rest imports, and at
    RSVP a guest who has an email can't remove it or swap it for a phone
    (adding a phone beside it is fine; a guest who never had an email can
    still reply).
  - `invitationDesigns` off: `/rsvp/validate`'s `design` is `null` and
    emails carry no design image; `/api/events/:eventId/invitation-design`
    (the editor's routes included) and the organisers' starter list
    (`/api/invitation-starters`) are 404, and `planSettings` has no
    `invitationDesignsEnabled`. The super admin's starter routes stay (a
    flag never hides from a super admin).
  - `teamMembers` off: `/api/users` (team management, assignments,
    invitations) and `/api/team-invites` are 404. Members already added,
    their assignments and the assignment lock carry on unchanged.
  - `announcements` off: `/api/events/:eventId/announcements` is 404, and
    cancelling an event emails nobody (`guestNotification: null`); the
    cancel itself works as before.
  - `payments` off (the free launch pilot; switched back on when billing
    returns): every route that starts or changes a payment is 404:
    `/api/subscriptions` subscribe, change-tier, cancel and
    update-card-link, and `/api/events/:eventId/pass` purchase, SMS bundle
    purchase and both reconciles. The Paystack webhook keeps working, so a
    payment started before the switch still lands, and so do the read-only
    routes (current plan, plans, billing history, pass status). Every tier
    refusal is then worded without plans, tiers, passes, upgrading, buying
    or prices, with free-trial wording and the contact address instead
    ("You've reached the limit of 3 active event(s) during your free trial.
    Archive an event you no longer need, or contact us at
    admin@e-velope.co.za if you need more.";
    "Public events aren't available during your free trial. Contact us at
    admin@e-velope.co.za if you need them."), keeping its status and code.
    One place picks the wording: `tierRefusalMessage`
    (`subscription-tier-config/tier-refusal-wording.util.ts`); a new tier
    refusal goes through it.
  - `memoryHubVideo` off: no Memory Hub upload signature for a video,
    organiser or guest (422 `MEMORY_HUB_VIDEO_UNAVAILABLE`), and guest-view's
    `limits` say so (`videosAllowed: false`, `videoMaxBytes: null`,
    `allowedFormats` images only). Videos already uploaded stay and show
    to the organiser and in guest-view, and are left out of a Memory Hub
    download and the share-link gallery.
  - `memoryHubDownload` off: `POST /api/events/:eventId/memory-hub/download`
    is 404. Nothing else changes.
  - `feedback` off: `/api/events/:eventId/feedback`, `/api/admin/feedback`
    and the guest's public-sharing toggle are 404; a guest upload's
    `allowPublicSharing` is ignored (nothing recorded, and the upload goes
    through); guest-view has no `publicSharing`; the feedback request sweep
    sends nothing (an event asked later still gets its one email, while
    inside the window). Consent records already given stay.
  - `archiveMediaPurge` off (see "Archived events: Memory Hub retention"):
    the retention sweep does nothing (no reminder, no new purge, no retry of
    one begun), the super admin purge is 422 `ARCHIVE_MEDIA_PURGE_OFF` (the
    route only answers a super admin, who a flag never hides from, so the
    refusal is in the service), and events report no `mediaPurgeAt` unless
    a purge had already begun. Archiving still records `archivedAt`, and an
    archived event is still private to its guests: the flag is about
    deleting, not hiding. Switched back on, nothing is deleted at once: an
    overdue event is reminded first and purged a week later.
  - `documentFields` off (see "Document fields"): no DOCUMENT question can
    be added, nor a question changed to one (422
    `DOCUMENT_FIELDS_UNAVAILABLE`, on the rsvp-field endpoints, the full
    update and the wizard's materialize; a saved one re-sent unchanged
    still saves); both upload routes refuse with the same 422 (checked
    first, so the code is the answer however the request is shaped, rather
    than a `requireFeature` 404); guests are never shown a DOCUMENT
    question (`/rsvp/validate`, the public view), so it is never required
    and an answer to one is `RSVP_ANSWER_UNKNOWN_FIELD`; the organiser's
    view link is the global 404. **Documents already received are kept**:
    an RSVP edit keeps the guest's DOCUMENT answer and its file. Deleting
    is never switched off by it: event deletion, the purge, the sweep and
    the retention rules still delete files. Events with no DOCUMENT question are
    exactly as before.
  - `storageDeletion` off (see "Storage"): the storage worker deletes
    nothing, and an organiser's or guest's release is recorded but not
    deleted. Every deletion request is still written, to be carried out
    once it is back on. Documents and the archived-media purge go through
    the worker too, so they wait as well.
  - `storageRetention` off (see "Storage", retention rules): no rejected
    or removed item, no document is deleted by a retention rule, no
    reminder is sent, and `deletesAt` (items, and the event's
    `documentStorage`) is null. The clocks are still recorded.
  - `scheduledReminders` off (see "Reminders", scheduled reminders):
    `/api/events/:eventId/reminder-schedules` is 404 and the worker queues
    nothing. Schedules already made stay SCHEDULED; back on, an overdue one
    is taken at once and judged against the event as it is then (skipped
    if replies have closed or the event has started). The manual Remind
    button is untouched.
  - `customTiers` off (see "Custom tiers"): requests for a custom tier
    (`/api/custom-tier-requests`, `/api/admin/custom-tier-requests`), event
    templates and grants (`/api/admin/event-templates`,
    `/api/admin/event-grants`) are 404 (a super admin still reaches them,
    as with every flag), and the grant sweep delivers nothing; a grant to
    all catches up once it is back on. Granted events already made keep
    their feature set. Custom tiers themselves (the super admin's tiers,
    assigning them, their limits, the "ends in 7 days" email) and the audit
    log are not behind it.
  - `qrCheckIn` off (see "Check-in"): the scan route and the guest's
    `/api/rsvp/passes` are 404 and no pass is issued; passes already issued
    are kept, and a decline still revokes them. The guest-list check-in is
    untouched.
  Tier messages and limits never name a switched-off feature to a tenant.
- **The frontend reads `GET /api/config/features`** (public, no auth,
  `{ status: 'ok', data: { vendors: true, … } }`) and keeps no copy of the
  flags. Frontend hiding is UX; the server guard is the boundary.
- **Switching a flag off never deletes data.** Saved designs, tickets,
  vendor spaces and the rest stay exactly as they were; they are only not
  served. Switching it back on brings them back unchanged.

### Migrations and the databases

Dev, staging and prod each have their own database. Agents never apply
migrations to any of them: the human does that at deploy. Agents apply
migrations only to the test database, and only through the harness
behind the refusal guard.

**Claim queries: a materialized CTE, never `IN (... LIMIT ...)`.** A query
that claims up to n rows for a worker (`stored-file.repository.ts`'s,
`email-send.repository.ts`'s and `reminder-schedule.repository.ts`'s
`claimDue`) picks them in `WITH due AS
MATERIALIZED (SELECT ... ORDER BY ... LIMIT n FOR UPDATE SKIP LOCKED)` and
updates `FROM due`. Never `UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR
UPDATE SKIP LOCKED)`: on a plan that runs the subquery once per outer row (a
nested-loop semi join, chosen when a table's statistics are stale: new, or
emptied and refilled), each run skips the rows the UPDATE has already
changed and returns the next ones, so the claim keeps growing. With the
rows on disk in claim order (a queue's normal state) a claim of 1 took all
60 due rows. A materialized CTE runs once, whatever the plan. Until
2026-11 both claims used the `IN` form (the email queue's took 24 for a
limit of 20 on its new table). The other claims (`claimReminders`,
`claimItemsForDeletion`, the purge and reminder claims) update or insert
an explicit set (ids, a unique key), with no `LIMIT`, so they can't grow.

### Session and tokens

**The second factor (the emailed OTP) is once per device, not once per
session.** Passing an OTP on a device issues a *device token*; from then
on that device mints sessions without a code. This is deliberate. On a
phone, closing a tab is not something the user does: Android discards
backgrounded tabs whenever it wants the memory. Anything that ends
sign-in when a tab goes away signs people out at random, mid-task —
that is what caused the OTP bugs this design replaced.

**The session JWT is never persisted — not in `localStorage`, not in
`sessionStorage`, not anywhere.** It lives in `AuthService`'s memory
only, and is minted fresh on every page load by `POST
/api/auth/exchange-session`: a Firebase ID token (proves who, i.e. the
password) plus the device token (proves this device passed an OTP).
Neither alone is enough. Every tab exchanges independently on its own
load; that is expected. A reload is therefore not a logout and needs no
code.

**The device token is the one durable client-side credential, and it
lives in `localStorage` DELIBERATELY** (key `eg.device`). It has to
survive reloads, closed tabs and discarded tabs — that is its whole
purpose. The XSS exposure this implies is an **accepted risk** until
httpOnly cookies land in the production work; it is not an oversight
to be "fixed" by moving it to `sessionStorage` (which dies with the
tab and brings back the Android bug) or into memory (which dies on
reload). Do not move it without replacing the design.

**Only `AuthService` reads or writes credentials** — the device token,
the in-memory JWT, and the pending sign-in record (`localStorage`, key
`eg.otp-handoff`: an email and the code's expiry, no secret). No guard, interceptor, or component touches
them directly; that boundary is what made removing an earlier bad
implementation a single-file change. (The shared last-activity
timestamp, `eg.last-activity`, is not a credential and belongs to
`SessionActivityService`.)

**Server side:** only a SHA-256 hash of the device token is stored; the
raw value is sent to the client exactly once, in the `verify-otp`
response. **Trust extends while the device is in use:** a token is
issued for 30 days, and each successful `exchange-session` moves its
expiry to now + 30 days — but never past 90 days after it was issued
(`createdAt`). At 90 days it is refused however recently it was used,
and the next sign-in asks for a code again. An extension never shortens
an expiry already set. The token is **not rotated on use** — only the
expiry moves, the value stays the same. Every tab exchanges the same
token concurrently on load, and rotating it would make all but the
first exchange fail with a 401 and discard the device (a multi-tab
race).

**What revokes a device token:** an explicit logout (`POST
/api/auth/logout`, that one device), and suspending the user or their
tenant (every device). **An idle timeout does NOT revoke it, and nor
does merely requesting a password reset.** Anyone who knows a user's
email can request a reset, so revoking every device on the request
alone cost real users' devices — and, once SMS delivery is live, real
money — for no security gain: a **completed** reset already ends every
existing sign-in on its own. Firebase invalidates the account's
existing tokens the moment the password changes, and both
`exchangeSession` and `refreshSession` ask Google whether the token was
revoked (`verifyFirebaseIdToken`, `'required'` and `'fresh'`), so a device token
paired with the OLD password's Firebase session simply stops working
the instant the reset completes — nothing in this backend has to notice
or act.

**Every other request** (EG-80) checks the token here, with Google's public
keys kept in memory, and uses the account's status (disabled, sign-ins
ended) as last heard, asked again in the background once it is 5 minutes
old. A suspension or a sign-out made here counts at once on that server; a
password reset or another server's suspension within 5 minutes (our own
`User.isActive`, read from the database on every request, stops a suspended
user at once on all of them). **Google slow or unreachable**: open sessions go on
and are refreshed, by what was last heard; only a sign-in on a remembered
device, which must ask, is 503 `SIGN_IN_CHECK_UNAVAILABLE` after 3 seconds.

**Idle logout** signs out of Firebase (and drops the session) but
**keeps the device token**. With no Firebase identity the next load
cannot exchange, so the user really is signed out — but the device is
still trusted, so signing back in asks for the password and **not** an
OTP. That is the intended trade-off: an idle logout protects an
unattended screen; it is not a revocation. An explicit logout does
revoke, so the next sign-in asks for both.

**Idle is measured from activity, not from the token.** Two clocks,
kept apart (`SessionTimeoutService`):

- **The idle deadline = last activity + the idle limit.** "Last
  activity" is the newest interaction in *any* tab. The warning (60 s
  before) and the idle logout key off this deadline and nothing else.
  It is computed in exactly one place, `SessionTimeoutService`'s
  `idleDeadline()`.
- **The token** is a short-lived JWT that has to be renewed while the
  session lasts. Its expiry only decides *when a new token is needed*:
  near expiry, if the deadline lies beyond it, it is renewed
  (`refresh-session` while still valid, the device-token exchange once
  lapsed). **A renewal or re-mint renews the token without extending
  the deadline** — otherwise a tab that wakes and re-mints would hand an
  unattended screen a fresh idle allowance. Answering the warning
  ("Stay signed in") *is* activity, so it does move the deadline; a
  stray click on the warning's backdrop does not. If the deadline
  arrives with the warning showing and unanswered, the tab logs out —
  unless another tab saw activity after the warning appeared, which
  releases the warning and moves the deadline.

**The idle limit is the session token's own lifetime** (its `exp −
iat`), not a second number kept in the frontend. That couples it to the
backend's session JWT TTL (`SESSION_TOKEN_TTL` in the backend
`auth.service.ts`, 15 minutes): **changing that TTL for any reason
changes the idle timeout too.** Anyone shortening the TTL for security,
or lengthening it for convenience, is also moving the idle logout.

**Idle detection is shared across tabs.** Firebase sign-in is shared by
every tab on the origin, so one tab's idle logout signs out all of
them; "idle" must therefore mean idle in *every* tab, and a tab may only
idle-log-out if no tab was active within the idle limit. Activity is
broadcast between tabs (`BroadcastChannel`) and also written to
`localStorage` (`eg.last-activity`), because a frozen background tab
receives no broadcasts and must read the stored timestamp when it
wakes. Both cross-tab signals are leading-edge throttled to one per
5 seconds; each tab's own in-memory timestamp updates on every
interaction.

**A 401 from the exchange is acted on by its code.** The endpoint says
which credential it refused (see "Machine-readable codes" under
Errors), and the device token is the expensive credential to lose (it
costs an emailed code), so the client never discards it on a guess.
This applies everywhere the exchange is called (bootstrap, after the
password step, and a woken tab's re-mint — all through
`AuthService.resumeSession()`):

- `DEVICE_NOT_RECOGNISED` — discard the device token. No Firebase
  refresh, no retry: a fresh ID token cannot change that answer. After
  the password step the code step follows; on a page load, see below.
- `FIREBASE_TOKEN_INVALID` — one forced Firebase refresh
  (`getIdToken(true)`) and exactly one retry. Success keeps the device
  token. A second `FIREBASE_TOKEN_INVALID`, or Firebase itself refusing
  the refresh (`auth/user-token-expired`, `auth/invalid-user-token`),
  means the Firebase identity is gone — most likely a password reset
  completed elsewhere: sign out of Firebase, **keep** the device token,
  and show the password screen with a calm "Please sign in again". The
  device is still trusted, so no OTP follows. `DEVICE_NOT_RECOGNISED`
  on the retry is handled as above; a refresh that fails on the network
  is unknown state, and nothing is cleared.
- **No code, or a code this client does not know** — the pre-code
  behaviour: one forced refresh and one retry, and only a second 401
  discards the device token. Kept deliberately so the frontend stays
  correct against an older backend during a deploy. Do not remove it.

Never a loop: at most one retry, on any path.

**A page load never sends a code and never opens the code step.** This
replaces the old rule that a Firebase user with no usable device token
went straight to the code step (which emailed a code nobody asked for,
on devices people believed were trusted). When a load finds a Firebase
user but no usable device token — none stored, or the exchange answers
`DEVICE_NOT_RECOGNISED` (or the no-code fallback's second 401) — the
client signs out of Firebase, keeps nothing half-signed-in, and shows
the normal sign-in screen with a calm "Please sign in again on this
device." The code step appears only right after the person submits
their email and password, and the code is requested only then.

**A sign-in in progress is visible to every tab.** Reaching the code
step writes the pending sign-in record (above) to `localStorage`, valid
until the code itself expires. While a fresh record exists for the
signed-in Firebase account, a page load in ANY tab leaves Firebase
signed in (signing out is shared by every tab and would end the code
step the user is in the middle of) and shows that code step, sending
nothing. That also covers a reload, or a tab Android discarded, while
the person reads their email. The record is read, never consumed by a
load; it is removed when the code is verified, the step is abandoned
(the back arrow), the session ends, or it is found expired. From then
on the rule above applies again. A late background retry of a load
that had no verdict never touches a sign-in the user started in that
tab meanwhile.

**A refresh after a completed password reset ends the session the
same way.** `refresh-session` asks Google whether the token was revoked, so once a
reset completes elsewhere, an open session's next refresh is refused
with a **401 that carries no code** ("Your sign-in has expired or is not
valid. Please sign in again."). That endpoint's only coded 401s are `SESSION_EXPIRED` and
`SESSION_INVALID` (the session JWT itself failed); any other 401 on the
refresh request — the revoked token, a uid mismatch, a user gone — is a
verdict on the Firebase side, and ends the session as above: Firebase
signed out, device token kept, the password screen with "Please sign in
again". It is never treated as a network failure (retried), and never
clears the device token. A 403 from `refresh-session` (suspended
mid-session) shows the inactive-account message and forgets the
device, exactly as at bootstrap. Both are decided on the refresh
request itself, in the interceptor, because the proactive refresh and
the idle timer swallow a failed refresh.

**Rate limits on `/exchange-session` and its per-device limiter count
only FAILED attempts** (`skipSuccessfulRequests`). Guessing is failures
by definition, and a successful exchange is the endpoint working as
designed on a path every ordinary page load takes — counting it too
meant legitimate multi-tab use could exhaust the per-device budget on
its own, and, sharper still, South African mobile networks put many
unrelated users behind one shared carrier-grade NAT IP, so counting
successes against the IP limiter could throttle unrelated real users
the moment that shared IP's routine traffic passed the ceiling, nothing
to do with abuse. The per-device limiter keys on the SHA-256 hash of
the submitted device token, never the raw value — a rate limiter's own
in-memory store must not hold a live credential as a literal key any
more than the database should.

**A network failure never signs anyone out** — not a dropped
connection, a timeout, a 429 or a 5xx, at bootstrap or mid-session.
Only a server *verdict* ends a session (see `session-failure.util.ts`);
an unanswered request is unknown state, and the client keeps the device
token and Firebase sign-in and retries. This lesson has been learned
twice already.

**The "keep me signed in" toggle is gone on purpose. Do not reintroduce
it.** It offered a catastrophic default as a choice: unticked meant
"sign me out whenever Android reclaims the tab's memory", which nobody
would pick deliberately. Staying signed in is simply how the
application works.

### Terms of Service

**Every account must have accepted the current Terms of Service before
using e-velope.** The current version is `TERMS_VERSION`
(`src/modules/terms/terms.service.ts`, a date string). Its history:

| Version | What changed |
|---|---|
| `"2026-11-01"` | launch |
| `"2026-10-30"` | after legal review |
| `"2026-11-09"` | the Privacy Policy's update for publication |
| `"2026-12-01"` (current) | plans and billing, Event Passes, SMS, custom plans, invitation designs and content; vendor and ticketing sections removed until those features launch |

The frontend's Terms page shows the same date as its "Last updated"
(`terms-of-service.html`); change both together. Until a user has accepted that exact version, **every
authenticated route answers 403 `TERMS_NOT_ACCEPTED`**, super admins
included. The check lives in `authenticate` itself
(`auth.middleware.ts`, read in the same query as the user), so a new
route gets it without doing anything: it fails closed.

The only authenticated routes that skip it use
`authenticateAllowingPendingTerms` instead, and must stay this short list:

| Route | Why |
|---|---|
| `GET /api/terms/status`, `POST /api/terms/accept` | how the person accepts |
| `GET /api/tenants/me` | the app reads it right after sign-in, before it can show the Terms |

`/api/auth/*` (session exchange, refresh, sign-out, and register, OTP and
forgot-password) and `/api/config/features` never call `authenticate`, so
they are never blocked either. Don't add a route to the exempt list
without a reason a person who hasn't accepted needs it.

**Who it covers:** new sign-ups (registering creates the account; its
first authenticated request is a 403 until they accept), team members
joining through an invitation (the same), and every existing user, on
their next visit. **Guests are not accounts** (RSVP, public registration,
Memory Hub guest routes, the share-link gallery): none of their routes
authenticates, so none of this reaches them, whatever the organiser has
accepted.

**Acceptance is recorded append-only**: one `TermsAcceptance` row per
user per version (`userId`, `version`, `acceptedAt`), never updated (a
database trigger refuses it, as for `ConsentRecord`) and never deleted by
product code (the foreign key cascades only so hard-deleted test fixtures
take their rows with them). Accepting the same version again adds no row
and keeps the first `acceptedAt`. **A refusal isn't stored**: the person
simply can't continue.

**Bumping `TERMS_VERSION` makes everyone accept again**: the check is for
a row of the current version, not for any row. Old rows stay, as the
record of what was accepted when.

The two endpoints (both authenticated, both exempt):

```
GET /api/terms/status
  200 { status: 'ok', data: {
        currentVersion: string,          // TERMS_VERSION
        acceptedVersion: string | null,  // the caller's latest acceptance, any version
        acceptedAt: string | null,       // ISO time of that acceptance
        mustAccept: boolean } }          // true until currentVersion itself is accepted

POST /api/terms/accept   body { version: string }
  200 the same shape as the status, after accepting (mustAccept: false)
  409 TERMS_VERSION_MISMATCH  version isn't the current one: the page showed older Terms
  400 (uncoded)               version missing or not a string
```

Only the current version can be accepted, so a page left open across a
version change can't record acceptance of words the person never saw.

### TypeScript

`exactOptionalPropertyTypes: true`. Use `?? null`, never `undefined`, in
Prisma writes. For partial updates:

```ts
...(data.field !== undefined && { field: data.field })
```

Strict mode and `strictTemplates` are on in both repos. Builds must be
clean, not merely passing with warnings.

---

## 4. Domain rules

### Event lifecycle

```
DRAFT ──publish──> PUBLISHED ──(last day passes)──> COMPLETED (derived)
  │                    │
  └──────cancel────────┴──> CANCELLED (stored, irreversible)
```

A COMPLETED event can't be cancelled: 409 `EVENT_ALREADY_HAPPENED`, and
nobody is emailed. There's nothing left to call off, and guests must not
be told an event they attended was cancelled.

- `COMPLETED` is **never stored** — derived at read time from the last
  event day. The database row still reads `PUBLISHED`.
- Every path returning an event returns the **effective** status. A list
  showing `PUBLISHED` while the detail shows `COMPLETED` is a bug.
- `CANCELLED` is stored and has no reversal. Guests may already have been
  told. Cancelling emails every invited guest who hasn't declined (see
  "Announcements"); the status write is conditional, so two cancels racing
  email guests once.
- `Event.status` has exactly one writer: `eventRepository.updateStatus()`.
  Do not add another.

**What each status blocks:**

| | Send invites | Share link | Guest RSVP |
|---|---|---|---|
| DRAFT | ✗ | ✗ | ✗ |
| PUBLISHED | ✓ | ✓ | ✓ |
| COMPLETED | ✗ | ✗ | ✗ |
| CANCELLED | ✗ | ✗ | ✗ |

Guest creation and import are allowed in `DRAFT` — organisers build
their list before going live. Guest-facing Memory Hub access (the
public share-token gallery, and guest uploads) is governed by `opensAt`
**and** the event not being `CANCELLED` — not independent of event
status. **An archived event is private at once**: the gallery answers as an
inactive link, guest-view as unavailable, and guest uploads are refused
(see "Archived events: Memory Hub retention"). Organiser-side Memory
Hub management (`memory-hub.service.ts`'s non-guest methods) checks
neither `opensAt` nor cancellation — only tenant scoping and tier.

### Public vs private events

Genuinely different workflows, not a toggle:

**Private** — organiser builds the guest list, sends tokenised
invitations. Import, manual add, and send all apply.

**Public** — no organiser-built list. A shareable link is distributed;
guests add themselves by registering (below). Import, manual add, and
send are all rejected server-side.

In the UI, build **two variants**, not one screen with disabled fields.
Offering an action the backend will always reject reads as broken
software.

### Public events and self-registration

Behind `publicEvents`. A company shares one link ("register for the
year-end function here"); each person who registers becomes a guest with
their own invitation.

- **The link** carries `Event.shareToken` (`GET /api/events/:id/share-link`,
  `POST .../share-link/regenerate`; a published public event only). An
  unknown or regenerated token, or one for an event since made private, is
  a 404.
- **Settings** (`GET`/`PUT /api/events/:eventId/registration-settings`,
  organiser only, tenant-scoped and under the assignment lock): allowed
  email domains (stored lowercase without "@"; an email must be at exactly
  one of them, so `company.co.za` does not admit `mail.company.co.za`;
  empty = anyone), a cap, a closing date, the plus-ones each registrant may
  bring, which days are open (`EventDay.openForRegistration`, on by
  default; at least one), and `autoApprove` (on by default; see "Approving
  registrations" below). The **cap** counts self-registered guests who
  haven't declined plus their plus-ones, and can't be set above the plan's
  guest limit (422); registration also stops at that limit itself. The
  **closing date** defaults to the RSVP deadline and can't be after it
  (422; the deadline's own day is fine); registration closes at whichever
  comes first, because a registrant can only change their answer until the
  deadline. Both are dates: a date-only one closes at the end of that day
  (see "Dates").
- **The view** (`GET /api/public-events/:shareToken`) is exactly what the
  registration page shows, as an explicit allowlist: name, host,
  description, cover, the live days with their venue (`locationType`,
  `location`, `address`; an online day reads "Online", and its link is
  never here) and whether each is open, the event's questions (`rsvpFields`: `id`, `label`, `description`,
  `fieldType`, `isRequired`, `options`, live ones in order, exactly as the
  RSVP form receives them; DOCUMENT ones only while `documentFields` is
  on), and `registration` (`isOpen`, `reason`
  CANCELLED/CLOSED/FULL, `code`, its guest-facing `message`, `closesAt`,
  `plusOnesAllowed`, `allowedEmailDomains`). Day and question ids are the
  only ids in it (the form sends them back as `dayIds` and
  `rsvpResponses[].rsvpFieldId`). One rule decides open or not for the view,
  registration and the organiser's settings: `resolveRegistrationState`
  (`event-public/registration-rules.util.ts`). `reason` is the state the
  page lays out; `code` is the true cause, checked in this order:

  | `code` | `reason` | Means | `message` |
  |---|---|---|---|
  | `EVENT_CANCELLED` | CANCELLED | the event was cancelled | "This event has been cancelled." |
  | `EVENT_FINISHED` | CLOSED | its last day has ended | "This event has already taken place." |
  | `NOT_PUBLISHED` | CLOSED | a draft: registration has never opened | "Registration for this event is not open yet." |
  | `CLOSING_DATE_PASSED` | CLOSED | the organiser's closing date passed | "Registration for this event closed on 24 October 2026." |
  | `RSVP_DEADLINE_PASSED` | CLOSED | no earlier closing date; the RSVP deadline passed | "Replies for this event closed on 24 October 2026, so registration is closed." |
  | `NO_DAYS_OPEN` | CLOSED | every day is closed to registration | "Registration isn't open for any day of this event." |
  | `TICKETS_ONLY` | CLOSED | the event sells tickets (after `NOT_PUBLISHED`, before the dates) | "This event sells tickets, so there is no free registration. Get a ticket instead." |
  | `FULL` | FULL | the cap, the plan's guest limit or the hard ceiling | the full message |

  `null` while open. "Not open yet" is only ever a draft's. Registering
  refuses with the same `message` and the `REGISTRATION_*` code of its
  `reason` (see "Errors").
- **Opening the link:** 600 views / 5 minutes per IP
  (`publicEventViewLimiter`, `PUBLIC_EVENT_VIEWS_PER_IP_PER_5_MIN`; it was
  60). Nobody has a credential before registering, so it is keyed by IP. A
  company event's link goes out in one all-staff message and the whole
  office opens it within minutes from one IP; the page asks once per open,
  and 60 refused the 61st colleague. 600 covers ~300 people opening it
  twice. One response is the whole view, so a lower limit slows no one
  copying it; it only bounds load. Registering has its own limits (see
  "Guest-facing responses").
- **Registering** (`POST /api/public-events/:shareToken/register`: name,
  email, optional phone, `dayIds` from the open days, default all, and
  `plusOneNames` up to the allowance, and `rsvpResponses`, the answers to
  the event's questions in RSVP submit's own shape). Email is required and
  normalised before every check. Answers are checked and stored exactly as
  at RSVP (`rsvp-answers.util.ts`, same messages and codes; a registrant is
  attending, so required questions must be answered), on the registrant's
  own invite, so the guest details and the export show them like any
  RSVP's. Success creates the guest (`Guest.selfRegisteredAt`
  set) with an ACCEPTED invite offering every open day and attending the
  chosen ones, and each plus-one as an accepted Guest+Invite pair, exactly
  as RSVP creates them; then emails the personal link. **The invite token
  is never in the response**: only the email can open the invitation, or
  the domain restriction would mean nothing and a repeat registration
  would hand over someone else's invitation. Counting and writing happen
  under a row lock on the event, so two registrations can't both take the
  last seat or both create one email.
- **The answer never says whether an email or a phone is on the event.**
  Every check runs in the same order for every request, and a registration
  is answered the same way whoever is on the guest list: 201,
  `{ outcome: 'REGISTERED', emailSent, message: "Check your email for your
  e-velope." }`, byte for byte (a failed send: `emailSent: false` and one
  "couldn't send" message, also the same either way). A phone another
  guest has is saved like any other (phones aren't unique, see "Guest
  contact").
- **The same email again** creates no guest and gets exactly the answer a
  new registration with the same request would get: the success, or the
  same refusal (closed, full, no room for the party). Its own link is
  emailed to that address anyway, as "Here's your link again"
  (`buildRegistrationResendEmail`); that email is the only place that
  says they were already registered, and only its owner reads it. A form
  a new registration would be refused for (a closed day, too many
  plus-ones) is refused first and sends nothing. A cancelled or finished
  event refuses everyone and re-sends nothing, and an email outside the
  domains gets the domain refusal. If the organiser archived every invite
  the guest had, nothing is re-sent or re-created, and the answer is
  still the ordinary success. Accepted residuals: timing (a repeat writes
  nothing, so it answers a few database round trips sooner), and a
  registrant who lost their link while registration is closed or full
  sees that refusal, though the link reaches their inbox.
- **Afterwards a registrant is an ordinary guest.** `selfRegisteredAt` is a
  marker on the guest list, nothing more: they change their answer through
  `/rsvp` like anyone, and check-in lists them and their plus-ones like
  anyone. The differences: an RSVP edit that asks for more seats than
  the cap has left (adding plus-ones, or accepting after declining) is
  refused, and **the allowed domains hold at RSVP too**: changing to an
  email outside them is 422 `REGISTRATION_EMAIL_DOMAIN` with registration's
  own message (`emailDomainRefusal`, `registration-rules.util.ts`), for any
  guest on a public event with domains, or a registrant could register at
  the company address and swap it afterwards. The domains are on the
  public page, so the refusal reveals nothing. Only a change is checked:
  an address the guest already had before the domains were set never
  blocks their reply.
- **Approving registrations** (`Event.registrationAutoApprove`, the
  settings' `autoApprove`, on by default and for every event made before
  2026-11; `src/modules/registration-approval/`). **On:** everything above,
  unchanged. **Off**, for organisers who screen registrations first (a proof
  of payment, say):
  - **A registration is saved awaiting approval**, written exactly as an
    approved one (the guest, the accepted invite, the days, plus-ones,
    answers, documents) with `Guest.pendingApproval` set on the registrant
    and each plus-one, so **it holds its seats**: the cap, the plan's limit
    and the ceiling count it, and the event can't be overbooked while the
    organiser decides. **Nothing is emailed.** The answer is 201 `{ outcome:
    'PENDING_APPROVAL', emailSent: false, message: "You'll get an email once
    the organiser approves your registration." }` for every registration
    while the setting is off, new or repeat, whoever is on the list: the
    outcome follows the event's setting, never the person. A repeat by
    someone still pending sends nothing; by someone already approved it
    re-sends their link, as before.
  - **Never approved reaches nothing** (`registration-approval-gate.util.ts`).
    Every query that resolves an invite token excludes a guest who is
    pending or declined (`findByToken`, RSVP submit, document upload,
    check-in's QR lookup), so their token is exactly an unknown one, the
    same 404 and words, on every guest route: the invitation and its online
    link, submit, the program, guest-view and the photo album's uploads,
    ticket quote and payment, storage guest-release, the invitation's QR
    code (`findTokenForQr`), and a text's short link
    (`findTokenByShortCode`, POST `/api/rsvp/short-link`). (A removed guest's
    token is shut the same way, see "Soft delete".) Announcements leave them
    out (`findAudienceGuests`), as do invitation sends, reminders and
    check-in (the door list, by guest and by QR). **The cancellation email
    does reach them**, the standard one without the organiser's note (the
    note is free text meant for invited guests, and could carry details they
    were never approved to see; `findAudienceGuests`' `includePending`).
  - **Pending is not accepted.** The organiser's guest list shows them with
    `pendingApproval`. The event detail's `acceptedGuestCount` leaves them
    out and counts them apart: `pendingApprovalCount` (registrants, as the
    settings count them) and `pendingApprovalGuestCount` (their seats,
    plus-ones included, the unit of `acceptedGuestCount`). The guest export's
    "Invite Status" says "Pending approval" for the registrant and their
    plus-ones.
  - **The organiser** (`/api/events/:eventId/registrations`, `publicEvents`,
    event admins under tenant scoping and the assignment lock): `GET
    /pending` lists them, oldest first: `{ registrations: [{ guestId,
    inviteId, firstName, surname, email, phoneNumber, registeredAt,
    plusOnes: [{ guestId, firstName, surname }], attendingDays: [{ id,
    label, date }], answers }] }`, with `answers` exactly as `GET
    /api/invites/:inviteId/rsvp-responses` gives them (each with its
    `document`). `POST /:guestId/approve` sends the invitation email
    auto-approve would have sent ("You're registered", their days, their
    link), exactly once: the write is conditional on still being pending, so
    of two racing decisions one wins. `POST /:guestId/decline` sends a short
    "wasn't accepted" email carrying nothing about the event but its name
    (no dates, venue, link or button), and archives the registrant, their
    plus-ones and their invites, which frees the seats; their documents
    follow the archived-guest rule (kept, and deleted when the event
    finishes unless restored first). Both answer 200 `{ guestId, decision:
    'APPROVED' | 'DECLINED', emailSent }`. A failed send never undoes the
    decision: an approved registrant whose email failed gets their link by
    registering again. The settings view carries `pendingApprovalCount`.
  - **Refusals**, each with its code: `REGISTRATION_NOT_FOUND` (404: not a
    registrant of this event, a plus-one, unknown),
    `REGISTRATION_ALREADY_APPROVED` (409; also a registrant who came in
    while auto-approve was on), `REGISTRATION_ALREADY_DECLINED` (409),
    `REGISTRATION_GUEST_REMOVED` (409: pending, but an organiser archived the
    guest; restore them first), `REGISTRATION_DECISION_EVENT_CANCELLED` (409,
    approve and decline), `REGISTRATION_DECISION_EVENT_FINISHED` (409,
    approve only). An `autoApprove` that isn't a boolean: 422
    `REGISTRATION_SETTINGS_AUTO_APPROVE_INVALID`. Off on an event selling
    tickets: 422 `REGISTRATION_SETTINGS_APPROVAL_PAID_EVENT` (buying is the
    approval; "Ticket sales").
  - **Undecided stays undecided.** Switching `autoApprove` on approves
    nobody: those pending stay pending until decided, and registering again
    still sends them nothing (they get the answer a new registration gets).
    **When the event finishes** they stay pending: approving is refused (an
    invitation to an event that has happened), declining still works, so
    nobody waits forever for an answer; their documents go with the finished
    event's rules. **When the event is cancelled** neither decision is
    allowed; they get the cancellation email without its note.
  - **Restoring a declined registrant** (`POST /api/guests/:id/reactivate`)
    makes them pending again, not approved, together with the plus-ones
    that decline archived (stamped with the same `registrationDeclinedAt`;
    their invites too), never a plus-one removed some other way. The
    organiser then approves (which sends the invitation) or declines once
    more. Like any restore it is held to the registration cap (see "Soft
    delete").

### Document fields

Behind `documentFields`. An additional field of type **DOCUMENT** asks the
guest for a file with their RSVP or registration (a club running a
tournament wants a proof of payment). It is a question like any other
(`RsvpField`: `label`, the optional `description` every question now has,
`isRequired`), saved through the same paths (the rsvp-field endpoints, the
full update, the wizard's materialize). The answer is a document id: one
file per DOCUMENT question per guest (`src/modules/guest-document/`). Once
a question has answers it can't be changed to or from DOCUMENT (409
`RSVP_FIELD_TYPE_LOCKED`, `assertFieldTypeChangeAllowed`): the organiser
adds a new question instead.

- **Uploading goes through this server**, never browser-to-Cloudinary,
  so the file can be checked, then stored privately (see "Private
  storage"). Two routes, both public, multipart with the file in `file`:
  `POST /api/rsvp/documents` (`token`, `rsvpFieldId`; the invitation's own
  gates in RSVP submit's order: a link that isn't valid or whose guest was
  removed 404, archived 410, expired 410, not accepting replies 403, the
  deadline 410) and `POST /api/public-events/:shareToken/documents`
  (`rsvpFieldId`; only while registration is open, refused with
  registration's own code; not refused for being full). Each answers 201
  with the document: `{ id, rsvpFieldId, fileName, contentType,
  sizeBytes, uploadedAt }`.
- **The content decides the type**, never the name or the stated type
  (`guest-document-content.util.ts`): PDF (`%PDF-`), PNG and JPG by their
  signatures, XLSX as a zip whose content types name the plain workbook
  part and nothing that runs code (no VBA project, macro sheets, ActiveX,
  embedded objects, template or add-in; only the index and
  `[Content_Types].xml` are read, counted as they inflate). The name's
  extension must then be that type's own. Anything else, a renamed
  executable, a PNG called .pdf, an .xlsm under any name, a CSV or any
  other text file (a CSV opened in a spreadsheet can run formulas on the
  organiser's machine), is 422 `DOCUMENT_TYPE_NOT_ALLOWED`. At most the
  **plan's size per document** (5 MB at launch; checked by the service):
  one byte more is 413 `DOCUMENT_TOO_LARGE` naming the limit. Multer reads
  at most `GUEST_DOCUMENT_CEILING_BYTES` (20 MB), a fixed safety ceiling
  above any plan's, refusing more before the rest is read. Never written
  to disk. An upload that would take the event's kept documents over the
  plan's **document storage** is 403 `DOCUMENT_STORAGE_FULL`, checked once
  before the file is sent and again under the event's row lock with the
  row's own write (a file refused there is requested for deletion).
- **The id is the answer.** RSVP submit and registration send it as the
  DOCUMENT question's `rsvpResponses` value; it must be a live upload for
  that question on this event, and the guest's own (their invite's, at
  RSVP) or an unclaimed registration upload (at registration), else 422
  `DOCUMENT_REFERENCE_INVALID`. It is then attached, in the answer's
  transaction. A required DOCUMENT question without one is 422
  `DOCUMENT_REQUIRED` (attending only). The id is a random UUID: a
  registration upload has no other credential.
- **Replacing deletes the old file.** A second upload for the same
  question deletes the guest's earlier unsubmitted one; an RSVP naming a
  different file (or none) deletes the one sent before, once it commits.
- **Never attached within 24 hours: deleted** by the documents sweep
  (`guest-document.service.ts`, every 15 minutes, started by `server.ts`
  only). A repeat registration stores no second answers, so its upload is
  left to it. Every deletion goes through the storage worker, which
  retries a refusal.
- **Kept with its event and its guest.** Deleting (archiving) an event
  (`DELETE /api/events/:id`) deletes nothing (since 2026-11; before, its
  files went at once): they stay for 30 days, downloadable by its
  organisers, and go with the archived-media purge, after its reminder,
  counted in its `purgedCount`/`failedCount`; restoring the event before
  then keeps them (see "Archived events: Memory Hub retention").
  Removing a guest, their invite or the question deletes nothing (since
  Round B): restoring brings the files back, and those still archived when
  the event finishes are deleted then; the rest go 30 days after a cancel
  or 90 days after the finish (see "Storage", retention rules). `GET
  /api/guests/:id` carries `documentCount` (their kept documents) for the
  warning shown when archiving. A deletion never fails the request that
  caused it; it is retried.
- **The organiser** reads them in the guest details: `GET
  /api/invites/:inviteId/rsvp-responses` gives every answer a `document`,
  for a DOCUMENT answer whose file is kept `{ id, fileName, contentType,
  sizeBytes, uploadedAt }`, else `null` (a DOCUMENT question with no
  answer, or `document: null`, means nothing was received). Every kept,
  answered document of an event: `GET /api/events/:eventId/documents`,
  `{ documents: [{ id, fileName, contentType, sizeBytes, uploadedAt,
  question: { id, label }, guest: { id, firstName, surname, isArchived } |
  null }] }`, oldest first, removed guests' included (`isArchived`: the
  guest or their invite). To open one:
  `GET /api/events/:eventId/documents/:documentId/link` (event admins
  under tenant scoping and the assignment lock; `{ url, expiresAt,
  fileName, contentType, sizeBytes }`, the link downloading the file for 5
  minutes). Both are read-only and open an archived event too (its guest
  list doesn't, so the list is how its documents are reached in their 30
  days). Another tenant, a locked member, another event's document, an
  unsubmitted or deleted one: 404; a vendor, or anyone while the flag is
  off: the global 404. The guest export says "Received" or blank, never a
  link or an id.
- **The guest** gets their own files back on `/rsvp/validate` as
  `documents` (the same shape as the upload's answer), and a DOCUMENT
  answer whose file has been deleted is left out of `rsvpResponses`, so the
  form asks for it again.
- **Storage.** Documents have their own allowance (see "Tier
  enforcement"), never the Memory Hub's: they don't count in its
  `usedBytes` or quota. The organiser's event detail (`GET
  /api/events/:id`, while `documentFields` is on) carries
  `documentStorage: { usedBytes, limitBytes, nearLimit, documentCount,
  deletesAt }`: every kept document, the plan's allowance (null =
  unlimited), `nearLimit` once usage passes 80%, `documentCount` (the kept
  answered documents: what the confirmation before archiving the event
  counts), and when the kept documents are deleted: the earliest rule that
  applies (archived: the media purge's date, `mediaPurgeAt`; cancelled;
  finished), held to the retention floor; null when none applies, none are
  kept, or `storageRetention` is off. The archived event's detail carries
  it too.

### Multi-select fields

Two choice types. **DROPDOWN** is the single-answer question; the
interface calls it "Multiple choice", the stored type keeps its name.
**MULTI_SELECT** lets the guest pick one or more of the options. Not
behind a flag.

- **Options** are stored as a DROPDOWN's: `RsvpField.options`, a
  JSON-encoded list of text (`'["Vegan","Nuts, peanuts and tree nuts"]'`),
  held to `RSVP_FIELD_OPTIONS_INVALID` on every path that saves a question.
  A comma inside an option is safe. The options were never stored as
  comma-separated text. Both choice types need at least two options, none
  blank and none twice (trimmed, ignoring case), when the question is
  created or its type or options change; see "Errors" for the codes.
- **The answer is a list.** At RSVP submit and registration,
  `rsvpResponses: [{ rsvpFieldId, value: ["Vegan", "Halaal"] }]`; every
  other type's `value` stays text. Each choice must be one of the options
  (compared trimmed), none twice; `[]` is no answer. Required means at
  least one chosen when attending. Codes: see "Errors" (answers).
- **Stored** in `RsvpResponse.value` as the JSON-encoded list of the
  trimmed choices in the order given, or `''` for none (no answer, as a
  blank one is).
- **Read back as a list** (`answerValue`): the guest page's
  `rsvpResponses` (`/rsvp/validate`, so the form prefills with what it
  sends), the submit response's `rsvpResponses`, and the organiser's guest
  details (`GET /api/invites/:inviteId/rsvp-responses` and `/:id`, `value`
  a list for a MULTI_SELECT answer, text for every other). The export joins
  the choices with "; " in one cell.
- **Type changes:** once a question has answers it can't be changed to or
  from MULTI_SELECT (409 `RSVP_FIELD_TYPE_LOCKED`, as DOCUMENT): the stored
  lists and single answers don't fit each other.

### Guest contact

Exactly **one** of email or phone **at creation** (organiser create and
import). Both fields exist on the model so the other can be captured at
RSVP time. Supplying both at creation is rejected. The exception is
public self-registration, where the email is required and a phone may sit
beside it. **The rule is for creation only:** `guestService.update`
checks only the fields it changes. A name or plus-ones change is never
refused for the contact the guest already has (both, from RSVP; or
phone-only while `sms` is off). A contact change is judged on what it
leaves behind: never no contact, with `sms` off an email, and never
an email another guest on the event has (409 `GUEST_EMAIL_TAKEN`,
compared in normal form, `guestRepository.isEmailUsedByOtherGuest`).

**The database guarantees it too:** a partial unique index,
`Guest_eventId_email_live_key`, on `("eventId", lower("email"))` for live
guests (`isArchived = false`, email set), created only in
`20261009091000_guest_email_unique` (Prisma can't express it). The
migration refuses to run while any duplicate exists;
`scripts/report-guest-email-duplicates.ts` lists them, read-only. Two
writes racing past the app's check trip the index, and each path answers
with its own refusal, never a 500 (`isGuestEmailUniqueViolation`,
`guest-validation.util.ts`): organiser create, update, import and restore
409 `GUEST_EMAIL_TAKEN`, RSVP 422 `CONTACT_EMAIL_UNAVAILABLE`, and
self-registration the ordinary "couldn't send" answer (identical either
way; registering again re-sends the link; with auto-approve off, the
ordinary pending answer). Archiving a guest frees their
address; restoring them while a live guest has it is 409.

Names are nullable — a guest imported by phone supplies their name when
they RSVP.

Duplicate = same **email** on the **same event**. The same person across
two events is two unrelated records. **A phone is never anyone's
identity:** a household, a couple or a PA share one, so two guests on one
event may hold the same phone, on every path (organiser create, import,
RSVP, self-registration), and no response refuses or mentions another
guest's phone (`findDuplicateEmail`, `guest-validation.util.ts`). The one
check on a phone is inside a single import file: the same phone on two
phone-only rows is a duplicated row (a list pasted twice), refused and
listed like a repeated email ("appears more than once in this file (first
seen on row N)"). It is never compared with existing guests.

**An email another guest on the event has is refused at RSVP with one
neutral answer:** 422 `CONTACT_EMAIL_UNAVAILABLE`, "That email address
can't be used for this invitation. Please use another one.", the same
message, status and code for every cause, compared in normal form on both
sides (`guestRepository.isEmailUsedByOtherGuest`). **Accepted residual:**
refused vs accepted still tells whoever holds an invite whether an address
is on that event's guest list. Accepting the duplicate instead would make
one email two guests and break email as the identity registration and
re-sends rely on. The leak is bounded, not closed: 20 tries an hour per
invite (`rsvpSubmitInviteLimiter`), each successful try really changes
the guest's own email, and more invites cost an organiser's invitation or,
on a public event, a real inbox per registration.

**Emails are stored and compared lowercase and trimmed, everywhere** —
users, tenants, team invites, guests, sign-in lookups — through one
`normalizeEmail` (`shared/utils/email.util.ts`). Rows from before the rule
were brought in line by `20261006091000_lowercase_emails` (users, guests)
and `20261007090000_lowercase_tenant_emails` (tenants), which skip (never
merge) any row whose normalised email would collide: two users, two
tenants, or two guests on one event. `scripts/report-email-collisions.ts`
lists them, read-only. A comparison of a stored email still normalises
both sides, so a skipped row matches its other casing. The one place that
finds a tenant by email, Paystack's subscription webhooks
(`subscription.repository.ts`'s `findByEmail`), compares normalised forms
in SQL and matches **nothing** when two tenants share an address once
normalised: crediting the wrong tenant is worse than an unclaimed webhook.
A Postgres regex in a `$queryRaw` template literal needs its backslashes
doubled (`'^\\s+|\\s+$'`); a single `\s` reaches Postgres as a plain `s`.

**Phone numbers** are stored in international form, E.164 (`+27...`),
every path through `normalizePhoneToE164` (`guest-validation.util.ts`):
organiser create and edit, RSVP, self-registration and spreadsheet import.
- Written **with a country code** (`+44 7911 123456`, or `0044…`): that
  country, whatever is selected.
- Written **without one**: read in the **selected country**, the client's
  optional `phoneCountry` (ISO 3166 two-letter code, any case, e.g. `GB`;
  the frontend's country selector beside each phone field), **South Africa
  when none is sent**: `0821234567` becomes `+27821234567`. Every usual
  South African form is understood (`082 123 4567`, `27821234567`,
  `0027…`, `+27 (0)82…`). The field is `phoneCountry` in the body of `POST
  /api/events/:eventId/guests`, `PUT /api/guests/:id` (read only with
  `phoneNumber`), `POST /api/rsvp/submit` and `POST
  /api/public-events/:shareToken/register`, and a `phoneCountry` form field
  beside the file on `POST /api/events/:eventId/guests/import`, applying
  to every row without a country code.
- **Refused with a code**, never a generic "invalid": `CONTACT_PHONE_INVALID`
  (400 on organiser paths, 422 at RSVP and registration, and per row on
  import with the row's `code`), `CONTACT_PHONE_COUNTRY_INVALID` for an
  unknown `phoneCountry`. The full metadata (`libphonenumber-js/max`) is
  used, and a South African number must have 9 digits after `+27`: the
  library's ZA data also calls `+2782555` "valid". A number written with a
  country code that isn't real says "Enter a valid phone number"
  (`PHONE_FORMAT_MESSAGE`, country-neutral; "Use the format +27 82 123
  4567" until 2026-11).
- Until 2026-11 a number without a country code was refused
  ("missing a country code", `CONTACT_PHONE_NOT_INTERNATIONAL`).
- **Answers to PHONE questions follow the same rule** (the event's own
  questions, RSVP submit and self-registration; `rsvp-answers.util.ts`'s
  `phoneAnswer`): with a country code, that country; without one, the
  answer's own optional `phoneCountry` (`rsvpResponses: [{ rsvpFieldId,
  value: '07911 123456', phoneCountry: 'GB' }]`), South Africa when none
  is sent. **Stored in international form** (`+447911123456`), and answered
  back so (the submit response, `/rsvp/validate`, the organiser's guest
  details, the export read the stored value). `phoneCountry` is read on a
  PHONE answer only, and is never stored. Refused as `RSVP_ANSWER_INVALID`
  (422, see "Machine-readable codes"), never a `CONTACT_*` code: the form
  marks the question, not the contact field. A `phoneCountry` that isn't
  text is a malformed answer (400). Until 2026-11 a PHONE answer had to be
  written with a country code and was stored as typed; answers stored then
  are left as they are.

Whether a saved number can be **texted** is a separate, narrower check
(South African mobiles only; see "SMS (SMSPortal)").

**A guest may update their own contact at RSVP** (`POST /api/rsvp/submit`,
`email`/`phoneNumber`): a value sets it (normalised by the same functions
guest import uses, 422 with import's specific message when invalid),
`null` removes it, omitted or blank leaves it alone. A guest can never
remove their only contact (422). Each refusal carries its code (see
"Machine-readable codes" under Errors). Dispatch reads the guest's contact at
send time, so a changed number reaches future invites and reminders by
itself; removing the channel the invite goes out on moves
`Invite.deliveryMethod` to the one they kept.

### Host name

**Every event has a host name** (`Event.hostName`): the "From" line guests
see on the invitation and the sender name on guest emails. It is required
on event create (`POST /api/events`), every edit (`PUT /api/events/:id` and
the full update) and the wizard's materialize: missing, `null` or blank
after trimming is 422 `EVENT_HOST_NAME_REQUIRED`, and nothing is written
(`event-host-name.util.ts`'s `assertHostNamePresent`). Stored trimmed, at
most 200 characters.

**Older events saved without one aren't changed**: nothing backfills them,
and reading, publishing, inviting and the guest pages work as before (the
event name stands in, as it always has). **But their next edit must supply
one**: an edit is judged on the host name the event will have once saved,
the request's own when it sends `hostName`, else the stored one
(`assertHostNamePresentAfterEdit`). So an edit that leaves `hostName` out
is fine on an event that has one, and refused on one that hasn't, even a
full update touching only a day. The column stays nullable for those older
rows.

**Templates need none** (the internal organisation's events, see "Custom
tiers"): `POST /api/admin/event-templates` takes a template without one
(`eventService.create`'s `template` option), and its edits (`PUT
/api/events/:id`, the full update) don't ask for one (the event's tenant
`isInternal`). A sent host name is kept as usual. **A granted copy takes the
receiving organisation's name** as its host name (trimmed), never the
template's, and the organisation may change it like any event's. A name that
can't be a host name (blank, or longer than 200 characters) leaves the copy
without one: it is still made and DELIVERED, with the reason on the
recipient (`notice`, `hostNameFromOrganisation`), and its next edit asks for
a host name as an older event's does.

### Venue

**The venue belongs to the event day, not the event.** Every `EventDay`
has its own `location` (venue name), `address`, `latitude`, `longitude`.
The columns are nullable only so the migration that introduced them could
backfill old events; the API requires a non-blank location and address on
every venue day's create and update (422; an Online day has neither, see
below), judged on the day an update leaves
behind (`event-day-venue.util.ts`, shared with the wizard's materialize).
Coordinates come from the frontend's HERE address lookup, both-or-neither,
and are cleared when the address changes without new ones — this backend
never calls HERE on save. Anywhere a venue is shown reads it from the day:
`/rsvp/validate` and `/rsvp/program` per day, invitation and reminder
emails from the guest's own invited days (one line per day when several),
the check-in roster's day, vendor proximity and organiser lists from the
first day by date. Publishing refuses an event with a day that has no
venue. Event create and update take no venue at all (an older client
still sending one is ignored, not refused). The Event's own `location`,
`address`, `latitude` and `longitude` columns are dropped
(`20261004090000_drop_event_venue_columns`). `/rsvp/validate`'s
`event.location`/`address` and coordinates remain as compatibility keys,
filled from the first day's venue. The public event view no longer has
them: no client ever read it, and it shows each day's venue.

**A day can be Online instead** (`EventDay.locationType`: `VENUE`, the
default, or `ONLINE`; `onlineUrl`), for an event that happens on the
internet, an online chess tournament, say. Not behind any flag: it is a
plain option for every event. One place decides it, `event-day-venue.util.ts`,
on every path that saves a day (day create and update, the full update,
the wizard's materialize):

- **Online: no venue.** No venue name, address or coordinates (stored
  null whatever is sent), so no map and no address search. An optional
  link, **https only**: a full `https://` URL with a host, no user name or
  password, at most 2,000 characters, else 422
  `EVENT_DAY_ONLINE_URL_INVALID`. Blank or null is no link. A type other
  than `VENUE` or `ONLINE` is 422 `EVENT_DAY_LOCATION_TYPE_INVALID`.
- **Left out, nothing changes:** a new day is a `VENUE`, a saved day keeps
  its type, an online day keeps its link unless one is sent. Switching
  back to a venue needs a venue name and address like any venue, and drops
  the link. Publishing accepts an online day with no venue
  (`dayHasVenue`).
- **Existing events are unchanged.** The migration
  (`20261102100000_event_day_online`) adds the columns with `VENUE` as the
  default, so every saved day is the physical venue it was; a null type is
  read as `VENUE` too.
- **Everyone sees "Online"** (`ONLINE_VENUE_LABEL`) where a venue would be,
  with no address and no coordinates: `toDayVenueView` makes it so for the
  guest's invitation and Program tab, the public registration page, the
  check-in roster, and the `/rsvp/validate` compatibility keys.
- **The link only reaches people invited or registered:** the guest's
  own invitation (`/rsvp/validate`'s days, `toDayVenueView(day, {
  withOnlineUrl: true })`, which is also the RSVP confirmation's data),
  the Program tab, and the invitation, reminder and registration emails
  ("Online" and the link in place of the venue and address). **Never the
  public registration page** (`GET /api/public-events/:shareToken`), which
  shows `locationType` and "Online" only. Organisers get it on their own
  event views and the check-in roster. The cancellation email lists dates
  only, as before. Vendor proximity refuses an online first day with its
  own message (there is nowhere to be near).

**Venue capacity belongs to the day too** (`EventDay.capacity`, null = none;
`event-day/day-capacity.util.ts`, hotfix 2026-11). An event's days can be at
different venues, so one event-level number can't be right for each of
them. **For guests it is informational: it warns organisers and never
blocks a guest.** Nothing a guest does (RSVP, registration) and nothing an
organiser approves is refused because of it, and no guest ever sees it.
**Ticket sales are the one exception: they stop when a day is full**
(below, and "Ticket sales"), because a buyer pays for a place.

- **Set where days are saved:** day create and update, the full update,
  the wizard's materialize (`capacity` on each day, 1 to 100,000, else 422
  `EVENT_CAPACITY_INVALID` naming the day). Returned on every day row. On an
  update, left out keeps the stored number and null clears it. **An online
  day has none:** a capacity sent for one is 422
  `EVENT_DAY_CAPACITY_ONLINE`, and a day switched to online loses its
  number. A database CHECK (`EventDay_capacity_check`) holds both rules.
- **Who counts on a day** (`day-capacity.util.ts`'s `countDayBreakdown`,
  the one count, in two modes):
  - **Guests:** an `Attendance` row for that day whose invite is live and
    `ACCEPTED` and whose guest isn't awaiting approval. Plus-ones have their
    own invite and rows, so a guest and each plus-one count one each. It is
    `acceptedGuestCount`'s rule, applied per day. So a registration awaiting
    approval counts once it is approved. **A single-day invitation counts
    without a choice:** a "yes" to an invitation with one live day attends
    that day even when the answer names no day (RSVP submit); registration
    without `dayIds` already attends every open day. With several days, a
    "yes" that names none attends none.
  - **Sold tickets:** each `VALID` ticket of a confirmed order (PAID, or a
    chargeback still open) whose order item admits the day (every day of
    the event, or its chosen ones: the checkout snapshot, as at the door).
    Cancelled, refunded and reversed tickets never count.
  - **Held tickets:** the tickets of checkouts whose hold still stands (not
    given back, not expired). An expired hold never counts, even before the
    worker gives it back.

  **ATTENDING** (`countAttendingForDays`) is guests + sold tickets: every
  `attendingCount` and every capacity warning. **CHECKOUT**
  (`countTakenForCheckout`) is guests + sold + held: what ticket sales stop
  at (checkout, retry, the public availability, the sales summary). Holds
  never reach organisers' counts or warnings. **Tickets never count towards
  the plan's guest limit**, nor `acceptedGuestCount`.
- **No capacity lock and no refusal for guests.** RSVP submit,
  registration and approval take only the locks they took before the hotfix
  (registration's event lock; RSVP's for the registration cap and the guest
  ceiling). A guest on a day full of tickets is accepted and only warns.
- **Ticket sales stop when a day is full** (`ticket/ticket-day-capacity.util.ts`).
  For every day with a capacity that each type in an order admits: sold +
  held + attending guests + this order's tickets admitting the day must not
  exceed the capacity, else 409 `TICKET_ORDER_DAY_FULL` (wording in "Ticket
  sales"). Atomic without a lock on the day: `EventDayTicketCount` keeps each
  capped day's tickets sold and held and guests attending, and a place is taken by one conditional
  `UPDATE` ("Ticket sales", Stock); two buyers racing for a day's last place,
  even on different types, get one hold. The type's own quantity is checked
  first (`TICKET_ORDER_NOT_ENOUGH_LEFT`). Freeing a place (cancelling, a
  refund or lost chargeback, a hold failing or expiring) frees it at once. **A day with no capacity, and
  every online day, has no limit.** Tickets never
  pass a day's capacity: a payment arriving after its hold was given back takes
  a place only if one is left, else it is refunded ("Ticket sales",
  Confirmation).
- **Warnings, organisers only:** `capacityWarnings: [{ eventDayId, label,
  capacity, attending, message }]`, one per day with more people attending
  (ATTENDING: guests and sold tickets) than its capacity (at or under it,
  none), message "Saturday has 520 people attending, over its venue
  capacity of 500." On:
  - the event detail (`GET /api/events/:id`, and the full update's
    response, which is the detail): every live day over capacity;
  - `PUT .../days/:id` and `PUT /api/events/:id` (legacy capacity): the
    days whose capacity the save changed, if over;
  - approving a registration (`POST .../registrations/:guestId/approve`):
    the registrant's days now over, so the organiser sees it as they approve.

  Organisers also get `attendingCount` (ATTENDING: guests and sold
  tickets) on each `eventDays` entry of the event detail. The ticket types
  list warns separately when the types' quantities for a day exceed it
  ("Ticket sales"). Guests' responses never carry capacity, a count or a
  warning: not `/rsvp/validate`, RSVP submit, the public page or
  registration, nor any email. The public page shows each ticket type's
  availability only, never a day's capacity.
- **Lowering below attendance is allowed** (below what's sold too): nobody
  is removed, guests can still accept, no ticket is cancelled, and the
  save's response carries the warning. Further ticket sales for that day stop.
- **`Event.capacity` is deprecated**, kept and never read. The migration
  (`20261125090000_event_day_capacity`) copied it to every venue day of its
  event. **Compatibility until the frontend sends day capacities:** a
  request that sends the event-level `capacity` and no capacity on any day
  has it applied to every live venue day (`PUT /api/events/:id`: to the
  saved days whose number it changes; the full update: to every venue day
  in its `days`, or to the saved ones when `days` is left out; the wizard:
  to every venue day of the draft). Each logs `[day capacity] deprecated:
  ...` with the route and event id only. The event column is still written
  so a rollback has its value. `POST /api/events` creates no days, so its
  capacity only reaches the column. Remove the column with that rule.
- **Staging and production:** `scripts/sql/day-capacity-check.sql` is
  read-only: multi-day events whose venue days are at different venues
  (their organisers should check each day's number), days already over
  capacity (organisers will see a warning), events whose old capacity was
  outside 1 to 100,000 (not copied), and accepted single-day invitations
  from before the hotfix that record no day (missing from that day's count).
- **Plan guest limits are separate** and unchanged; tickets never count
  towards them, and a day's capacity is the only cap on tickets beyond each
  type's own quantity. So is the registration cap (`Event.registrationCap`).
  Never conflate the three.

### Event program

A program is **visible to guests by default** (`isPublished` true on
creation); `isPublished: false` hides it. A program item created without
`order` goes to the end of its program's list.

`ProgramItem.eventDayId` is nullable — `NULL` does not mean "no day
assigned" or an error state, and it is **not** unconditionally "every
day" either. A day-scoped item (`eventDayId` set) shows only under that
one day, unchanged. A `NULL` item is guest-facing-rendered
(`POST /api/rsvp/program`, `eventProgramService.getProgramForInvite`)
by matching its `startTime`'s **UTC calendar date** against the
event's own `EventDay.date`s: if exactly one (or more, if two days
somehow share a date) of the event's days has that date, the item shows
under that day only, same as if `eventDayId` had been set explicitly.
Only when the item's date matches **none** of the event's days does it
fall back to the old "standing item" behaviour — shown under every one
of the **guest's invited** days (never every day on the event; a guest
sees only their own invited days regardless). Date matching happens
against the full event, but display scope always stays the guest's
invited days. Within a day, items are sorted by `startTime` then
`order`. `eventDayId`, when provided on create/update, must belong to
the same event as the program itself — 422 otherwise.

The organiser program UI sets `eventDayId` through a day picker on every
item, required when the event has more than one day and hidden on a
single-day event (where an item is left `NULL` and date-matching above
places it). The API requires it too: on an event with more than one live
day, creating an item without `eventDayId`, or clearing it, is 422. An
update that leaves it out keeps what is stored, so an older `NULL` item
can still be edited. Items created before the picker, and any left `NULL`,
still resolve by date as described.

The wizard's materialize does it all in its one transaction. Each program
item names its day by `dayIndex`, its position in the draft's `days` list
(the days have no ids until materialize creates them): required on a
multi-day draft, optional on a single-day one (left `NULL`), 422 when it
isn't a whole number naming one of the draft's days. `program.isPublished`
is honoured (absent means visible). No follow-up calls are needed.

### Event days and program items: dates

Two rules the wizard enforces, enforced on the server too, by one helper
each that every path calls (`event-day-validation.util.ts`'s
`assertDayDateNotPast`, `program-item-validation.util.ts`'s
`assertItemStartsOnItsDay`):

- **A day's date can't be in the past.** A new or changed date earlier than
  UTC today minus one day is 422 `EVENT_DAY_DATE_IN_PAST`. The one day of
  slack is for organisers behind UTC, whose today is still UTC yesterday:
  events have no time zone (see Known gaps), so the server can't know the
  organiser's own today. **Only a new or changed date is judged:** a saved
  day re-sent with its date unchanged is never refused, so an event that
  has already happened stays editable. Day create and update, the wizard's
  materialize and the full event update.
- **An item with a day starts on that day.** Its start time's UTC date must
  equal the day's date, or 422 `PROGRAM_ITEM_DATE_NOT_ON_DAY`. Judged on the
  item a change leaves behind (stored values filling in what isn't sent),
  and only when something about it changes: creating it, a new start or a
  new day, or (in the full update) its day's date moving without it. An
  older item already off its day can still be renamed. An item with no day
  (`NULL`) is placed by date as above and has nothing to match. Item create
  and update, materialize and the full update.

### Editing an event: the full update

**In edit mode, the wizard's steps change nothing on the server. Next only
moves between steps; every change is held until "Save changes", which
sends the whole event in one all-or-nothing request. Leaving without
saving discards everything. "Save changes" is blocked only by invalid
fields; with nothing changed, it sends nothing and says "No changes to
save".** (Events being edited may already be live: guests must never see a
half-applied edit, such as a new date before the organiser has saved.)

That request is `PUT /api/events/:eventId/full` (`src/modules/event-full-update/`),
organiser only (`requireEventAdmin`), scoped and under the assignment lock
through `eventService.getById` like every event lookup. The per-part
endpoints (`PUT /api/events/:id`, `/days`, `/tickets`, `/rsvp-fields`,
`/program`, `/program/:programId/items`, `/memory-hub/:id`) stay for the
other screens that use them.

The body, every key optional (a key left out leaves that part alone):

```
{
  event?:      { name?, description?, hostName?, coverImageUrl?, coverImagePublicId?,
                 coverImageBytes?, visibility?, ticketing?, rsvpDeadline?, capacity?,
                 ticketsRefundable?,                        // PUT /api/events/:id's body; capacity deprecated (see "Venue")
                 showOnWebsite? },                          // PUT /api/events/:id/website's body
  days?:       [{ id?, label?, date?, startTime?, endTime?, locationType?, location?, address?,
                  latitude?, longitude?, onlineUrl?, capacity? }],  // PUT .../days/:id's body
  tickets?:    [{ id?, name?, description?, priceCents?, quantity?, salesStart?, salesEnd?,
                  admittedDayIds?, maxPerOrder?, sortOrder?, status? }],   // POST/PUT .../tickets's body
  rsvpFields?: [{ id?, label?, description?, fieldType?, isRequired?, options? }],  // options: a JSON-encoded list of strings (DROPDOWN and MULTI_SELECT)
  program?:    { title?, isPublished?,
                 items?: [{ id?, title?, description?, startTime?, durationMins?, dayIndex? }] },
  memoryHub?:  { opensAt?: string | null }
}
```

- **Each list is the whole list as the organiser left it.** A row with an
  `id` is a saved row, updated only where it changed; a row without one is
  new (and needs what its create endpoint needs); a saved row missing from
  the list is **archived**, as its DELETE does, never deleted. An `id` that
  isn't one of this event's live rows is that endpoint's 404 ("Event day
  not found", "Ticket not found", "RSVP field not found", "Program item not
  found"). The same id twice, or a list that isn't a list of objects, is an
  uncoded 400.
- **Order is position.** A question's and an item's `order` is its place in
  its list.
- **An item names its day by `dayIndex`**, its position in this request's
  `days` (a new day has no id yet), as materialize does; with `days` left
  out, its position in the event's live days by date (as GET returns them).
  `null` is no day. Left out on a saved item, its stored day is kept, as
  `PUT .../items/:id` keeps it. The multi-day rule is the item endpoints'.
- **Every check is its part's own**, through the same helpers (see "Event
  days and program items: dates", the venue, label, ticket, question and
  item helpers, and `event.service.ts`'s `assertEventFieldsValid` and
  `assertEventUpdateAllowed`), so every refusal has the same status, words
  and code as the per-part endpoint, and is judged on the event this save
  leaves: the RSVP deadline against the days it ends with, day labels
  unique across the resulting days, an item against its resulting day. A
  new question is the custom-questions tier gate, as on its POST. With
  `ticketing` off, a change to tickets is 422 with paid ticketing's own
  message (their routes are 404); re-sending them unchanged is fine.
  Ticket rows are in cents since ticket sales Round A (`price`,
  `totalQuantity`, `isAvailable` are 400 `TICKET_FIELD_RENAMED`); a row
  names its admitted days by saved day ids only (a day this save creates
  has none yet); a removed row with sales is 409 `TICKET_TYPE_HAS_SALES`;
  `event.ticketing` can't become PAID here (`TICKET_SALES_USE_SWITCH`).
- **`event.showOnWebsite`** follows `PUT /api/events/:id/website` (the same
  function), judged on the visibility this save leaves: on with a private
  event, going private in the same request included, is 422
  `EVENT_WEBSITE_PUBLIC_ONLY`; `publicEvents` off, its 422; off the
  organisation's plan, 403 `EVENT_WEBSITE_NOT_ON_PLAN`; not true or false,
  422 `EVENT_WEBSITE_INVALID`. Off is always allowed, the stored value
  re-sent isn't held to the plan, and on makes the share token if there is
  none. Left out, it is unchanged; going private clears it. With
  `publicWebsite` off (that route is 404), switching it on is an uncoded 422
  here and everything else still saves.
- **Removing a day** follows DELETE `.../days/:id`: it is archived, with no
  refusal of its own. An archived day keeps its label, and the unique
  `(eventId, label)` index counts archived days, so a new day can't take a
  label a removed one held (409, the day endpoints' message), exactly as
  after a DELETE. Two saved days may swap labels in one save.
- **Cancelled and completed events follow today's rules**, which is none:
  no per-part edit endpoint refuses them, so this doesn't either.
- **All or nothing.** Every part is checked first, with nothing written;
  then only what changed is written, in one transaction holding the event's
  row lock (`eventRepository.withEventWriteLock`), so a refusal the
  database gives mid-save rolls back what was already written. A save that
  changes nothing writes nothing. A replaced cover is destroyed in
  Cloudinary only after the save commits.
- **The response** is `200 { status: 'ok', data }`, `data` exactly `GET
  /api/events/:id`'s (the event with its days, tickets, questions, program
  and items, Memory Hub and Event Pass, effective status, plus
  `acceptedGuestCount` and `guestLimit`), so the wizard can re-baseline
  from it.

### Duplicating an event

`POST /api/events/:id/duplicate`, organiser only (`requireEventAdmin`),
the source scoped like every event lookup (`eventService.getById`, tenant
and assignment lock; another tenant's or an unassigned event is 404).
Live, finished, cancelled and archived events can all be duplicated; the
source is only read. The engine is `eventDuplicateService.copyEvent`
(`src/modules/event-duplicate/`), callable without a request for a caller
that has already decided the source may be copied (later: plans granting
events); the route's `duplicate` scopes the source and calls it.

```
{ name: string, firstDate: 'YYYY-MM-DD', copyGuests?: boolean }   // copyGuests off by default
→ 201 { status: 'ok', data: <GET /api/events/:id's data for the copy> & {
        duplication: { sourceEventId, shiftDays, coverCopied, designCopied,
                       coverMissing, designMissing, designNotOnPlan, guestsCopied,
                       clearedDates: ('rsvpDeadline' | 'registrationClosesAt')[] } } }
```

- **The copy** is a new DRAFT (unpublished, never archived or cancelled) in
  the source's organisation, created by the caller. Nothing is sent.
- **Dates**: the first live day moves to `firstDate`, and every other date
  moves by the same whole number of days (`shiftDays`): later days (keeping
  their spacing), day start and end times, program items, the RSVP
  deadline, the registration closing date and the Memory Hub's opening.
  `firstDate` follows the day rule (422 `EVENT_DAY_DATE_IN_PAST`); missing
  or not a date, 422 `DUPLICATE_EVENT_DATE_INVALID`. A deadline or closing
  date the shift leaves in the past is left empty instead (listed in
  `clearedDates`). An event with no days keeps its dates as they were.
- **Copied**: name (the new one), description, host name, capacity,
  visibility, ticketing, tickets-refundable, the live days (label, venue and
  coordinates, VENUE/ONLINE and online link, open for registration), the
  live program (title, shown to guests or not, items with their days;
  an item on a removed day isn't copied), the live questions with every
  setting (type, required, options, description, order; document
  questions included), registration settings (email domains, cap, closing
  date, plus-ones, auto-approve), Memory Hub settings (title, description,
  opening; a public hub gets its own new share link), the invitation
  design (an upload as a copied file; a CANVAS design
  with its card and every image as copied files, its document and SVG
  naming the copies, and only onto a plan with `invitationDesignsEnabled`:
  otherwise the copy has the default design and `designNotOnPlan` is true;
  a leftover TEMPLATE row is no design, so it isn't copied),
  the cover (an upload as a copied file, an external link as it is).
- **Files** are new files in the copy's own folder with their own
  StoredFile rows (see "Storage"), copied before the transaction. One
  already gone (purged after archiving, say) means the copy has none (for a
  CANVAS design, any one of its files gone means no design, the copies
  already made released):
  `coverMissing`/`designMissing`, no error.
- **Guests, only with `copyGuests: true`**: live guests who aren't
  plus-ones and aren't awaiting approval (removed and declined ones are
  archived, so never copied), with names, email, phone and plus-ones
  allowed, and their days mapped to the copy's (a guest whose every day was
  removed from the source gets every day of the copy). Each gets a fresh,
  unsent PENDING invitation, because that is where a guest's days are
  recorded (as for any guest an organiser adds). Never their replies,
  statuses, documents, check-ins, short codes, tokens or self-registration
  marker. A public event's guests registered themselves: `copyGuests` on a
  public event is 422 `DUPLICATE_EVENT_GUESTS_PUBLIC_EVENT`. The plan's
  guest limit applies (the existing 403), before anything is copied.
- **Never copied**: invitations as sent, RSVP answers and per-day replies,
  check-ins, Memory Hub photos and videos, guests' documents, tickets and
  sales, Event Passes and SMS bundles, reminder schedules and reminder
  logs, announcements, email sends, short links, the event's share token
  (the copy makes its own when asked), organiser feedback and consent
  records, retention and purge claims, and the source's team assignments.
- **Assignment**: the copy follows the create rule: a locked member who
  duplicates is assigned to the copy, in the same transaction; anyone else
  isn't, and the source's other assignments are not carried over.
- **The plan**: the same rules as creating an event: the active-event limit
  (403 `EVENT_LIMIT_REACHED`, re-counted under the creation lock, see
  "Errors"), and the creation gates for what the copy carries (public,
  additional fields, document questions while `documentFields` is off).
  **The copy is always FREE** (since ticket sales Round A): its ticket types
  aren't copied, and only the paid switch makes an event paid. A source
  that was public or had additional fields thanks to an Event Pass is
  refused on a plan without them; the pass isn't copied.
- **All or nothing**: files are copied first, then everything else in one
  transaction. Any failure after a file was copied requests every copied
  file for deletion and deletes it at once where possible (the unsaved
  sweep is the backstop).
- **For a grant** (`copyEvent` with `grant`, see "Custom tiers"): the copy
  goes to the recipient tenant, carries the grant's feature set
  (`eventGrantId`, `grantedTier` / `grantedCustomTierId`), is made by its
  first active tenant admin, is never assigned, never has guests, is never
  paid (422 `GRANTED_EVENT_TEMPLATE_NOT_COPYABLE`), and isn't held to the
  event limit or the creation lock; its creation gates are checked against
  the tenant's plan raised by that feature set. A grant that **includes
  invitation designs** gives the copy `grantedInvitationDesigns`, so its
  CANVAS design is copied (with new files) whatever the recipient's plan.
  Duplicating a granted event
  through the route makes an ordinary event: the grant isn't copied, like a
  pass.

### Custom tiers

Beside Free, Spark, Celebrate and Elevate (a fixed list: the
`SubscriptionTier` enum and `SubscriptionTierConfig`), a super admin's own tiers
(`CustomTier`): a free trial, a group deal, an individual arrangement.
**Invoiced outside the app: never sold, never charged through Paystack.**
Module `src/modules/custom-tier/`.

**A custom tier has the standard tiers' settings** (the same limits, `null`
= unlimited, and switches, validated the same way,
`tier-limit-validation.util.ts`), a unique name (case-insensitively), a
description, and `isActive`. Retired (`isActive: false`) it can't be
assigned, to a tenant or a grant (422 `CUSTOM_TIER_RETIRED`); tenants
already on it keep it until moved. Never deleted. The migration made the
first, "Free trial" (`custom_free_trial`), with Celebrate's settings as
they were (the seed's Celebrate values on a database with no Celebrate row).

**One resolution** (`subscription-tier-config/effective-plan.util.ts`, see
"Tier enforcement"). `resolvePlanIdentity` (pure): a tenant with
`customTierId` and no `customTierEndsAt`, or before it, is on its custom
tier, whatever its billing fields say; otherwise on the standard tier its
billing gives (`resolveEffectiveTier`). Worked out when read, never swept,
like the grace period: **after the end date the tenant is back on Free**
(its billing has no active subscription, since one blocks the assignment).
`resolveTenantPlan` gives the plan's settings, `resolveEventPlan` one
event's:

- **A standard tier with an Event Pass: the pass rule unchanged** — the
  pass's tier when it ranks above the tenant's, its settings whole
  (`resolveEventEntitlement`). A tenant on a standard tier is unaffected by
  custom tiers.
- **A custom tier with an Event Pass, and any granted event: per setting,
  the more generous wins** (`mostGenerousPlanValues`): a switch is on if
  either has it, a limit is the larger, unlimited beats any number. A
  "Free trial" with 400 guests keeps 400 under a Small pass (50); with a
  Large pass its Memory Hub is Elevate's unlimited; a pass adds SMS to a
  trial without it. The pass's own guest number (`EVENT_PASS_GUEST_CAP`)
  and SMS bundle work as before (`resolveGuestLimit`, `assertSmsSendable`).

Places that list, rank or switch on tiers, and what each does with a custom
tier: every enforcement point (event creation gates and limit, restore,
update gates, guests, export, SMS, Memory Hub access and quota, documents,
paid ticketing and payout readiness, vendor marketplace, vendor spaces)
reads the effective plan; vendor discovery's priority placement takes the
standard and custom tiers with `vendorPriorityPlacement`
(`plansWithCapability`, `isPriorityPlan`); `/me`'s `planSettings` and
`customTier`; `/api/subscriptions`' `customTier`; the event detail's
`guestLimit.planName` (`tenantTier` null on a custom tier) and `plan`
(below); the super admin tenant list's `customTier`. Not touched, on purpose: the standard tier
admin (`/api/subscription-tiers`, standard tiers only), subscription
pricing and `TIER_RANK` in billing (paid standard tiers only), Event Pass
ranks (`EVENT_PASS_TIER_RANK`, passes only), the pass's tier mapping, and
sign-up (new tenants are on Free, never a custom tier).

**Assigning** (super admin, audit-logged):

```
PUT    /api/admin/tenants/:tenantId/custom-tier
       { customTierId, endsAt?: 'YYYY-MM-DD' (through that UTC day) | ISO date-time | null,
         confirmSubscriptionCancelled?: boolean }
       → 200 { tenantId, customTier: { id, name, description, endsAt }, assignedAt }
DELETE /api/admin/tenants/:tenantId/custom-tier → 200 { tenantId, customTier: null }
```

Many tenants share one tier. The end date is optional and must be in the
future (422 `CUSTOM_TIER_END_DATE_INVALID`). **A tenant with an active
Paystack subscription** (a subscription code, not cancelled at period end:
subscribe's own test) is refused, 409 `CUSTOM_TIER_ACTIVE_SUBSCRIPTION`,
until the super admin cancels it in Paystack and sends
`confirmSubscriptionCancelled: true`; the tenant's billing state is then
cleared to Free in the same write (subscription code and token, tier,
period, dates), recorded in the audit entry. The internal organisation
can't be assigned (422 `CUSTOM_TIER_INTERNAL_TENANT`). Taking a tenant off
puts it on what its billing gives (Free, normally). **A paid subscription
landing** (Paystack's `subscription.create`) takes the tenant off its custom
tier: what it now pays for is its plan. **A trial converts by subscribing**:
a tenant on a custom tier may subscribe in the app like any other
(`canSubscribe` is true unless another reason applies, "A subscription's
state"), and the subscription's `subscription.create` takes it off the
custom tier.

**Seven days before the end date** the organisation's address
(`Tenant.email`) is emailed once ("Your <tier> plan ends on <date>"),
claimed once per assignment and end date (`customTierEndingNoticeSentAt`,
cleared when either changes), by the hourly sweep
(`custom-tier-ending.service.ts`, `startCustomTierSweeps`). The end itself
needs no sweep.

**Not for sale.** Custom tiers are never in `/api/subscriptions/plans` (the
standard prices only), and subscribe and change-tier take only Celebrate
or Elevate, monthly or annual (422 `SUBSCRIPTION_PLAN_UNKNOWN` before
anything is saved or Paystack is called; an unknown tier used to be a 500).
A tenant on one sees its name, limits and end date (`customTier`,
`planSettings`), and its refusals carry the contact wording ("Tier
enforcement"). It is asked for no payment unless it chooses to subscribe
to a standard plan, which it may (a trial converting; see "A paid
subscription landing" above).

The super admin's routes (global 404 for anyone else):

```
GET  /api/admin/custom-tiers          → [CustomTier & { tenantCount }]   (active first; tenantCount = on it now)
POST /api/admin/custom-tiers          { name, description?, <limits>, <switches> } → 201 CustomTier
GET  /api/admin/custom-tiers/:id      → CustomTier
PUT  /api/admin/custom-tiers/:id      { any of those, isActive? } → CustomTier   (409 CUSTOM_TIER_NAME_TAKEN)
```

**Requests** (behind `customTiers`). A tenant admin asks for a custom tier:

```
POST  /api/custom-tier-requests  { needs, expectedEvents?, expectedGuests?, contactName, contactEmail, contactPhone?, contactPhoneCountry? }
      → 201 CustomTierRequest & { adminNotified: boolean }
GET   /api/custom-tier-requests  → their own, newest first
GET   /api/admin/custom-tier-requests[?status=NEW|IN_DISCUSSION|ACCEPTED|DECLINED]
      → [CustomTierRequest & { tenant: { id, name, email } }]
PATCH /api/admin/custom-tier-requests/:id  { status?, note? }
      → CustomTierRequest & { tenant, noteEmailed: boolean | null }
```

Saved, then emailed to admin@e-velope.co.za (`LAUNCH_CONTACT_EMAIL`,
Reply-To the contact); a failed email never loses it. The super admin moves
its status (any order) and may reply with a note (at most 1,000
characters), emailed to the contact (Reply-To the admin address) and kept
as `adminNote`. Each change is audit-logged against the tenant.

**The contact phone follows every other number's rules**
(`normalizePhoneToE164`, `resolvePhoneCountry`; see "Guest contact"):
optional; a number without a country code is read in `contactPhoneCountry`
(an ISO two-letter code, any case), South Africa when none is sent; one
written with a country code keeps it; saved in international form
(`+27821234567`). A number that isn't valid is 422 `CONTACT_PHONE_INVALID`,
an unknown country 422 `CONTACT_PHONE_COUNTRY_INVALID` (the shared 400s
re-raised as 422, as at registration); nothing is saved or emailed.

**Granted events** (behind `customTiers`, module `src/modules/event-grant/`).
The super admin builds a template in **the internal e-velope organisation**
(`Tenant.isInternal`, `evelope_internal`, made by the migration, stored on
Elevate, never billed): created with `POST /api/admin/event-templates`
(`POST /api/events`' body, **no host name needed**: see "Host name"), then edited through the ordinary event routes
(a super admin may edit any event): days, program, questions, its cover and
its invitation design, uploads included, **with the same `StoredFile`
records and paths as any event** (`<env>/t/evelope_internal/e/<eventId>/…`).
A super admin's cover signature with no `eventId` (a new template's cover,
`POST /api/uploads/signature { purpose: 'EVENT_COVER' }`) is signed into
the internal organisation's cover folder (`<env>/t/evelope_internal/cover`),
so only a template can take it; with `customTiers` off it is still 400
(`eventId` required). No tenant can see a template: tenant scoping, since no
tenant's user is in that organisation, so it stays empty of anything a
tenant could reach:

- **Never in the super admin's tenant list** (`GET /api/tenants`, so not a
  grant or assignment choice either); reached through
  `/api/admin/event-templates/organisation`. `GET /api/tenants/:id` still
  opens it, with `isInternal: true`.
- **No users and no vendor spaces**: `POST /api/users` or
  `POST /api/vendors` naming it is 422 `TENANT_INTERNAL`
  (`tenant/internal-tenant.util.ts`), since a user there would see every
  template and vendor discovery is cross-tenant. Not assignable a custom
  tier (`CUSTOM_TIER_INTERNAL_TENANT`), never a grant's recipient.

Then grants it:

```
GET  /api/admin/event-templates/organisation → { id, name }
GET  /api/admin/event-templates              → its events
POST /api/admin/event-templates              → 201 the event
POST /api/admin/event-grants  { sourceEventId, name?, firstDate?: 'YYYY-MM-DD',
       grantedTier?: 'FREE'|'CELEBRATE'|'ELEVATE' | grantedCustomTierId?: string,   (exactly one)
       includesInvitationDesigns?: boolean,   (left out: true when the template has a design)
       tenantIds?: string[], toAllTenants?: boolean, allTenantsUntil?: ISO date-time }
     → 201 EventGrantView
GET  /api/admin/event-grants, /:id            → EventGrantView(s)
POST /api/admin/event-grants/:id/recipients { tenantIds } → EventGrantView
POST /api/admin/event-grants/:id/apply-design { dryRun?: boolean }
     → { grantId, dryRun, includesInvitationDesigns, copies, updated, alreadyHadDesign,
         skippedInactive, failed: [{ tenantId, eventId, reason }] }
     422 EVENT_GRANT_TEMPLATE_NO_DESIGN when the template has no design
EventGrantView = { id, sourceEventId, sourceEventName, name, firstDate, grantedTier,
  grantedCustomTier: { id, name } | null, includesInvitationDesigns, toAllTenants, allTenantsUntil, createdByUserId,
  createdAt, recipients: [{ tenantId, tenantName, status: 'PENDING'|'DELIVERED'|'FAILED',
  eventId, failureReason, notice, deliveredAt }] }
     notice: a DELIVERED copy's caveat (its host name couldn't be the organisation's
     name, so it has none yet), else null
```

Each recipient gets its own copy through the duplicate service (see
"Duplicating an event", for a grant): a DRAFT with the grant's feature set,
the organisation's name as its host name (see "Host name"),
**not counted against the event limit** (`countActive` leaves out
`eventGrantId`, and restoring one is never refused for the limit), and an
email to the organisation's address that it's ready. **Once per tenant**:
one `EventGrantRecipient` per grant and tenant (unique), claimed before the
copy and marked DELIVERED in the copy's own transaction; a failed copy is
FAILED with its reason, retried only when the super admin chooses the
tenant again; a crash's PENDING is taken again after 15 minutes. Chosen
tenants are delivered in the request, one at a time (at most 200 a
request). **A grant to all** reaches every tenant created before
`allTenantsUntil` (existing ones and sign-ups until then, never the
internal organisation or an archived one), delivered by the 5-minute sweep
(`eventGrantService.sweep`, `startEventGrantSweeps`), so a sign-up has it
within minutes. Refused: a template not in the internal organisation (404
`EVENT_GRANT_TEMPLATE_NOT_FOUND`), a paid one (422
`EVENT_GRANT_TEMPLATE_PAID`), no or two feature sets (422
`EVENT_GRANT_PLAN_REQUIRED`), no recipients or no future date for a grant to
all (422 `EVENT_GRANT_RECIPIENTS_REQUIRED`), an unknown tenant (422
`EVENT_GRANT_TENANT_UNKNOWN`), a first date that has passed (422
`EVENT_GRANT_DATE_INVALID`), `includesInvitationDesigns` not a boolean (422
`EVENT_GRANT_DESIGNS_INVALID`).

**Invitation designs with a grant** (hotfix/designs-configurable,
`20261201120000_grant_invitation_designs`). A grant that includes them
(`EventGrant.includesInvitationDesigns`) copies its flag onto each copy
(`Event.grantedInvitationDesigns`), and `resolveEventPlan` then has
`invitationDesignsEnabled` on for that event whatever the grant's tier and
the tenant's plan: the copy keeps the template's design and files, and its
organiser can edit it. The tenant's other events are untouched. Without it,
the grant's tier decides, as before. **apply-design** is for a grant
delivered without its design: it switches the flag on (future copies,
sign-ups included), gives every delivered copy `grantedInvitationDesigns`,
and copies the template's current design, with new files, onto each copy
that has **never had a design row** (archived or not: an organiser's own,
or one they reset, is never touched), under the event's write lock (checked
again there); archived and cancelled copies are skipped. Running it again
changes nothing more. `dryRun: true` writes nothing and gives the counts.
Audit-logged: `EVENT_GRANT_DESIGN_APPLIED` (platform-wide, with the counts)
and `EVENT_GRANT_DESIGN_ADDED` per copy, against its tenant. A granted event shows `eventGrantId`,
`grantedTier` and `grantedCustomTierId` on the event's own responses.

**The event's resolved plan.** `GET /api/events/:id` carries `plan`: what
applies to that event once the custom tier, Event Pass and grant rules have
run (`resolveEventPlan`, the resolution every event-scoped check enforces;
`subscription-tier-config/event-plan-view.util.ts`), so the frontend never
works out what a granted event includes:

```
plan: {
  name,               // the plan the settings come from, display only: the tenant's
                      // plan, or a standard tier's Event Pass tier ('ELEVATE')
  tenantTier,         // the tenant's standard tier; null on a custom tier
  customTier: { id, name, description, endsAt } | null,   // the tenant's, while current
  grantedTier: 'FREE'|'CELEBRATE'|'ELEVATE' | null,
  grantedCustomTier: { id, name } | null,
  passTier, passActive,
  smsFrom?: 'MONTHLY_ALLOWANCE' | 'EVENT_PASS_BUNDLE',     // while sms is on
  settings,           // /me's planSettings for this event, without maxEvents
}
```

`settings` is `planSettingsFromValues`'s shape (a switched-off feature's
settings left out) with two numbers set to what is enforced:
`maxGuestsPerEvent` is the event's guest limit (= `guestLimit.limit`: a
pass's own guest number stands beside the plan's), and `maxSmsPerMonth` is
left out while a pass is active (its SMS come from the event's bundle).
`maxEvents` is the tenant's, on `/me` only.

### Payments

Paystack, for subscriptions, Event Passes, SMS bundles and (later)
tickets. Release 1 (2026-11, `feature/payments-release-1`) made
subscriptions, passes and bundles ready for live money; tickets keep their
own rules until their release (see "Known gaps"). The audit it closes is
`documentation-generator/docs/paystack-production-readiness.md`.

**Nothing is granted on a redirect.** A purchase is confirmed only by a
signed webhook or by asking Paystack directly (verify), never by the
browser coming back. Every confirmation goes through one function per
product, inside one transaction, whichever source arrives first; the row is
locked, so two sources confirm it once.

**Every confirmation checks the money.** Paystack's `amount` and
`currency` must equal what the purchase asked for (`checkAmount`,
`shared/payments/paystack-payload.util.ts`); a missing amount fails. A
mismatch grants nothing: the purchase goes `UNDER_REVIEW` (passes, bundles),
a `PAYMENT_AMOUNT_MISMATCH` ledger row and a `PaymentMismatch` row are
written, and the super admin is alerted. A subscription's first charge is
checked against the pending plan's price, a renewal against the plan it
names (else the tenant's current or pending plan), `subscription.create`
against our price for its plan. The ledger's success row carries Paystack's
transaction id (`paystackTransactionId`) and `occurredAt` from `paid_at`.

**Statuses.** `PaymentAttemptStatus` (passes, bundles): `PENDING`, `PAID`,
`FAILED`, `REFUNDED` (a processed refund), `REVERSED` (a lost chargeback),
`UNDER_REVIEW` (wrong amount, or paid twice: see "A double payment").
`PENDING` or `FAILED` may become `PAID` (a
success after a failed attempt on the same checkout, or after the stale
sweep); nothing leaves `REFUNDED`, `REVERSED` or `UNDER_REVIEW` on its own,
and a charge.failed never touches a `PAID` row.

**One pending checkout at a time** (`shared/payments/pending-checkout.util.ts`).
Buying the same thing again within 30 minutes (same pass tier, same SMS
count, same plan) hands back the same checkout link (`reused: true`);
something different is 409 `PAYMENT_ALREADY_PENDING`, whose body carries
the pending purchase as `details.pending` (`alreadyPendingError`,
`shared/payments/payment-errors.util.ts`): `product` (`EVENT_PASS`,
`SMS_BUNDLE`, `SUBSCRIPTION`), `purchaseId` (null for a subscription),
`passTier`, `smsCount`, `plan` (`{ tier, period }`), `isPlanChange`,
`amountCents`, `startedAt`, `canStartAnotherAt` (`startedAt` + 30 minutes)
and `authorizationUrl` (null while still being set up, and for a plan
change, which is charged to the saved card). `HttpError` takes an optional
`details` object for this; the error handler sends it as the body's
`details`, never a provider's text. A second request while
the first is still being set up is 409 `PAYMENT_IN_PROGRESS`, for a minute at
most (EG-80): after that, one still without its link is a start that died, and
the purchase starts afresh (never a plan change, which may have charged the
card). Per event (a
pass, a bundle) the check and the insert run under one advisory lock;
a subscribe attempt is claimed with one conditional update
(`claimPendingAttempt`). **An Event Pass only rises**: a cheaper purchase
paid after a dearer one is recorded as paid, keeps the event on the dearer
pass (`tierKept`), and alerts (the tenant paid for nothing).

**Subscription webhooks act only on the tenant's current subscription.**
`subscription.disable`, `subscription.not_renew` and the invoice events are
matched by `subscription_code` against `Tenant.paystackSubscriptionCode`;
any other (the old subscription after an upgrade or a resubscribe, arriving
late) is recorded as `WEBHOOK_EVENT_IGNORED` and changes nothing.
`subscription.create` still finds its tenant by billing email; for a tenant
that already holds a different live subscription it didn't ask to replace
(no pending attempt for that plan), it is a duplicate:
`SUBSCRIPTION_DUPLICATE_DETECTED`, the extra subscription disabled at
Paystack after commit, an alert (its first charge needs a refund). A plan
change records the plan it expects first (a pending attempt with an `upg_`
marker), so its own `subscription.create` is recognised.

**Renewals and grace.** A renewal failure (`invoice.payment_failed`, or
`invoice.update` with status `failed`, or `charge.failed` for a known
customer) starts the 5-day grace once; `invoice.update` paid, or the
renewal's `charge.success`, clears it and moves the period end.
**The hard stop** (`resolveEffectiveTier`): a paid period that ended more
than 5 days ago with no renewal recorded is Free, whatever we did or didn't
hear, unless the tenant is waiting for the sync (`subscriptionNeedsSync`, set
only after a successful charge).

**Uncertain outcomes are never failures.** A Paystack write with no clear
answer (timeout, network, 5xx: `isUncertainPaystackFailure`) may have
happened. A checkout that fails to start is still marked failed (without
its link nobody can pay it, and a later success is still granted). A plan
change whose new subscription got no clear answer is
`SUBSCRIPTION_CHARGE_UNCERTAIN`, the answer is `{ outcome:
'pending_confirmation' }`, and the sync adopts the subscription if Paystack
made it.

**Refunds, reversals and chargebacks** (`payment-adjustment` module). The
super admin refunds from Paystack's dashboard; the app reacts to
`refund.processed` (takes back), `refund.pending`/`refund.processing`
(`REFUND_PENDING`, noted), `refund.failed` (`REFUND_FAILED`, alerted),
`charge.dispute.create` (`DISPUTE_OPENED`, alerted, access stays),
`charge.dispute.remind` (`DISPUTE_REMINDER`) and `charge.dispute.resolve`
(lost: taken back like a refund, status `REVERSED`, `DISPUTE_LOST`; won:
`DISPUTE_WON`, nothing changes; an outcome we don't know: nothing changes,
alerted). Each is matched to the original payment by our reference or
Paystack's transaction id. Taking back, per product:
- **Subscription** (the tenant's latest subscription charge only): Free at
  once, every event and guest kept, the Paystack subscription disabled after
  commit (or by the sync, if that fails). A refund of an older charge is
  recorded and alerted.
- **Event Pass**: the purchase `REFUNDED`; the pass recomputed from what is
  still `PAID`: no paid fresh purchase left, the `EventPass` row is removed
  and the event falls back to its tenant's plan; otherwise the highest paid
  tier.
- **SMS bundle**: `REFUNDED`, so its credits stop counting: what was left of
  them is gone, what was sent stays sent.
- **Ticket order** (ticket sales Round B): every valid ticket voided (QR
  stops, place freed), the order REFUNDED (REVERSED for a lost chargeback),
  the organisation's admins told. A chargeback opened puts it UNDER_REVIEW
  with the tickets still valid; won, back to PAID. See "Ticket sales".
- **Ticket on the retired invitation path**: recorded only, alerted.
- **A partial refund** (less than was paid): recorded and alerted, nothing
  taken back.

[Paystack's own pages refused automated reads; the event names are
confirmed by several sources, the payload fields are read defensively
(`originalPaymentOf`: `transaction_reference`, `transaction.reference`,
`transaction.id`, a bare `transaction`; a dispute's `resolution`:
`merchant-accepted` lost, `declined` won). **Check the real payloads in
test mode on dev before going live**: refund a test-mode payment from
Paystack's dashboard (Transactions → the payment → Refund) and read the
`refund.*` rows' `payload` in the ledger; for disputes, if test mode can't
raise one, check the first live one by hand.]

**The webhook** (`payment-webhook` module). The dedupe key is
`${event}:${data.id ?? data.reference ?? 'none'}:${sha256(raw body)}`: a
retry is a duplicate, two different deliveries about one object (or with no
id at all) never collide, and every handler is idempotent anyway. Handlers
get a context (`WebhookContext`) whose `after` queues work for after commit
(a Paystack call, an alert email); that work never fails the webhook. A
database failure is a 500 with the delivery not marked seen, so Paystack's
retry is processed. Anything nothing claims is `WEBHOOK_EVENT_UNHANDLED`
and alerted; `invoice.create` and `subscription.expiring_cards` are
recorded quietly (`WEBHOOK_EVENT_IGNORED`).

**The Paystack client** (`shared/payments/paystack.client.ts`): every call
times out after `PAYSTACK_TIMEOUT_MS` (20 s); a read (GET) is retried twice
on a timeout, network error, 429 or 5xx (`PAYSTACK_RETRY_DELAY_MS`, 500 ms
then three times that; a 429's Retry-After up to 5 s); a write is never
retried. Failures carry a `kind`: `rejected`, `rate_limited`, `server`,
`timeout`, `network`. **Users never see Paystack's text**
(`toPaymentHttpError`): 503 `PAYMENT_PROVIDER_UNAVAILABLE` (try again
shortly), 422 `PAYMENT_REJECTED`, or a 500 when Paystack was never reached
(our configuration). The raw text stays in the log and the ledger payload.
Ticketing's guest wording doesn't use this yet. **Every payments message a
customer can see is in their words**: "you", "your organisation", "a plan",
never "tenant", an endpoint or route name, or a tier's code (`STANDARD`: its
label, "Standard"). Every tier refusal passes through `tierRefusalMessage`,
which puts any tier or pass code in its message into its display name
(`planDisplayName`: "The Free plan … Upgrade to Celebrate or Elevate",
"This event's Small pass"); a custom tier's name is its own.
`ResolvedPlan.name` itself stays the code for a standard tier (code compares
it). A refused subscribe: "You're already subscribed. Choose a plan below to
switch to it."; a missing organisation and an account with
none share `ORGANISATION_NOT_FOUND_MESSAGE` and `NO_ORGANISATION_MESSAGE`
(`payment-errors.util.ts`). The super admin's own payments routes keep
their terms.

**Keys.** `assertPaystackKeyMode` (server.ts, at startup):
`STORAGE_ENV=prod` needs `sk_live_`/`pk_live_`; dev and staging need
`sk_test_`/`pk_test_`. A wrong key stops the deploy.

**The sync and the sweep** (`payment-maintenance.service.ts`, started by
server.ts, hourly, first run 5 minutes after start). Hourly: pending
purchases and subscribe attempts older than a day are checked with Paystack
(paid: confirmed through the webhook's own path; failed, abandoned or
unknown: `FAILED` / cleared; no answer: next hour), and every flagged tenant
is synced (`subscription-sync.service.ts`: adopts a subscription we never
heard of if it is the plan asked for, disables a refunded one still live,
"active" sets the period end and clears grace, "attention" starts grace,
"non-renewing"/"cancelled"/"completed" ends it at the period end; each
correction is a `SUBSCRIPTION_SYNC_CORRECTED` row with before and after).
The first run of each UTC day also reconciles the day before and syncs
every tenant with a subscription. Tests call `runHourly`, `runDaily`,
`sweepStalePending({ tenantIds })`, `syncMany({ tenantIds })` and
`reconcileDay(date, { tenantIds })` scoped to their own tenants.

**Reconciliation** (`payment-reconciliation.service.ts`), one run per UTC
day, claimed once across instances (`PaymentReconciliationRun.runDate` is
unique): every successful Paystack transaction must have a ledger success
for the same amount and currency (`PAYSTACK_ONLY`, `AMOUNT_DIFFERS`,
`CURRENCY_DIFFERS`); every ledger success of the day must verify as a
success at Paystack (`LEDGER_ONLY`); every processed refund must have a
`REFUND_ISSUED` (`REFUND_NOT_RECORDED`). Settlements are counted and
totalled in the run's summary (no fees in the ledger to match them
against). Mismatches are `PaymentMismatch` rows and one alert per run.
Nothing is corrected automatically. The run's `summary` (`GET
/api/admin/payments/reconciliation-runs`) also carries
`ticketFeeDifferenceTotalCents` and `ticketFeeDifferenceCount` (the day's
ticket fee differences, actual less calculated, as each
`TICKET_PAYMENT_SUCCEEDED` recorded them: see "Ticket sales") and
`cardVerificationChargeCount` / `cardVerificationRefundCount` (card-update
verification charges and refunds seen, never `PAYSTACK_ONLY` or
`REFUND_NOT_RECORDED`: below).

**The card on the subscription** (fix/payments-go-live). "Update card"
(`GET /api/subscriptions/update-card-link`) is Paystack's own manage page for
the current subscription (`/subscription/:code/manage/link`); the card is
captured and swapped there, and Paystack sends **no subscription webhook**
for it. The stored card (`paystackAuthorizationCode`, and what `card` on `GET
/api/subscriptions` shows: brand, last 4, expiry; `updateCardFromPaystack`)
is read back from the subscription (`getSubscription`'s authorisation):
after commit when the card-update verification charge or its refund arrives,
on `POST /api/subscriptions/verify` (the frontend calls it when the
organiser comes back from the update page; best effort, never failing
verify), in the sync (daily for every tenant with a subscription;
`CARD_UPDATED` in the `SUBSCRIPTION_SYNC_CORRECTED` row, whose before/after
show the card's last 4 and expiry, never the authorisation code), and on a
plan change (below). Before, only `subscription.create` wrote them, so a
replaced card never showed.

**A charge to the saved card uses the card Paystack holds now, never the
stored code.** The only such charge is a plan change's upgrade (`changeTier`
→ `createSubscription`); passes, SMS bundles, first subscribes and ticket
orders each open a new checkout and never read the stored code, and a
downgrade only disables. Before anything is claimed, disabled or recorded,
`currentChargeableAuthorization` reads the subscription from Paystack (a
GET: the client's timeout and two retries) and charges its authorisation
only if Paystack marks it `reusable: true`. Unreachable or unclear (after the
retries): **503 `PAYMENT_CARD_NOT_CONFIRMED`**; Paystack refusing the read,
or no reusable authorisation: **422 `PAYMENT_CARD_NOT_CONFIRMED`**; both
"We couldn't confirm your card just now. Nothing was charged. Please try
again in a few minutes." (`CARD_NOT_CONFIRMED_MESSAGE`,
`payment-errors.util.ts`). Nothing is charged, the old subscription stays
live, no pending attempt and no ledger row. The card read is stored on the
way. With no card update, a plan change charges the same card as before.

**A card's brand** is shown and stored trimmed, each word capitalised
(`displayCardBrand`, `shared/payments/card-brand.util.ts`): Paystack's
`card_type` arrives as `"visa "`; `card.brand` reads `"Visa"`. Every write
normalises it, and `GET /api/subscriptions` normalises on read too, so rows
stored before the fix read correctly with no data migration; the sync
compares brands as displayed, so it doesn't rewrite a row for that alone.

**The card-update verification charge** (`shared/payments/card-verification.util.ts`).
Paystack charges the new card R1 and refunds it at once. Neither is ours:
not a purchase, renewal, subscription refund, duplicate or ticket order. On
dev (22 Nov 2026) only the refund webhooks came (`refund.pending`, then
`refund.processed`); the charge never came as a `charge.success`. Fields,
read from dev's stored payloads and Paystack's test-mode records (the docs
name none): the charge is `amount` 100, `currency` ZAR, `channel` card,
`metadata.transaction_type` `update_card`, the code in
`metadata.custom_fields[subscription_code]`, `plan {}`, Paystack's `T…`
reference; the refund is 100 ZAR, `customer {}`, `transaction_reference` the
charge's, `merchant_note` (and `customer_note`) "Refund for update card charge
[Subscription: SUB_…]". **Recognised strictly**: the charge on all of the
amount, currency, channel, marker and a subscription code, only after no
ticket order, pass or bundle claims its reference and when it isn't one of
our subscribe checkouts; the refund on the amount, currency and the note
(both notes agreeing), only when `findOriginal` matches **no** payment of
ours (a refund of our own payment is that payment's, whatever its note). In
both cases the named subscription must be a tenant's current one; otherwise
handled as before (unhandled, alerted). Recorded as `WEBHOOK_EVENT_IGNORED`
(`payload.reason` `CARD_VERIFICATION`, `step` `CHARGE`|`REFUND`, once per
event and Paystack id), not in billing history or `latestPayment`, no
alert; the card refreshed after commit. A genuine subscription refund still
ends access at once. `scripts/sql/card-update-events-check.sql` (read-only)
lists a tenant's 22 Nov rows and their payload fields.

**Alerts** (`payment-alert` module) go by email to the admin addresses
(`ADMIN_EMAIL`, with `ADMIN_CC_EMAILS` in CC; see "Admin email addresses"
under Project rules; before Ticket 14, Round 7b `PAYMENTS_ALERT_EMAIL`, now
only a fallback), after commit, never failing what they
describe: chargebacks (opened, lost, won, unknown), wrong amounts,
unhandled webhooks, reconciliation mismatches, a duplicate subscription, a
refund that failed, matched nothing, was partial or needs a decision, a paid
pass that changed nothing, a cancelled subscription still active at
Paystack. Ids, references and amounts only, never contact details.

**Super admin routes**, `SUPER_ADMIN` only (everyone else the global 404),
read-only, no flag: `GET /api/admin/payments/ledger?tenantId=&eventId=&type=A,B&reference=&from=&to=&cursor=&limit=`,
`GET /api/admin/payments/mismatches?status=open|resolved|all&cursor=&limit=`,
`GET /api/admin/payments/reconciliation-runs?limit=`. Pages are
`{ items, nextCursor }`, newest first, `limit` 1–200 (default 50).

**Verify routes are rate limited** (`paymentVerifyLimiter`, 30 per user per
5 minutes, 429 `PAYMENT_VERIFY_RATE_LIMITED`): the two pass/bundle
reconciles and `POST /api/subscriptions/verify`, the billing callback's
fallback (applies what Paystack confirms, answers with the status).
**A pass or bundle reconcile records what Paystack says**: `success` goes
through the confirmation; `failed` or `abandoned` through the same handler
as the webhook's `charge.failed` (a `PENDING` purchase becomes `FAILED`,
with a `*_PURCHASE_FAILED` row, once; a later success on the same checkout
is still granted, FAILED → PAID); anything else (`ongoing`, `pending`,
`processing`, `queued`: an EFT clearing) leaves it `PENDING`. Paystack
calls an initialised checkout nobody has paid `abandoned`, so the callback
page should reconcile only after the payer has come back from Paystack.
**`POST /api/subscriptions/verify` does the same for a subscribe
checkout**: `failed`, `abandoned` or `reversed` (or a reference Paystack
doesn't know) ends the pending attempt (cleared, no row of its own:
`latestPayment` then reads `FAILED`); anything else leaves it pending.

**A cancelled checkout** (`shared/payments/checkout-cancel.util.ts`). Every
subscription, Event Pass and SMS bundle checkout is started with Paystack's
cancel action, `metadata.cancel_action`: the URL Paystack sends the payer to
when they press Cancel on its page. It is the product's own callback page
(`/billing/callback`, `/billing/event-pass/callback`,
`/billing/event-pass/sms-bundle/callback`) with `cancelled=true` and our
`reference` (the parameter Paystack adds on a normal return), so the page
knows the payer is back and that they cancelled. The redirect ends nothing
by itself: the page calls verify (a subscription) or the reconcile (a pass,
a bundle), which asks Paystack and ends a cancelled or declined attempt, so
the next click starts a new checkout at once (or, within the 30 minutes, the
same plan still reuses a pending one). A checkout ended this way and paid
after all (another tab) is still recorded: the charge handler finds the
tenant by the checkout's own `SUBSCRIPTION_CHARGE_INITIATED` row when no
attempt is pending and the customer code isn't known yet (it used to be
`WEBHOOK_EVENT_UNHANDLED`), and its `subscription.create` activates it.

**A subscription's state** (`subscription/subscription-state.util.ts`).
**On Free with no live subscription, nothing describes one.** A tenant
whose effective tier is Free, with no subscription Paystack may still
charge, has every leftover field cleared (`settleOnFree`): tier `FREE`,
no period, no period end, not cancelling, no pending downgrade, no grace,
no subscription code or token; the customer code, saved card and any
pending checkout stay. Each settle is one `SUBSCRIPTION_SYNC_CORRECTED`
row (`changes: ['SETTLED_ON_FREE']`, `SETTLED_ON_SPARK` in rows from
before Ticket 14 Round 2; `reason`, `before`; not in billing
history). It happens when a cancelled plan's period is over (the hourly
run, `subscriptionService.settleEnded`: nothing else says so), on a
`subscription.disable` for the current subscription once its period has
passed (`SUBSCRIPTION_DISABLED`), in the sync (`SYNC`), and when a custom
tier is taken off (`CUSTOM_TIER_REMOVED`). A refund or lost chargeback
already clears the markers at once (`endSubscriptionNow`) and the code once
Paystack has disabled it. **Left alone**: a live subscription (a code, not
cancelled, a paid tier) past its grace or hard stop (Paystack may still
renew it; the sync decides), a cancelled plan still inside its period, and
a refund waiting to be disabled at Paystack (Free, a code, not
cancelling). The migration `20261121100000_settle_ended_subscriptions`
repaired the rows already in that state with the same rule (its one-off
read-only check, `scripts/sql/subscription-state-check.sql`, is retired
since Ticket 14 Round 2: its 'SPARK' meant the free plan; don't run it).

**The status never says a plan "ends" without a paid tier and a date.** On
`GET /api/subscriptions` (and verify): `period` and `currentPeriodEnd` are
null on Free; `cancelAtPeriodEnd` is true only on a paid tier whose
`currentPeriodEnd` is still ahead; `pendingTierAfterPeriodEnd` only then;
`inGrace`/`graceDeadline` only on a paid tier. `storedTier` is still the raw
column.

**Whether the tenant can subscribe** is stated, never inferred:
`canSubscribe` and `cannotSubscribeReason` (`subscribeAvailability`), the
same rule subscribe enforces. Not now: `SUBSCRIPTION_ACTIVE` (a code, not
cancelled, a paid tier: change plan with change-tier, fix a card with the
update-card link; subscribe is 409 `SUBSCRIPTION_NOT_AVAILABLE`, `details:
{ reason }`), `CHECKOUT_PENDING` (a checkout started within 30 minutes:
`pendingChange.authorizationUrl` continues it, and subscribe to the same
plan hands it back), `PLAN_CHANGE_PENDING` (a plan change being confirmed).
A tenant on Free with only ended or cancelled subscriptions can always
subscribe; so can one whose cancelled plan is still in its period (it
replaces it), and one on a custom tier (a trial converting: the paid
plan's `subscription.create` takes it off the custom tier). The frontend
offers plans exactly when `canSubscribe`.

```
GET /api/subscriptions → { customTier, tier, storedTier, period, currentPeriodEnd,
  cancelAtPeriodEnd, pendingTierAfterPeriodEnd, inGrace, graceDeadline,
  canSubscribe: boolean,
  cannotSubscribeReason: 'SUBSCRIPTION_ACTIVE'|'CHECKOUT_PENDING'|'PLAN_CHANGE_PENDING' | null,
  pendingChange: { tier, period, startedAt, isPlanChange, authorizationUrl } | null,
  latestPayment, card }
```

**The latest subscription payment** (`latestPayment` on `GET
/api/subscriptions` and `POST /api/subscriptions/verify`,
`subscription/latest-subscription-payment.util.ts`): `{ status,
amountCents, currency, occurredAt, takenBackAt }` or null, read from the
ledger (a subscription has no purchase row), newest recorded attempt
first. `PENDING` (started, or a plan change not yet confirmed), `PAID`,
`FAILED` (refused, a renewal failure, or left unpaid and cleared),
`REFUNDED` (refunded in full), `REVERSED` (a chargeback lost),
`UNDER_REVIEW` (the wrong amount). A partial refund leaves it `PAID`. The
billing callback says what happened from this, not from the tier. **A
charge nothing claimed** (`WEBHOOK_EVENT_UNHANDLED` `charge.success`, from
before the charge handler's fallback above) counts, as `PAID`, when it is
certainly the tenant's: its reference is one of the tenant's own subscribe
checkouts, or it names the tenant's customer code and is a plan charge; and
only when newer than the latest recorded row (`pickLatestSubscriptionPaymentRow`;
the ledger is never changed). One tied to a tenant by email alone is not
certain and is left to the reconciliation. A payment Paystack holds that
never reached this environment at all (no webhook, no ledger row) can't
appear: the daily reconciliation lists it as `PAYSTACK_ONLY` only for the
day it reconciles.

**Billing history** (`GET /api/billing-history`) rows are `{ id, kind,
product, description, outcome, amountCents, currency, occurredAt, event }`,
newest first (`occurredAt`, then when recorded). The frontend branches on
`kind` (`CHARGE`, `REFUND`, `REVERSAL`, `PLAN_CHANGE`, `CANCELLATION`,
`OTHER`), `product` (`SUBSCRIPTION`, `EVENT_PASS`, `SMS_BUNDLE`, or null)
and `outcome` (`SUCCESS`, `FAILED`, `INFO`, `UNDER_REVIEW`), never on
`description`, which is for people ("Refund: Event Pass", "Payment
reversed: Subscription", "Paid twice: Event Pass (to be refunded)").
`event` is `{ id, name }` for a pass or bundle row, null for the
subscription. It lists the subscription's charges, changes and
cancellation; every Event Pass and SMS bundle payment, paid or failed; and
the refunds, lost chargebacks, double payments and wrong amounts of
anything the tenant paid for (`UNDER_REVIEW` for the last two).

**A double payment grants nothing extra.** When a confirmation (webhook,
reconcile or the sweep) finds the tenant already paid for the same thing,
the later payment is recorded, not granted: a `PAYMENT_DUPLICATE` ledger
row (its payload names the payment it duplicates), a `DUPLICATE_PAYMENT`
`PaymentMismatch` row, and one alert ("Duplicate payment: … was paid for
twice") asking the super admin to refund it (`recordDuplicatePayment`,
`payment-reconciliation/payment-mismatch.util.ts`). The same thing is:
- **Event Pass**: another `PAID` purchase of the same tier for the same
  event while its pass is active (the purchase goes `UNDER_REVIEW`; a pass
  bought again after the last one expired is a new purchase);
- **SMS bundle**: only when the purchase being confirmed was already
  `FAILED` (abandoned) and a newer bundle of the same size for the same
  event, started after it, is already `PAID` (the purchase goes
  `UNDER_REVIEW`, no credits). A deliberate second purchase of the same
  size is always granted, whenever it happens, and so is an older checkout
  still `PENDING` (an EFT clearing) paid after a newer one;
- **Subscription**: a charge for one of our own subscribe checkouts that
  is no longer pending, paid after a newer subscription payment was
  recorded, while the tenant is on a paid plan (an abandoned checkout paid
  late). Grace and the period end are left alone; `latestPayment` is
  `UNDER_REVIEW`. A checkout whose `subscription.create` came before its
  charge has no payment after it, so it is not one.

The typical cause is a checkout the reconcile marked `FAILED` (abandoned),
another started and paid, then the first paid after all. Each is recorded
and alerted once (the `UNDER_REVIEW` status, or `existsFor` for a
subscription, makes a redelivery a no-op). Refunding it takes nothing back
(`NOTHING_WAS_GRANTED`; a subscription's duplicate and wrong-amount
payments are matched by their own ledger rows), and `latestPayment` then
reads `REFUNDED`. Reconciliation still lists such a payment as
`PAYSTACK_ONLY` (no success row) until it is refunded.

**The event's purchases** (`GET /api/events/:eventId/pass/purchases`, any
`EVENT_ADMIN`+ of the tenant): `{ passPurchases, smsBundlePurchases }`,
every status, newest first, whether or not a pass is active (a refunded or
reversed pass's purchases included: they stay when its `EventPass` row is
removed) and whatever the `sms` flag says.

**Plans.** Free (`FREE`, the default, no charge) and three paid plans:
Spark (`SPARK`), Celebrate and Elevate (`PAID_TIERS`). The Paystack plans
are named `e-velope <Plan> (Monthly)` and `e-velope <Plan> (Annual)`, one
pair per paid plan that has a price (`prisma/create-subscription-plans.ts`,
run once per Paystack mode; an unpriced plan is skipped). Celebrate and
Elevate are always sold. Spark is sold only while it has a price above 0
in `SUBSCRIPTION_PRICES_CENTS` and its `PAYSTACK_PLAN_SPARK_MONTHLY` /
`_ANNUAL` is set (`isPlanOffered`); until then it isn't offered (no
error). Its settings row started as a copy of Free's. Prices (Ticket 14
Round 2b): Spark R199 / R1,990, Celebrate R499 / R4,990, Elevate R999 /
R9,990 a month / a year. A Paystack plan's amount is fixed: a price
change is new plans (the script creates any plan missing or at another
amount, reuses an exact match, changes nothing at Paystack) and new
codes; a subscriber on an old code keeps being billed by it, and the
backend knows only the codes in the env vars. **`GET /api/config/plans`**
(public, no sign-in, `Cache-Control: public, max-age=300`) gives every
standard plan (FREE, SPARK, CELEBRATE, ELEVATE) with `pricesCents` and
`offered` per period, from `SUBSCRIPTION_PRICES_CENTS` and `isPlanOffered`
(Free's `offered` is always false: it is never bought); no tenant data.
It is the frontend's source for prices. Ticket commission is `PLATFORM_COMMISSION_PERCENT` (2).
Elevate's seeded SMS limit is 1,000 a month (production's row is set on
the super admin's tier screen; the seed never overwrites). The live cutover's
SQL (a read-only check, then a reset a person runs) is in `scripts/sql/`;
it uses `'FREE'` and needs the Ticket 14 Round 2 migrations.

### Ticket sales

Round A (2026-11, `feature/ticket-sales-a`): the payout account, ticket
types, the paid switch, the fee calculator and the public price display.
Round B (`feature/ticket-sales-b`): checkout, confirmation, issued tickets
(a `TICKET` check-in pass kind), scanning, cancelling, refund and chargeback
webhooks and reconciliation; the invitation purchase path retired.
Everything here is behind `ticketing`.

**Only public events sell tickets.** On a paid public event, buying a
ticket replaces free registration. Private invited events stay free. The
older invitation purchase path is retired (Round B, below);
`scripts/sql/paid-private-events-check.sql` lists paid private events
(read-only).

**The payout account** (one per organisation, `src/modules/payment-account/`,
Tenant Admins only, always their own organisation from the session; an
Event Admin is 403, a super admin, who has none, 400). The Paystack
subaccount the organisation's ticket sales are split into.

```
GET  /api/payments/subaccount/banks  → [{ name, code }]   Paystack's South African banks, cached a day
GET  /api/payments/subaccount        → SubaccountStatusDto
POST /api/payments/subaccount        { settlementBank, accountNumber, accountHolderName, businessName? }
     → 201 (202 while Paystack's answer is unclear) SubaccountStatusDto & { submitted }   the first setup
PUT  /api/payments/subaccount        (the same body) → 200 (202 unclear) … & { submitted }   a change
POST /api/payments/subaccount/change/cancel            → SubaccountStatusDto   (a Tenant Admin, in the app)
POST /api/payments/subaccount/change/cancel-by-link    { token } → { cancelled: true, bankName, accountNumberLast4 }
     no sign-in; 20 failed / 15 minutes per IP (payoutCancelLinkLimiter)
SubaccountStatusDto = { state: 'NONE'|'SETUP_PENDING'|'ACTIVE'|'CHANGE_PENDING',
  status: 'NOT_STARTED'|'PENDING'|'ACTIVE'|'FAILED', readyToSell, subaccountCode, businessName,
  bankName, accountNumberLast4, accountHolderName, activeSince, failureReason,
  pendingChange: { id, kind: 'SETUP'|'CHANGE', status: 'CREATING'|'PENDING', bankName,
    accountNumberLast4, accountHolderName, requestedAt, effectiveAt, creationConfirmed } | null }
submitted = { changeId, kind, bankName, accountNumberLast4, accountHolderName, effectiveAt, creationConfirmed }
```

- **The current account is the tenant's `paystackSubaccount*` columns**;
  sales are always paid there. Setting up or changing it is a
  `PayoutAccountChange`, and every change creates a NEW subaccount at
  Paystack: the one in use is never edited, and a failed change never marks
  it `FAILED` (until 2026-11 an edit went to the live subaccount and a
  refusal stopped every sale).
- **The first setup takes effect at once** (no sales yet), emailed and
  audited. **A change takes effect 24 hours later** (`PAYOUT_CHANGE_DELAY_MS`,
  `effectiveAt`): emailed at once to the organisation's Tenant Admins, with a
  cancel link, and to the admin addresses (`ADMIN_EMAIL`, `ADMIN_CC_EMAILS`
  in CC; without it). The link carries a single-use token (64 hex, stored as its SHA-256)
  in its **fragment** (`/payout-account/cancel-change#token=…`), never a path
  or query string, so it reaches no server log; the page posts it in the
  body. It works once and expires at `effectiveAt`: used, 410
  `PAYOUT_CANCEL_LINK_USED`; expired, 410 `PAYOUT_CANCEL_LINK_EXPIRED`;
  unknown, 404 `PAYOUT_CANCEL_LINK_INVALID`; already cancelled in the app or
  applied, 409 `PAYOUT_CHANGE_NOT_PENDING`. One open change at a time (409
  `PAYOUT_CHANGE_PENDING`, a partial unique index); cancel it to make
  another.
- **The worker** (`payment-account.worker.ts`, every 5 minutes, started by
  `server.ts`; tests call `payoutAccountWorker.runOnce({ now, tenantIds })`)
  switches a change at `effectiveAt` only once Paystack confirms the new
  subaccount is active (a GET, retried): Paystack unreachable, or the
  subaccount not active, leaves the current account in use and tries again
  next run. The switch is claimed by the change's own `PENDING → APPLIED`
  write. Emailed again. Nothing runs while `ticketing` is off.
- **Unused subaccounts are deactivated at Paystack** (`PUT /subaccount/:code`,
  `active: false`, best effort): a cancelled or failed change's own
  subaccount, at once; the subaccount a change replaced, only after the
  switch has committed (`replacedSubaccountCode`). A failure is retried by
  the worker (5 minutes, doubling, at most 6 hours apart; never given up;
  deactivating twice is harmless, so an unclear answer is just tried again).
  The organisation's live subaccount is read fresh before every call and is
  never deactivated. Each one is audited (`PAYOUT_ACCOUNT_SUBACCOUNT_DEACTIVATED`,
  `details.reason`: `CANCELLED`, `FAILED` or `REPLACED`). A change
  cancelled while its creation was still unclear may leave a subaccount
  nobody found: it isn't deactivated.
- **Creation is safe to retry.** Paystack takes no idempotency key on `POST
  /subaccount`, so each change has a `creationKey`, written into the
  subaccount's description (`e-velope payout <key>`). After an unclear answer
  (`isUncertainPaystackFailure`) every later attempt first lists the
  subaccounts and adopts the one with that key; only if there is none does
  it create one. Two attempts in the request; then the change waits
  `CREATING` (`creationConfirmed: false`, 202), the worker keeps looking for
  an hour (`PAYOUT_CONFIRMATION_WINDOW_MS`; it can't create one itself, never
  having the account number), and after that the change is `FAILED` and the
  admins are emailed to enter the details again. Re-sending the details
  while it waits reuses the same change and key.
- **Refusals in our words**: Paystack refusing the details is 422
  `PAYOUT_ACCOUNT_REJECTED` ("These bank details weren't accepted…"), never
  Paystack's text; Paystack unavailable (a 429, nothing created) is 503
  `PAYMENT_PROVIDER_UNAVAILABLE`. The form's own: `PAYOUT_BANK_REQUIRED`,
  `PAYOUT_BANK_UNKNOWN`, `PAYOUT_ACCOUNT_NUMBER_INVALID` (digits, 6 to 16;
  spaces and hyphens ignored), `PAYOUT_HOLDER_NAME_REQUIRED`,
  `PAYOUT_NAME_TOO_LONG` (100), all 422; `PAYOUT_ACCOUNT_EXISTS` (409, a
  second setup), `PAYOUT_ACCOUNT_NOT_SET_UP` (422, a change with none),
  `PAYOUT_NO_CHANGE_PENDING` (404, cancelling nothing).
- **The account number is never stored, logged or returned.** It goes to
  Paystack and is dropped: only the bank, its last 4 digits (a CHECK
  constraint on the change table), the holder's name, the subaccount code,
  the status and the dates are kept. Paystack failures are logged by kind
  and status only, never with Paystack's body (which can quote it); Sentry
  masks it by key (`account_number`, `accountNumber`) and in text
  (`sentry-scrub.ts`). The responses carry the bank, last 4 digits and
  holder's name so the page can show them back for the organiser to check:
  that is the confirmation step. **Paystack's South African account
  validation is not used** (`POST /bank/validate` needs the holder's ID or
  company registration number, which we don't collect; it costs R3 a call).
- **Audited** (`AdminAuditEntry`, against the tenant): `PAYOUT_ACCOUNT_SETUP_REQUESTED`,
  `PAYOUT_ACCOUNT_CHANGE_REQUESTED`, `PAYOUT_ACCOUNT_SUBACCOUNT_CREATED`,
  `PAYOUT_ACCOUNT_APPLIED`, `PAYOUT_ACCOUNT_CHANGE_CANCELLED` (`details.via`:
  `APP` or `EMAIL_LINK`), `PAYOUT_ACCOUNT_CHANGE_FAILED` (`details.reason`),
  `PAYOUT_ACCOUNT_SUBACCOUNT_DEACTIVATED` (`details.reason`, and
  `skipped: 'LIVE_ACCOUNT'` if it had become the live one again).
  The actor is the Tenant Admin, `system` for the worker's steps, or
  `email-link`. Details: the change's id, kind, bank, last 4 digits, holder,
  dates.

**Ticket types** (`/api/events/:eventId/tickets`, event admins of the event
through `eventService.getScoped`: tenant scoping and the assignment lock).
Every path that writes one goes through `resolveTicketType`
(`ticket/ticket-validation.util.ts`): the endpoints, the full update's rows
and the wizard's.

```
POST /api/events/:eventId/tickets      TicketTypeInput → 201 TicketTypeView
PUT  /api/events/:eventId/tickets/:id  TicketTypeInput (any of it) → TicketTypeView
GET  /api/events/:eventId/tickets     → { status, data: TicketTypeView[] (by sortOrder),
                                          capacityWarnings: TicketQuantityWarning[] }
GET  /api/events/:eventId/tickets/:id → TicketTypeView
DELETE /api/events/:eventId/tickets/:id → archived (409 TICKET_TYPE_HAS_SALES after a sale)
TicketTypeInput = { name, description?: string | null, priceCents, quantity,
  salesStart?: 'YYYY-MM-DDTHH:mm' | null, salesEnd?: (the same) | null,   South African time
  admittedDayIds?: string[] | null,
  maxPerOrder?: 1-20, sortOrder?, status?: 'ACTIVE'|'HIDDEN', currency?: 'ZAR' }
TicketTypeView = { id, eventId, name, description, priceCents, currency, quantity, soldCount,
  remaining, hasSales, salesStart, salesEnd (instants, ISO), salesStartLocal, salesEndLocal
  ('YYYY-MM-DDTHH:mm', South African time), admittedDayIds (null = every day), maxPerOrder,
  sortOrder, status, createdAt, updatedAt }
TicketQuantityWarning = { eventDayId, label, capacity, ticketQuantity, message }
```

- **Ticket types adding up to more than a day holds** (the list's
  `capacityWarnings`, beside `data` so `data` stays the list; days by
  date): a day with a capacity whose ACTIVE types admitting it (every day,
  or chosen ones) have quantities adding up to more than it: "Your ticket
  types for Saturday add up to 700, but the venue holds 500. Ticket sales
  stop at 500." Only a warning: saving a type is never refused for it, and
  sales stop at the day's capacity anyway (see "Venue"). Hidden and deleted
  types don't count, nor a legacy type with no quantity.

- **Money is whole cents.** `Ticket.priceCents` is the source of truth;
  **`Ticket.price` (the decimal) is deprecated**: still written in step
  (`priceCents / 100`) for what reads it (the invitation purchase path), and
  to be dropped in a later cleanup. Sending `price`, `totalQuantity` or
  `isAvailable` is 400 `TICKET_FIELD_RENAMED` naming the new field.
  `isAvailable` follows `status`.
- **The rules**, each 422 with its code: a name (`TICKET_NAME_REQUIRED`, at
  most 100); a price of at least R10 (`MIN_TICKET_PRICE_CENTS`; R0 and
  anything under, `TICKET_PRICE_TOO_LOW`: a free event takes free
  registration instead), at most R100,000 (`TICKET_PRICE_TOO_HIGH`), whole
  (`TICKET_PRICE_INVALID`); a quantity, required, 1 to 100,000
  (`TICKET_QUANTITY_REQUIRED`/`_INVALID`); sales starting before they end
  (`TICKET_SALES_WINDOW_INVALID`) and ending no later than the event's last
  day ends (`TICKET_SALES_END_AFTER_EVENT`), both in South African time (see
  below); every day (`admittedDayIds:
  null`, including days added later) or chosen days, at least one
  (`TICKET_ADMITTED_DAYS_REQUIRED`), the event's own live ones
  (`TICKET_ADMITTED_DAY_UNKNOWN`); `maxPerOrder` 1 to 20, default 10
  (`TICKET_MAX_PER_ORDER_INVALID`); `status` ACTIVE or HIDDEN.
- **Sales windows are South African time** (until events have a time zone).
  `salesStart`/`salesEnd` are sent as the organiser's wall clock,
  `YYYY-MM-DDTHH:mm` (seconds allowed), read as Africa/Johannesburg and
  stored as the instant, through the scheduled reminders' own helper
  (`reminder-schedule-time.util.ts`'s `parseSaLocal`); an offset or `Z` is
  422 `TICKET_SALES_DATE_INVALID`. Returned twice, like a reminder's
  `sendAt`/`sendAtLocal`: the instant, and `salesStartLocal`/`salesEndLocal`,
  exactly as entered. The event's last day (stored as a literal UTC clock,
  "Dates") is read as South African time too (`lastDayEndsAt`), for "sales
  can't end after the event" and for "sales ended" on the public page, so a
  window ending 23:59 on the last day is on sale at 23:58 and ended at 00:00,
  South African time, whatever the server's zone. (Before 2026-11 they were
  compared as UTC and opened and closed two hours late.)
- **A type saved before these rules keeps saving unchanged.** A type whose
  resolved values equal what is stored isn't checked; once anything changes,
  the whole resulting type meets every rule (an R0 type with no quantity
  must get a price and a quantity on its first edit).
- **After a sale** (`ticket/ticket-sales-count.util.ts`'s `ticketSalesCounts`:
  Round A reads the type's own `soldCount`/`heldCount`, which only the
  invitation purchase path moves; Round B fills it from its orders, no
  caller changes): a type can't be deleted, only hidden (409
  `TICKET_TYPE_HAS_SALES`, the full update too); its quantity can't go below
  what is sold (422 `TICKET_QUANTITY_BELOW_SOLD`); its days can't change (409
  `TICKET_ADMITTED_DAYS_LOCKED`); a price change applies to sales from then on.
- **Removing a day** (DELETE `.../days/:id`, or a day left out of the full
  update) is refused while a type with sales admits it (409
  `EVENT_DAY_HAS_TICKET_SALES`, naming the day and the type; a type admitting
  every day admits it too), and when it is the only day a type admits (409
  `EVENT_DAY_ONLY_TICKET_DAY`: change the type first; the full update judges
  that on the types as the same save leaves them)
  (`ticket/ticket-day-guard.util.ts`). Otherwise its chosen-day rows go with it.

**The paid switch** (`/api/events/:eventId/ticket-sales`, event admins of
the event, `src/modules/ticket-sales/`). **The only way an event becomes
paid** (`Event.ticketing` `PAID`).

```
GET /api/events/:eventId/ticket-sales → TicketSalesView
PUT /api/events/:eventId/ticket-sales { enabled?: boolean, paused?: boolean } → TicketSalesView
TicketSalesView = { enabled, paused, ticketsSold, canEnable, canDisable,
  requirements: { publicEvent, planAllowsTicketSales, payoutAccountActive,
                  activeTicketType, registrationApprovalOff, everyPriceCoversFees },
  planMessage: string | null, feePayer: 'GUESTS'|'ORGANISER' }
```

`planMessage` is the plan's refusal, word for word what a refused Start
answers (`paidTicketingRefusal`, display names: "The Free plan does not
support paid ticketing. …"), whenever `requirements.planAllowsTicketSales` is
false, so the organiser sees it up front; null otherwise.

- **On needs**, in this order: the event not cancelled (409
  `TICKET_SALES_EVENT_CANCELLED`) or finished (409 `TICKET_SALES_EVENT_FINISHED`);
  public (422 `TICKET_SALES_PUBLIC_ONLY`); **`paidTicketingEnabled`** on the
  event's effective plan (403 `TICKET_SALES_NOT_ON_PLAN`, the plan's wording,
  `paidTicketingRefusal`); an active payout account (422
  `TICKET_SALES_PAYOUT_ACCOUNT_REQUIRED`); an ACTIVE ticket type (422
  `TICKET_SALES_ACTIVE_TYPE_REQUIRED`); registration approval off (422
  `TICKET_SALES_REGISTRATION_APPROVAL_ON`: buying is the approval). The
  `ticketing` flag is the route's (off: the global 404).
- **The plan setting is the existing `paidTicketingEnabled`** (no new one):
  off on Free (and on paid Spark, whose settings started as Free's), on
  for Celebrate and Elevate, so on for every Event Pass
  (passes map to Celebrate or Elevate), and settable on custom tiers. A
  custom tier with an Event Pass, or a granted event, gets the more generous.
- **Off** is allowed freely before any sale and refused after (409
  `TICKET_SALES_HAVE_SALES`, through an event save too); **pause instead**
  (`paused: true`, `Event.salesPaused`; pausing a free event is 422
  `TICKET_SALES_NOT_ENABLED`). **Resuming** (`paused: false`) needs an active
  payout account and an active ticket type (the same 422s), never the plan.
- **A downgrade never breaks a paid event.** Limits are checked when
  something is created or switched on, never when it is used: the plan is
  checked only when ticket sales are switched on. After that the event keeps
  selling whatever happens to its organisation's plan (a downgrade, a lapse
  to Free): an event save re-sending `ticketing: 'PAID'` (or the stored
  `visibility: 'PUBLIC'`) passes with no plan or payout check (only a
  CHANGE to public is held to the plan; `assertEventUpdateAllowed`),
  publishing a paid draft doesn't re-check them, the public page keeps
  showing its tickets, and resuming after a pause doesn't re-check the plan.
  **Round B's checkout must not re-check the plan either** (only that sales
  are on and not paused, the type on sale, and a live payout account to
  split into). Until 2026-11 an organisation whose plan lapsed, or whose
  payout account wasn't active, was refused when it edited its paid event.
- **No other path makes an event paid**: create, `PUT /api/events/:id`, the
  wizard's final save and the full update refuse a change to PAID (422
  `TICKET_SALES_USE_SWITCH`), after the `ticketing` flag's own 422 and before
  any plan check; re-sending the stored value saves. A paid event can't be
  made private, and a paid private draft (made before 2026-11) isn't
  published (422 `TICKET_SALES_PUBLIC_ONLY`). PAID → FREE through an event
  save follows the switch's rule (refused after a sale). A duplicated event
  is always FREE (its ticket types aren't copied).
- **While paid**: free registration is closed (registering is 409
  `REGISTRATION_TICKETS_ONLY`, before anything is read or sent; the view's
  `registration.code` is `TICKETS_ONLY`); the public page shows the ticket
  types; **no RSVP check-in passes** are issued (the ticket will be the pass,
  Round B), and those issued before sales were switched on are revoked on the
  next reconcile (a paid PRIVATE legacy event keeps its RSVP passes: it has
  no ticket pass); registration approval can't be switched on (422
  `REGISTRATION_SETTINGS_APPROVAL_PAID_EVENT`).

**The fee calculator** (`ticket-sales/ticket-fee-calculator.ts`,
`calculateTicketOrderFees({ unitPriceCents, quantity }, config?)`): one pure
function for every ticket price anyone sees or pays (the public page now,
the checkout in Round B; the invitation path's `computeTicketChargeCents`
delegates to it). **Split at source**: the organiser receives exactly the
subtotal; e-velope keeps `PLATFORM_COMMISSION_PERCENT` (2%) of it plus
`PLATFORM_TICKET_FIXED_FEE_CENTS` per order; the guest pays those and
Paystack's fee on top. **The order is grossed up as a whole**, so Paystack's
flat fee is charged once per payment: the total T is the smallest whole
number of cents with T − fee(T) ≥ subtotal + commission + fixed fee.
**Paystack's fee rounds each part up to the cent** (`paystackFeeCents`):
⌈T × rate⌉ + flat, then VAT ⌈(that) × VAT rate⌉ on top. Confirmed by a real
test payment: R999.00 by local card was charged R34.48 (⌈R28.971⌉ = R28.98,
+ R1 = R29.98, + ⌈R4.497⌉ = R4.50), where one rounding of the whole gives
R34.47. With that rounding there is no closed form: the gross-up starts at
the exact real-valued solution (a lower bound: rounding only adds) and
searches upward for the first T that covers the target. The result leaves
e-velope its target exactly or at most a cent over, never short; the
organiser's share is always the subtotal exactly. Commission rounds half up.
Output, all whole cents: `subtotalCents`, `commissionCents`,
`platformFixedFeeCents`, `processingFeeCents` (total − the rest),
`totalCents`, `organiserShareCents` (= subtotal), `transactionChargeCents`
(total − subtotal). **A single R200 ticket: R212.24** (commission R4.00,
processing R8.24, Paystack's fee on R212.24 exactly R8.24). Round B sends
`transaction_charge` = `transactionChargeCents` with `bearer: "account"`
(Paystack's fee from e-velope's side), so the subaccount gets exactly the
subtotal; Paystack's split docs say `transaction_charge` overrides the
subaccount's percentage for that payment and the main account pays the fee
by default.

Configuration (`payments.config.ts`'s `getTicketFeeConfig`, read on every
calculation; a malformed value throws rather than guessing):

| Variable | Default | Means |
|---|---|---|
| `PLATFORM_COMMISSION_PERCENT` | (required) `2` | e-velope's commission on the subtotal |
| `PLATFORM_TICKET_FIXED_FEE_CENTS` | `0` | e-velope's fixed fee per order |
| `PAYSTACK_LOCAL_CARD_FEE_PERCENT` | `2.9` | Paystack's local card rate, before VAT |
| `PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS` | `100` | Paystack's flat fee per payment, before VAT |
| `PAYSTACK_FEE_VAT_PERCENT` | `15` | VAT on Paystack's fee |

Priced at the local card rate: Paystack fixes the amount before the guest
picks a channel, and its other South African channels (EFT, Capitec Pay: 2%,
no flat fee) cost less. Paystack waives the R1 under R10, which a ticket never
is. [Paystack's pricing page refused automated reads (2026-11); the values
are from search results quoting it: 2.9% + R1 excluding VAT. Check
paystack.com/za/pricing by hand before go-live.]

**On the public page** (`GET /api/public-events/:shareToken`'s
`ticketSales`, `ticket-sales/ticket-public-view.ts`; null for a free event, a
cancelled one, and while `ticketing` is off):

```
ticketSales: { paused, ticketTypes: [{ id, name, description,
  days: [{ id, label, date }], priceCents, allInPriceCents,
  fees: { commissionCents, platformFixedFeeCents, processingFeeCents, totalCents },
  availability: 'ON_SALE'|'NOT_YET_ON_SALE'|'SALES_ENDED'|'SOLD_OUT',
  salesStart, salesEnd, salesStartLocal, salesEndLocal, remaining, maxPerOrder }] }
```

ACTIVE types only, by `sortOrder`. Both the all-in price of one ticket and
the split are returned (the page's wording waits for legal advice); a bigger
order costs a little less than n × the all-in price (one flat fee). Never a
hidden type, the payout account, or how many are sold or exist; `remaining`
("only N left") only when 1 to 10 are left and on sale (`ONLY_N_LEFT_THRESHOLD`),
else null. Sold out counts tickets held by checkouts in progress. **What is
left is the type's effective remaining**: the lowest of its own remaining
and the places left (the CHECKOUT count, holds included; "Venue") on each
day it admits that has a capacity. `SOLD_OUT` and "only N left" both use
it. A day's capacity is never shown, only the type's availability. A type
id is in it: the checkout sends it back.

**Buying tickets: checkout** (Round B, `src/modules/ticket-order/`; public,
no sign-in, behind `ticketing`; `Cache-Control: no-store`):

```
POST /api/ticket-orders/checkout
  { shareToken, items: [{ ticketTypeId, quantity }],
    buyer: { name, email, phone?, phoneCountry? }, termsAccepted: true,
    idempotencyKey: 16-100 of [A-Za-z0-9_-] }
  → 201 new | 200 the same checkout again: CheckoutResult
POST /api/ticket-orders/status { token, refresh?: true } → OrderView
POST /api/ticket-orders/retry  { token } → 201 new attempt | 200 still pending: CheckoutResult
CheckoutResult = OrderView & { orderToken: string | null, reused: boolean }
OrderView = { orderId, status: 'PENDING'|'PAID'|'FAILED'|'EXPIRED'|'UNDER_REVIEW'|'REFUNDED'|'REVERSED',
  event: { name, hostName, shareToken: string | null }, buyer: { name, email, phone },
  items: [{ ticketTypeId, typeName, quantity, unitPriceCents }],
  amounts: { subtotalCents, commissionCents, platformFixedFeeCents, processingFeeCents, feesCents, totalCents, currency },
  authorizationUrl (PENDING while held, else null), holdExpiresAt,
  tickets: [{ id, number, typeName, label: 'Ticket 2 of 3', status: 'VALID'|'CANCELLED'|'REFUNDED'|'REVERSED',
    days: [{ id, label, date, startTime, endTime, locationType, location, address, onlineUrl }],
    payload: 'EVT1.…' | null }],      (tickets only once confirmed)
  ticketsPdf: 'PREPARING'|'READY'|null, refundDue: boolean,
  organiserRefund: { amountCents, refundedOn, message } | null }
```

`event.shareToken` is the event's public share token (what `GET
/api/public-events/:shareToken` and the checkout take), so the order page can
link back to the event (after a failed retry, `TICKET_ORDER_DAY_FULL`): only
while that link opens, public and not archived (`publicShareTokenOf`, the
rule `findPublicEvent` applies); null otherwise.

**"Ticket N of M"** is each ticket's stored position in its order
(`IssuedTicket.indexInOrder`, 1…M in item order, set once at confirmation)
over the order's ticket count, everywhere: the order view, the email, the PDF,
the door list and a scan's `detail`.

- **Refused, in the buyer's words, each with its code**:
  `TICKET_ORDER_EVENT_NOT_FOUND` (404: unknown link, private, archived),
  `TICKET_ORDER_EVENT_CANCELLED` (410), `TICKET_ORDER_NOT_ON_SALE` (409: not
  paid, a draft), `TICKET_ORDER_EVENT_ENDED` (410: the last day has ended, in
  South African time, re-checked here even when days moved after a type was
  saved), `TICKET_ORDER_SALES_PAUSED` (409), `TICKET_ORDER_TYPE_UNAVAILABLE`
  (409: not ACTIVE, not this event's), `TICKET_ORDER_TYPE_NOT_YET_ON_SALE`
  and `TICKET_ORDER_TYPE_SALES_ENDED` (409: the type's window, SA time),
  `TICKET_ORDER_TOO_MANY_OF_TYPE` (422: over `maxPerOrder`),
  `TICKET_ORDER_TOO_MANY_TICKETS` (422: over 20 in the order),
  `TICKET_ORDER_NOT_ENOUGH_LEFT` (409, "Only 2 'Saturday' tickets are left." or
  "… sold out.", `details: { ticketTypeId, remaining }`: the type's own
  quantity, checked first), `TICKET_ORDER_DAY_FULL` (409: a day the order's
  tickets admit has no room for them, its venue capacity; "Saturday is sold
  out." when none are left, else "Only 3 places are left on Saturday."
  ("Only 1 place is left on Saturday."); `details: { eventDayId, dayLabel,
  remaining, days: [{ eventDayId, dayLabel, remaining }] }`: several days
  short name the first by date, and `days` lists every one; also on a retry),
  `TICKET_ORDER_BUYER_NAME_REQUIRED`, `TICKET_ORDER_BUYER_EMAIL_INVALID`, the
  phone's contact codes (422), `TICKET_ORDER_TERMS_REQUIRED` (422),
  `TICKET_ORDER_PAYMENTS_UNAVAILABLE` (409: no active payout account),
  `TICKET_ORDER_REQUEST_INVALID` (400), `TICKET_ORDER_IN_PROGRESS` (409).
  **Never the plan**: a paid event keeps selling after a downgrade.
- **Stock is held for 30 minutes**, in one database call (the function
  `holdTicketStock`): one conditional `UPDATE` per type (sold +
  held + quantity ≤ quantity), then one per capped day it admits (sold + held +
  guests + quantity ≤ capacity). Two buyers racing for the last ticket or the
  day's last place get one hold and one refusal; a refusal holds nothing.
- **Stock: one place, one order** (`ticket-stock.repository.ts`, EG-80). Every
  change to `Ticket.soldCount`, `heldCount` or `EventDayTicketCount` goes
  through it, never through a `SELECT … FOR UPDATE` and a count. Rows are locked
  in one order, by every path: the buyer's advisory lock, the order, the event
  (shared only: **never `Event … FOR UPDATE` in a ticket path**), the guest and
  invite, the types by id, the days by id. Types and days come last, just before
  the commit, and in one call (`holdTicketStock`, `moveTicketStock`: SQL
  functions, changed only by a migration), so a type everyone wants is locked
  for one round trip, so checkouts for one event run side by side. A path that breaks
  the order brings the deadlocks back: `eg-80-stock-concurrency.test.ts`.
- **The day counters** (`EventDayTicketCount`: `soldCount`, `heldCount`,
  `attendingCount`) are made at the first checkout that needs one, from the
  real count, and recounted every ten minutes if they differ.
- **What is kept and what is fresh**: the event page and the quote keep
  everything but the stock for 5 seconds (`PUBLIC_EVENT_CACHE_MS`), so an
  organiser's change shows within that. The stock is read from the counters on
  every view, and kept 5 seconds only when everything is sold out or more than
  5,000 are left. Checkout reads everything afresh, except to refuse a type
  that is sold out: that comes from one look a second shared by everyone, so a
  ticket given back is on sale again within a second.
- **The same checkout, never a second hold or charge**: the same
  `idempotencyKey` (unique per event) returns the order with its token, and
  goes on with it whatever became of it (EG-80): its payment page if it has
  one, 409 `TICKET_ORDER_IN_PROGRESS` for the first minute of being set up, and
  after that, or once it failed or expired, a new attempt like Retry's; the
  same buyer (normalised email), event and items while it is still pending
  and held returns the checkout **without** the token (`orderToken: null`:
  anyone knowing someone's email and choices must not get their tickets; the
  tickets are emailed). Both under an advisory lock per event and buyer.
- **Everything is snapshotted** on the `TicketOrder`: items, unit prices and
  admitted days, the fee calculator's breakdown for the whole order, the
  organisation's live payout subaccount and the Terms version accepted.
- **Paystack**: our reference (`tko_…`), `metadata { orderId, kind:
  'TICKET_ORDER', cancel_action }`, `subaccount` = the snapshot's,
  `transaction_charge` = e-velope's charge, `bearer: 'account'`
  (`'subaccount'` when the organiser pays the fees, below), callback
  `<frontend>/tickets/checkout/callback`. **Channels** `card`, `eft`,
  `capitec_pay` (`PAYSTACK_TICKET_CHANNELS` overrides): those whose fee
  never exceeds the local card fee the price is grossed up for (EFT and
  Capitec Pay 2%, no flat fee). International cards share the `card`
  channel at 3.1% + R1 and can't be excluded per payment: the negative-net
  alert catches them. Scan to Pay and Apple Pay are left out (their fees
  aren't confirmed at or below a local card's).
- **The order token** (`<orderId>.<signature>`, HMAC-SHA256 with
  `CHECKIN_QR_SECRET` of `order|<orderId>`, `buildOrderToken`) opens the
  order: never stored, never in a URL path or query (the API takes it in the
  body; the email's link has it in the fragment,
  `<frontend>/tickets/order#token=…`), never logged; Sentry masks it
  (`[order-token]`). A starting checkout that Paystack refuses or doesn't
  answer is FAILED with its hold given back (a later success still counts),
  and the buyer sees the neutral payment words.
- **Retry** (`FAILED` or `EXPIRED`): the stock is held again (refused if
  gone), a new reference is added, and **every earlier reference is kept**
  (`TicketOrderPayment`), so a late success on any of them is found.
- **Status** with `refresh: true` (the callback page, once the payer is
  back) verifies the order's attempts with Paystack: success confirms it,
  failed or abandoned records the failure (Paystack calls an unpaid checkout
  abandoned). Nothing is ever "paid" otherwise. No answer from Paystack is a
  200 with the order as it stands, never "nothing was charged": the buyer may
  have paid, and the sweep asks again within a minute.
- **Limits**: checkout 300 / 15 minutes per IP and 10 new orders an hour per
  buyer email (its SHA-256; the same one sent again isn't counted); status and retry 60 / 5 minutes per order token, behind 100
  failed / 5 minutes per IP.

**Confirmation** (`ticket-order-confirm.service.ts`): `charge.success` and the
status verify, in one transaction with the order's row locked, by reference:
- A reference already handled: nothing. **The order already paid through
  another reference** (paid twice): `PAYMENT_DUPLICATE` and a
  `DUPLICATE_PAYMENT` mismatch, no tickets, and a payment of its own that the
  organiser owes back (`TicketOrderPayment.duplicatePaidAt`,
  `duplicate-payment.util.ts`), handled like one paid after sell-out: the
  buyer, each active Tenant Admin and `ADMIN_EMAIL` with the CC emailed once
  each by the queue, a `PAID_TWICE` row in the payout statement, and "Mark as
  refunded" by the same route with its `paymentId`. The order view lists them:
  `duplicatePayments`. The order and its tickets stay as they are, also when
  Paystack takes the second payment back. The sweep asks about a paid order's
  other references too.
- **The amount, currency, subaccount or split not the snapshot's** (`fees_split`
  read defensively: the subaccount's share must be the subtotal, the
  transaction charge e-velope's): `UNDER_REVIEW` (`reviewReason
  PAYMENT_MISMATCH`), alerted, no tickets, its stock freed
  (`PAYMENT_AMOUNT_MISMATCH` row; a `SPLIT_MISMATCH` mismatch for the split).
- **Paid after its hold was given back, with too little stock left**:
  `UNDER_REVIEW` (`reviewReason SOLD_OUT`), no tickets, never an oversell. A
  `NOT_GRANTED` mismatch, and three queued emails, each retried and sent once:
  the buyer (`SOLD_OUT_BUYER`: the organiser refunds them, and their address,
  `organiserEmailOf`), each active Tenant Admin (`SOLD_OUT_ORGANISER`, a job
  each: the refund is theirs to pay, Ticketing Terms 6.1) and `ADMIN_EMAIL` with
  the CC (`SOLD_OUT_REFUND_ALERT`: not to refund it in Paystack as well). No
  `paidAt`: nothing was sold. `soldOutPaidAt` is when it was paid, and the
  payout statement lists it from that. The buyer's order view has
  `refundDue: true`. (`oversold` is kept for older orders; nothing sets it.)
- Otherwise **PAID**: the hold (also one past its 30 minutes) becomes sold
  stock, or new stock is taken if it was given back. One `IssuedTicket` per unit, numbered `TK-XXXX-XXXX`
  (no 0/O/1/I/L). The ledger: `TICKET_PAYMENT_SUCCEEDED` (payload: the
  breakdown, Paystack's actual fee from `data.fees`, `feeDifferenceCents`
  from the calculated processing, `netCents` = charge − commission − actual
  fee) and `COMMISSION_TAKEN`. **A real loss**, Paystack's fee above
  e-velope's **whole** transaction charge (`isTicketLoss`), is a
  `NEGATIVE_NET` mismatch (`expectedAmountCents` the charge, `details.lossCents`)
  and an alert. A fee that only eats into the commission is not: an
  international card (3.1% + R1) on a R200 ticket costs R8.72 against R8.24
  calculated, and e-velope keeps R3.52 instead of R4.00. Every difference
  stays in the ledger (`feeDifferenceCents`), and the day's are totalled in
  the reconciliation's summary (`ticketFeeDifferenceTotalCents`).
  `charge.failed` makes that attempt FAILED (and the
  order, if it was the latest), its hold given back.
- **Short, then answered** (EG-80): the transaction writes the payment, the
  tickets, the guest and a `TicketOrderJob`, and Paystack is answered. The PDF
  and emails are the queue's. Nothing slow goes back into the webhook or verify.
- **The sweep** (`ticket-payment-sweep.service.ts`, every minute): every unpaid
  order is checked with Paystack 3 minutes after checkout, then less and less
  often until 72 hours after its last attempt, every reference it had. Paid:
  confirmed by the webhook's own path, so a webhook, a verify and the sweep
  issue tickets once. **A hold is given back only when its 30 minutes are up and
  Paystack has said unpaid** (or has said the payment failed). No answer (a
  timeout, 401, 429, 5xx) keeps the hold and asks again in a minute.
- **The queue** (`ticket-order-job.worker.ts`, table `TicketOrderJob`): one job
  of a kind per order, leased, sent through the shared email pace
  (`EMAIL_SENDS_PER_SECOND`), retried from 30 seconds up to an hour apart, 10
  attempts, then `FAILED` and reported. Both workers are started by `server.ts`
  and run whatever the `ticketing` flag says; tests call `runOnce` with their
  `eventIds`.
- **The PDF** (`ticketsPdf` on the order view and on each order of the guest
  page: `PREPARING`, `READY`, or null with no valid ticket): `POST
  /api/ticket-orders/tickets-pdf { token }` and `POST /api/rsvp/tickets-pdf
  { token, orderId }`, 409 `TICKET_ORDER_PDF_PREPARING` until it is ready, 10
  downloads per 5 minutes per token. Built afresh each time, so a cancelled
  ticket is never in it.
- **The buyer's email**, once (one queued job per order, sent with Resend's
  idempotency key `ticket-order/<id>`): the event, each admitted day's date,
  time and venue (an online day's meeting link: the buyer is a confirmed
  guest), each ticket's number and type, a link to the order, and **one PDF**
  (`ticket-pdf.util.ts`, pdf-lib) with a page per ticket: the event, the
  type, each admitted day with its venue or "Online", the QR, the number, the
  buyer's name and "Ticket 2 of 3". Online-only tickets have no QR. Each
  page ends with the e-velope logo, embedded (never fetched): the email
  lockup, a byte copy of the frontend's `e-velope-logo-email.png` kept at
  `assets/brand/e-velope-logo-email.png` in the backend repo, read once per
  process from the project root (`process.cwd()`, since the built server
  runs from `dist/` and the file isn't copied there; start the server from
  the repo root), embedded once per document and drawn 24pt tall in
  proportion at the bottom left. If it can't be read or embedded, the page
  says "e-velope" in text instead and the failure is logged once, without
  the order's details: a ticket is never lost over a logo.

  **A ticket page never overflows.** Every block is measured with the
  font's own metrics before anything is drawn, and nothing is drawn below
  the footer's top edge (48pt: the logo at 16 to 40pt, 8pt clear above it).
  The QR keeps its size (190pt) and place (centred, just below the details);
  fonts are never shrunk (9pt is the smallest). Long text is cut with "…" at
  a word's end: the event name at 2 lines, each venue (location and address)
  at 2, the ticket type, host and buyer at 1. **Days:** up to 3 are listed
  in full (label, date, time, venue or "Online"). More than 3, or a full
  list that doesn't fit, is compact:
  - the venue days' dates: consecutive as "5 days: Mon 1 – Fri 5 Dec" (across
    months "Mon 29 Dec – Fri 2 Jan"), otherwise a list naming each month
    once, "Mon 1, Wed 3, Fri 5 Dec"; a list over 3 lines becomes "12 days
    from Mon 1 Dec – Fri 30 Jan";
  - the venue once if every venue day shares it, otherwise "Venue details
    for each day are in your confirmation email and on your order page."
    (both list every day's venue);
  - "Plus online sessions: the links are in your email." for online days
    (an online-only ticket: "Online: the links are in your email.").

  Every block is capped in lines, so the compact layout always fits
  (`tests/ticket-sales/ticket-pdf-fit.test.ts` reads the drawn positions
  back from the PDF).

**Tickets at the door** (see "Check-in"): `EVT1.<issuedTicketId>.<signature>`,
signed like an RSVP pass (`CheckInPassKind TICKET`, `PASS_KIND_RULES.TICKET`).
The `IssuedTicket` is its own pass: never a `CheckInPass` row. One QR per
ticket, valid once on each **venue** day its type admitted at checkout
(`TicketCheckIn`, one per ticket per day). A ticket admits someone while
`VALID` and its order confirmed (PAID, or a chargeback still open).

**The organiser's sales view and cancelling** (`/api/events/:eventId/ticket-sales/…`,
the event's admins: `requireEventAdmin`, tenant scoping and the assignment lock):

```
GET  …/summary → { types: [{ ticketTypeId, name, status, priceCents, quantity, sold, held,
                   remaining, revenueCents }],
                   days: [{ eventDayId, label, capacity, sold, held, guests, remaining }],
                   totals: { sold, revenueCents } }
GET  …/orders[?status&refundDue&search&page&pageSize] → { page, pageSize, total, items: [{ id, status,
       reviewReason, disputeStatus, oversold, buyer: { name, email, phone },
       items: [{ ticketTypeId, typeName, quantity, unitPriceCents }],
       amounts: { subtotalCents, feesCents, totalCents, currency }, createdAt, paidAt,
       tickets: [{ id, number, typeName, label, status, cancelReason, voidedAt,
                   checkIns: [{ eventDayId, checkedInAt }] }] }] }
POST …/orders/:orderId/cancel { reason, ticketIds? } → { orderId, emailSent,
       cancelled: [{ ticketId, number, wasCheckedIn, checkedInDays }] }
```

`refundDue` (EG-80, Round 3d): `PAID_TWICE`, orders with a second payment still
to be refunded, or `SOLD_OUT`, orders paid after sell-out and not refunded yet.

`revenueCents` is the organiser's: the ticket price of tickets still valid,
never the fees. `days`: every live day by date, with the tickets admitting
it sold and held, the guests attending ("Venue"'s count), and `remaining`,
the places left for sales (capacity − sold − held − guests, never below 0;
null when the day has no capacity). Buyers' details are in this view only. **Cancelling** (one
ticket, some, or the order, a reason required: 422
`TICKET_CANCEL_REASON_REQUIRED`): the tickets `CANCELLED` (their QR stops at
once), their places freed, the buyer emailed (which tickets, the reason, and
that the organiser handles any refund), audited (`TICKETS_CANCELLED`). It
can't be undone (nothing left: 409 `TICKET_CANCEL_NOTHING_TO_CANCEL`); a
ticket already checked in can still be cancelled (`wasCheckedIn`). **No money
moves and Paystack isn't called** (Refunds, version 1).

**Refunding a payment that came after sell-out** (EG-80, Round 2c). No tickets
to cancel, so the organiser records it on the order: `POST
…/ticket-sales/orders/:orderId/refunded { refundedOn, note }`, both required,
only while `refundDue` (409 `TICKET_REFUND_NOT_DUE`), audited
(`TICKET_ORDER_REFUND_RECORDED`), once (asked again, the first record is
returned). The order is `REFUNDED` with `organiserRefundedOn` set: **that date is
what tells it from a refund through Paystack**, where the money left the payout.

**Refunds and chargebacks** go through Release 1's handlers
(`payment-adjustment`, the order matched by any of its references or its
transaction id): a full `refund.processed` voids every valid ticket
(`REFUNDED`, places freed, the order `REFUNDED`, `TICKETS_VOIDED`); a partial
one voids nothing and is alerted for the super admin, who chooses which to
cancel. A chargeback opened: the order `UNDER_REVIEW` (`DISPUTE`), the
tickets stay valid; lost: as a full refund (`REVERSED`); won: back to PAID.
Each tells the organisation's admins (responsible for chargebacks under the
Terms). e-velope's commission is never returned.

**Who pays the fees** (EG-63; `Event.ticketFeePayer`, per event, no split).
`GUESTS`, the default, is everything described above. `ORGANISER`: the guest
pays exactly the ticket price, and e-velope's commission and Paystack's fee
come out of the organiser's payout. A R200 ticket at 2%: the guest pays
R212.24 and the organiser gets R200.00, or the guest pays R200.00 and the
organiser gets R188.18 (R4.00 and R7.82 deducted).

```
PUT …/ticket-sales/fee-payer { feePayer: 'GUESTS'|'ORGANISER' } → TicketSalesView
GET …/ticket-sales/price-preview?priceCents= → { priceCents, currency, ticketCommissionBps, feePayer,
      options: { GUESTS, ORGANISER: { guestPaysCents, bookingFeeCents, commissionCents,
      platformFixedFeeCents, processingFeeCents, feesDeductedCents, organiserNetCents, coversFees } } }
GET …/ticket-sales/statement[?page&pageSize] → { page, pageSize, total, totals, items }
GET …/ticket-sales/statement/export → <event>-ticket-statement.csv
```

- **A change applies only to orders started after it.** The order stores its
  own `feePayer`, `bookingFeeCents` and `organiserNetCents`; retries and
  confirmation use those. Changing it is audited (`TICKET_FEE_PAYER_CHANGED`).
- **Paystack** is sent `transaction_charge` = the commission (plus the fixed
  fee) and `bearer: 'subaccount'`, so it takes its own fee from the
  organiser's share. That fee is never e-velope's loss: no `NEGATIVE_NET`,
  and not in the day's fee differences.
- **Buyers see no fee** (every fee 0, the all-in price the ticket price) and
  are never told about the deduction.
- **A price that can't cover the fees** while the organiser pays is 422
  `TICKET_SALES_PRICE_BELOW_FEES` (`details.ticketTypes`): on the change, on
  switching on or resuming, and on saving a type of a selling event.
- **The payout statement**: each paid order's sales, fees deducted, who paid
  them and the net, with Paystack's real fee once known. An order refunded or
  charged back through Paystack has no net and is in no total. A payment that
  came after sell-out is a row of its own (`kind: 'PAID_AFTER_SELL_OUT'`, no
  tickets), and so is a second payment for an order already paid (`kind:
  'PAID_TWICE'`, with its `paymentId`), in the totals before and after the
  organiser refunds it, because Paystack did pay it out; `totals.includes`
  says so. It is worked
  out from the orders; it isn't Paystack's settlement report.

**The Ticketing Terms and the buyers' notices** (`ticketing-terms.config.ts`,
its words from `docs/legal/`): `GET /api/ticketing-terms` (signed in) has the
version, the text, the declarations, the hosting confirmation and the notices
as templates (`buyerNotices`). The quote and every order view have
`checkoutNotice`, chosen by who pays the fees and filled in; its
"[View the refund policy]" is the page's link. The confirmation email and each
ticket's footer have the ticket notice. A new version must be accepted before
sales are switched on for another event; old acceptances keep their version.

**The invitation purchase path is retired**: `POST /api/rsvp/ticket-quote`,
an RSVP submit with a `ticketId`, `/api/rsvp/ticket-purchase/retry` and
`/confirm/:token` answer **410 `TICKET_PURCHASE_RETIRED`**; an invitation
offers no tickets. `TicketPurchase` rows are kept, readable at
`/api/ticket-purchases`, and a late success on one is still recorded.
`scripts/sql/ticket-purchases-check.sql` lists them and every paid private
event (read-only).

**Reconciliation**: ticket orders' `TICKET_PAYMENT_SUCCEEDED` rows are in the
daily run like every success; a ticket order whose listed Paystack fee is
above e-velope's whole transaction charge (a real loss) is a `NEGATIVE_NET`
mismatch, and the day's fee differences are totalled in the run's summary
(`ticketFeeDifferenceTotalCents`, `ticketFeeDifferenceCount`). The super
admin's ledger lists them (`relatedType TicketOrder`).

### Super admin audit log

Every super admin action that changes a tenant's account, or the platform's
tiers, is recorded (`AdminAuditEntry`, module `src/modules/admin-audit/`):
who (`actorUserId`, `actorEmail`), which tenant (`tenantId`, null for a
platform-wide change), what (`action`), when, and the details. Never
edited or deleted; no foreign keys, so an entry outlives what it names.

- **The service that acts records it** (`adminAuditService.record`), in its
  own transaction where it has one, with the details only it knows:
  `TENANT_SUSPENDED`/`TENANT_REACTIVATED`, `CUSTOM_TIER_ASSIGNED`/`REMOVED`
  (with any subscription confirmed cancelled), `EVENT_RESTORED`,
  `EVENT_MEDIA_PURGED`, `EVENT_GRANTED` (per tenant) and
  `EVENT_GRANT_CREATED`, `EVENT_TEMPLATE_CREATED`,
  `CUSTOM_TIER_REQUEST_UPDATED`, and platform-wide `CUSTOM_TIER_CREATED`/
  `UPDATED`, `TIER_CONFIG_CREATED`/`UPDATED`, `TIER_AVAILABILITY_CHANGED`,
  `INVITATION_STARTER_CREATED`/`UPDATED`/`PUBLISHED`/`UNPUBLISHED`/
  `RETIRED`/`DELETED`/`REORDERED` (the starter's id and name, and what
  changed; never its document).
  A new super admin write records its own entry the same way.
- **Not only super admins**: every step of an organisation's payout account
  (`PAYOUT_ACCOUNT_*`, see "Ticket sales") is recorded here too, by the
  Tenant Admin who took it, `system` (the worker) or `email-link` (the
  cancel link, no sign-in), so the super admin can see who sent an
  organisation's ticket money where.
- **Every other super admin write** is recorded by the catch-all
  (`admin-audit.middleware.ts`, on `/api` before every router): a
  SUPER_ADMIN's request that isn't a read and succeeds (2xx), unless its
  service already recorded one, as `API_WRITE` with the method, path,
  status and the body's field NAMES (never values), against the tenant its
  path names (an event, a tenant, a user, a guest, a vendor space), else
  none. Not recorded: `/api/auth`, `/api/terms`, refusals. Written after the
  response; a failure is reported, never fails the request.
- **One read is recorded too**, because it shows guests' personal
  information: opening an event's guest list in the super admin console
  (`EVENT_GUEST_LIST_VIEWED`, against the event's tenant, details `{ eventId,
  eventName, page, pageSize, searched }`: whether a search was made, never
  its words). One entry per view, written before the guests are read, so a
  view that can't be recorded fails rather than being shown unrecorded. No
  other read is recorded.

```
GET /api/admin/tenants/:tenantId/audit-log[?limit=100&before=<createdAt>&beforeId=<id>]
GET /api/admin/audit-log[?scope=platform&limit&before&beforeId]
  → [{ id, actorUserId, actorEmail, tenantId, action, details, createdAt }]   newest first; limit at most 500
```

**Paging is a stable cursor**: newest first by `createdAt`, then `id`, and
the next page is `before` and `beforeId`, the last entry's `createdAt`
and `id`: every entry after it in that order, so entries sharing a
timestamp (a grant to many tenants) are never skipped or repeated.
`beforeId` without `before`, or empty, is 400. `before` alone still
works (every entry older than that time) but can skip entries sharing the
last one's timestamp: the frontend sends both.

### Super admin console

Platform-wide, **read-only** views for the super admin (module
`src/modules/admin-console/`): the dashboard's numbers, every user, every
event, and one event's detail and guest list. GETs only; the one thing
written is the guest list's audit entry ("Super admin audit log"). Anyone
else gets the global 404 on every route. **The internal e-velope
organisation is never in them**: not its templates, its users or its
guests. The per-tenant admin routes (`/api/tenants/:id/…`) are unchanged.

```
GET /api/admin/stats
  → { tenants: { total },
      events: { total, draft, live, finished, cancelled, archived },
      guests: { total } }
GET /api/admin/users[?search&tenantId&role&page&pageSize]
  → Page<{ id, username, email, role, status: 'ACTIVE'|'SUSPENDED'|'ARCHIVED',
           tenant: { id, name } | null, createdAt, lastSignInAt: ISO | null }>
GET /api/admin/events[?search&tenantId&status&from&to&page&pageSize]
  → Page<ConsoleEvent>
GET /api/admin/events/:eventId
  → ConsoleEvent without counts, plus { description, hostName, ticketing, coverImageUrl,
      rsvpDeadline, capacity, updatedAt, eventGrantId,
      days: [{ id, label, date, startTime, endTime, locationType, location, address, onlineUrl,
               capacity: number | null, attendingCount }],
      stats: { invited, accepted, declined, pending, checkedIn, pendingApproval } }
GET /api/admin/events/:eventId/guests[?search&page&pageSize]      (audit-logged, each view)
  → Page<{ id, firstName, surname, email, phoneNumber, hostGuestId, pendingApproval,
           rsvpStatus: 'PENDING'|'ACCEPTED'|'DECLINED' | null, checkedIn,
           checkIns: [{ eventDayId, checkedInAt }], createdAt }>
Page<T>      = { items: T[], page, pageSize, total }      page from 1; pageSize 25, at most 100
ConsoleEvent = { id, name, status: 'DRAFT'|'LIVE'|'FINISHED'|'CANCELLED'|'ARCHIVED',
  tenant: { id, name }, firstDate, lastDate, visibility, planName, createdAt, archivedAt,
  counts: { invited, accepted, declined, checkedIn } }
```

- **Status**: ARCHIVED is any deleted event, whatever it was; the others are
  live events by their effective status (`resolveEffectiveStatus`): LIVE is
  published and not yet ended (or without days), FINISHED published with
  every day ended. The filter is the same rule as a query
  (`consoleStatusWhere`), judged at the same moment as the response.
  `status` is any case; an unknown one is 400.
- **Stats**: tenants are the tenant list's (not internal, not archived);
  events every tenant's event, archived included (the split adds up to the
  total); guests every live guest (not archived) of those events, plus-ones
  and registrations awaiting approval included.
- **Counts** are in invitations (a plus-one is one): live invitations of live
  guests, registrations awaiting approval left out; `invited` = accepted +
  declined + pending; `checkedIn` = checked in on at least one day.
- **Search** is by words, each matching a field in any case (events: the
  name; users: name or email; guests: first name, surname, email, phone).
  `from`/`to` (YYYY-MM-DD) keep events with a live day in that range; `from`
  after `to` is 400. Newest first (`createdAt`, then `id`).
- **Last sign-in** is worked out, not stored: the latest of a sign-in code
  used (verify-otp, `OtpRecord.usedAt`) and a trusted device starting a
  session (the session exchange, `DeviceToken.lastUsedAt`). A session
  refresh isn't a sign-in.
- **A day's capacity and attendingCount** are the organiser's own (see
  "Venue", `day-capacity.util.ts`): `capacity` null = no limit,
  always null on an ONLINE day; `attendingCount` is `countAttendingForDays`
  (the ATTENDING mode: accepted guests plus valid sold tickets, never
  checkout holds), 0 on a day nobody attends. Numbers only, never who.
- **planName** is `resolveEventPlan`'s name (`resolveEventPlanName`, the
  same rules without reading settings, for a page of events at once).
- **An event's detail and guest list** open an archived event too; a
  template, or an unknown id, is 404 (and a guest list 404 records nothing).
  Archived guests are never listed.

### Reminders

Manual (the organiser presses a button) or scheduled by the organiser
(see "Scheduled reminders" below); never sent on the system's own
initiative. Nothing else here runs on a timer by deliberate choice, with
three exceptions, the feedback request
sweep (see "Feedback and sharing permissions"), the archived-media
retention sweep (see "Archived events: Memory Hub retention") and the
documents sweep (see "Document fields"), all built to be correct whether
or not their timer fires. (The email-send worker runs on a timer too, but
only delivers what an organiser queued.) Manual reminders go through the same dispatch
path as invitations (`invite-dispatch.service.ts`), so an SMS reminder draws on
the same pool an SMS invitation does: the event's pass bundle if it has
an active pass, otherwise the organisation's SMS credits — never both, and
all-or-nothing on a shortfall. Since Ticket 14, Round 6 a reminder that
queues any email also uses one reminder round (however many guests),
reserved with its texts' SMS credits in one transaction; the monthly SMS
quota is gone (`2026-12-16-1725-ticket-14-round-6-reminders-announcements.md`).

A guest is reminded only if their invitation was **delivered**
(`Invite.deliveredAt`), they have **not responded** (`PENDING`), the
invite has not expired, and they were not reminded in the last 24 hours
(`REMINDER_COOLDOWN_HOURS`). Archived guests, archived invites and
plus-ones are excluded at query level; one the organiser selected is
skipped and named (see "A selection with guests who can't be sent to"
under Email). Refused outright when the event is
not `PUBLISHED`, is `PUBLIC`, or its RSVP deadline has passed.

The cooldown is claimed atomically when the reminder is queued
(`Invite.lastRemindedAt`, for the whole batch in one conditional write,
`claimReminders`) and released for each guest whose reminder failed or was
skipped (by the email-send worker, for an email or a text; a text refused
before queueing, sms off or a number that can't take one, is never claimed),
so overlapping requests cannot double-send and a failed send never starts
it. Every attempt that reached a send, failures included, is written to
`InviteReminderLog`.

**Scheduled reminders** (the `reminder-schedule` module, behind
`scheduledReminders`; additive migration `20261111090000_reminder_schedules`).
An organiser schedules a reminder to every guest who hasn't replied:
`/api/events/:eventId/reminder-schedules`, organisers of the event only,
tenant-scoped like every invite route (`eventService.getScoped`).

- **`POST /`** takes `{ preset: 'IN_1_DAY' | 'IN_1_WEEK' | 'IN_1_MONTH' }`
  or `{ preset: 'CUSTOM', sendAt: '2026-11-20T09:00' }` and answers 201
  with the schedule. Presets count from now, to the minute; a month is a
  calendar month, kept to the last day of a shorter one.
- **Times are stored in UTC and entered and shown in South African time**
  (UTC+2 all year; `reminder-schedule-time.util.ts`). `sendAt` in a request
  is a South African wall clock with no offset, nothing else is accepted;
  every schedule answers with `sendAt` (the instant, ISO UTC) and
  `sendAtLocal` (the same in South African time). This is deliberately
  unlike "Dates", where an offset-less string is literal UTC: a reminder
  goes out at a real moment. The event's own values (RSVP deadline, day
  start) are still literal UTC clocks, so a reminder is compared with them
  as its South African wall clock (`wallClock`): "RSVP by 25 October" is
  the end of 25 October in South Africa, never more lenient than comparing
  instants.
- **Refused when scheduling**, each with its code: a malformed request 400
  `REMINDER_SCHEDULE_INVALID`; a time not in the future 422
  `REMINDER_TIME_IN_PAST`; after the RSVP deadline (the end-of-day rule,
  `hasDeadlinePassed`) 422 `REMINDER_AFTER_RSVP_DEADLINE`; at or after the
  event's start (its first live day's `startTime`, else the start of that
  day) 422 `REMINDER_AFTER_EVENT_START`; a sixth while 5 are SCHEDULED or
  SENDING (`MAX_SCHEDULED_REMINDERS_PER_EVENT`, counted and written under
  the event's row lock) 409 `REMINDER_SCHEDULE_LIMIT`. An event a manual
  reminder is refused for (a draft, finished, cancelled, public, replies
  closed) is refused the same way, with the same statuses.
- **`GET /`** answers `{ schedules, counts: { scheduled, sending, sent,
  skipped, cancelled }, maxScheduled, remaining, cooldownHours, timeZone }`
  (an archived event's history still lists). Each schedule: `{ id, status:
  'SCHEDULED' | 'SENDING' | 'SENT' | 'SKIPPED' | 'CANCELLED', preset,
  sendAt, sendAtLocal, createdAt, createdBy, cancelledAt, processedAt,
  sendId, queued, skippedRecentlyReminded, skippedOther, delivery,
  skipReason, skipMessage }`. `sendId` is the queued send (its progress:
  `GET .../invites/sends/:sendId`); `delivery` is `{ queued, sent, failed,
  skipped }` counted from that send's emails; `skippedRecentlyReminded` is
  how many unreplied guests were left out for the 24-hour cooldown,
  `skippedOther` for anything else (an expired invitation, SMS only,
  already queued). **The frontend keeps no copy of the 5 or the 24**: it
  shows `maxScheduled`, `remaining` and `cooldownHours`.
- **`POST /:scheduleId/cancel`** cancels one still SCHEDULED (again: still
  200). One a worker has taken, sent or skipped is 409
  `REMINDER_SCHEDULE_NOT_CANCELLABLE`.
- **Sending** (`reminder-schedule.worker.ts`, started by `server.ts` only:
  at startup and every 30 seconds). It claims due schedules by the Claim
  queries rule (SCHEDULED and due, or SENDING with its 5-minute lease run
  out) and for each, **in one transaction under the event's email lock**,
  claims the guests' cooldown, queues a REMINDER send (`enqueueLocked`, the
  queue's own duplicate check and daily-limit claim) and marks the schedule
  SENT with its counts. All of it happens or none of it, and the outcome
  write is guarded by the lease, so a schedule is queued exactly once
  across crashes, restarts and any number of servers. The email-send worker
  then sends it like any reminder (pacing, retries, the QR code, never
  twice), as the organiser who scheduled it.
- **Who gets it** is decided when it is due, never when it is scheduled:
  the guests a manual "remind everyone" would pick
  (`findReminderCandidates`, `classifyGuestForReminder`), so never a guest
  who has replied, a registration awaiting approval or declined, a removed
  guest, an archived invite or a plus-one, and nobody inside the cooldown.
  **Email only**: an SMS-only guest is left out and counted in
  `skippedOther`, whatever `sms` says (a text costs quota nobody was there
  to approve).
- **SKIPPED when due**, with `skipReason` and its words in `skipMessage`:
  `EVENT_ARCHIVED`, `EVENT_CANCELLED`, `EVENT_FINISHED`, `EVENT_NOT_OPEN`
  (a draft, or made public), `EVENT_STARTED`, `RSVP_DEADLINE_PASSED`,
  `NO_ONE_WAITING` (everyone replied), `NONE_ELIGIBLE` (guests are waiting
  but none could be reminded: cooldown, expired invitation, SMS only),
  `EVENT_EMAIL_DAILY_LIMIT` and `ERROR` (it couldn't be queued in 5 tries).
  One rule file for both ends (`reminder-schedule-rules.util.ts`): a time
  refused when scheduling is a time the worker skips.
- **Plan and limits: exactly a manual email reminder's.** No plan setting
  gates email reminders, so none gates these. Over the daily email limit
  it is refused whole, as the button is: nothing queued, no cooldown
  started, the schedule SKIPPED with `EVENT_EMAIL_DAILY_LIMIT`. It is not
  retried. Its `skipMessage` is its own, not the button's ("Choose fewer
  guests" is nothing a scheduled reminder can act on): "Not sent: today's
  email limit for this event was reached (2,000 invitation and reminder
  emails in 24 hours), so this reminder was skipped and nobody was
  emailed. You can schedule another one for tomorrow."

### Announcements

Behind `announcements`. An organiser emails their guests ("Buses leave at
18:00"): `POST /api/events/:eventId/announcements/preview` (`audience`,
optional `eventDayId`: how many will receive it, and who can't be
reached), `POST /api/events/:eventId/announcements` (`subject` up to 150
characters, `body` up to 5000, plain text, both required) and `GET` for
the history: `{ announcements, dailyLimit }`, newest first. Organiser only,
tenant-scoped and under the assignment lock (`eventService.getScoped`).

- **Who is invited.** Live (never archived) guests with a live invite who
  are **not plus-ones** (covered by their host; their token is never given
  out), whose invitation reached them (`deliveredAt`) or who registered
  themselves, never a registration awaiting approval (see "Approving
  registrations"; the cancellation email alone reaches them, without its
  note). A guest still waiting on their invitation, or on a draft,
  hasn't heard of the event, so no announcement reaches them.
- **Audiences** (`announcement-audience.util.ts`, the one place):
  `EVERYONE` (hasn't declined), `ATTENDING`, `NOT_REPLIED`,
  `NOT_ATTENDING`. Narrowed to one live day, only guests invited to that
  day count, and ATTENDING means said they'll come that day; NOT_ATTENDING
  is declined, or accepted without that day; EVERYONE is ATTENDING or
  NOT_REPLIED for it.
- **Email only**, whatever `sms` says. A guest in the audience without an
  email is counted and listed as unreachable (with their phone), never
  silently skipped. An audience with nobody to email is 422.
- **The daily limit:** 5 announcements per event in any rolling 24 hours
  (`ANNOUNCEMENTS_PER_EVENT_PER_DAY`), then 429. Counted and claimed under
  a row lock on the event, so racing sends can't pass it. The sender
  address is shared by every tenant, so one organiser flooding inboxes
  costs everyone's deliverability. The history's `dailyLimit` (`perDay`,
  `windowHours`, `sentInWindow`, `remaining`, and `nextAvailableAt` once
  none are left) is the same count the send enforces: **the frontend keeps
  no copy of the number**, it shows these.
- **A cancelled event can't send** (409, preview too); its history still
  lists.
- **History** (`Announcement`, append-only): event, kind, subject, body,
  audience, day, sent by, sent at, recipients and unreachable counted when
  the send is claimed; one `AnnouncementDelivery` per guest emailed. Each
  entry's `sentCount` and `failureCount` are both counted from those rows,
  never `recipientCount` minus failures: after a crash mid-send some
  recipients have no row, and they weren't reached.
- **Cancellation.** `POST /api/events/:id/cancel` takes an optional `note`
  (up to 1000 characters, checked before anything is cancelled). Once
  cancelled, every invited guest who hasn't declined is emailed (no day,
  no limit) and it is recorded as kind `CANCELLATION`, unless nobody was in
  the audience. Emails failing never undoes the cancel: the response is
  the event plus `guestNotification` (sent, failed, each failure, the
  unreachable guests, the record). If the email couldn't be sent at all
  (a database failure before any went), `guestNotification.error` tells the
  organiser to **contact their guests directly**, never to send an
  announcement (a cancelled event refuses them), and `failures` and
  `unreachable` list every guest who wasn't reached; if even the audience
  couldn't be loaded, the message says so and points at the guest list.

### Safety limits

Hard limits in code, for mistakes and runaway clients rather than for
pricing. They are not tier settings and a `SUPER_ADMIN` can't raise them;
each refusal carries a code (see "Machine-readable codes" under Errors).

- **Venue capacity** (`EventDay.capacity`, and the deprecated
  `Event.capacity`; `event-capacity.util.ts`): a whole number from 1 to
  100,000, or none. Anything else is 422
  `EVENT_CAPACITY_INVALID`, never a value that reaches the integer column
  and comes back a 500 (a tester's 100,000,000,000 did).
- **5,000 guests per event, plus-ones included** (`MAX_GUESTS_PER_EVENT`,
  `guest-ceiling.util.ts`). Checked after the plan's own guest limit, so a
  limited plan's refusal is still the plan's, and a plan left unlimited
  stops here. Unlike the plan's limit it counts plus-ones: it bounds the
  rows an event holds, not what was sold. Every path that makes a live
  guest goes through it: organiser add, import and restore (422
  `EVENT_GUEST_CEILING`), self-registration (FULL / PARTY_TOO_LARGE, also on
  the public view) and plus-ones named at RSVP (409 `REGISTRATION_FULL`,
  "This event is full, so there isn't room for your plus-ones", checked under
  the event's row lock, only when an answer adds plus-ones). Organiser add,
  import and restore count and write under the event's row lock
  (`guestRepository.withEventGuestLock`, the lock registration takes), so
  two at once can't both pass it, nor the plan's own limit.
- **Guest import:** at most 2,000 rows per file (`MAX_IMPORT_ROWS`), refused
  whole before any row is validated (422 `GUEST_IMPORT_TOO_MANY_ROWS`), and
  at most 5 MB (413 `GUEST_IMPORT_FILE_TOO_LARGE`). The import's write
  transaction allows 30 seconds: a full 2,000-row file took about 11 against
  the remote test database, past Prisma's 5-second default.
  A workbook's comments and notes are dropped before exceljs loads it
  (`guest-import.engine.ts`, `withoutComments`): exceljs 4.4.0 finds them
  only at the path Excel itself writes, and any other valid layout (an
  absolute Target, a comments part in a subfolder, a VML drawing by another
  name, as other spreadsheet apps write) threw "Cannot read properties of
  undefined (reading 'comments')", a 500. The import reads only the first
  sheet's first five columns, so nothing it uses is lost. The workbook is
  unpacked part by part with the bytes counted as they inflate (never the
  sizes the file declares, which a crafted file can fake) and refused as
  unreadable past 3 MB in any one part (`MAX_UNPACKED_PART_BYTES`) or
  4 MB in all (`MAX_UNPACKED_WORKBOOK_BYTES`): a few KB uploaded can
  unpack to gigabytes, and exceljs holds the whole workbook in memory. A
  real 2,000-row list unpacks to about 0.6 MB, so the caps are 5 and 6.5
  times a full import, and `MAX_IMPORT_ROWS` already caps the rows.
  Measured 2026-10-25, reading alone in a fresh process: that list about
  21 MB and 0.1 s; 2,000 rows with extra columns unpacking to 3.9 MB, just
  under the total, about 75 MB and 0.35 s. The rest of the import doesn't
  grow with columns it never reads. The template
  therefore has no cell comments: its notes are on an "Instructions" sheet
  after "Guests" (a notes row under the header would be imported as a
  guest). Measured 2026-10-25 (`tests/perf/import-timing.test.ts`, each
  case in a fresh process, remote test database): 300 rows about 6 s and
  under 60 MB above the starting memory, .xlsx or .csv; 2,000 rows about
  10 s (.xlsx, +113 MB) and 11 s (.csv, +139 MB). Reading the file is the
  small part (2,000 rows of .xlsx: about 0.2 s and 21 MB; .csv: nothing
  measurable); the rest is validating and writing. Against staging's
  512 MB that is room for one import at a time; the server's own idle
  memory on Render and several 2,000-row imports at once have not been
  measured.
- **Invitation and reminder emails: 2,000 per event in any rolling 24 hours**
  (`EVENT_EMAILS_PER_DAY`, `event-email-limit.util.ts`). A 300-guest event's
  invitations and a reminder round are 600; a 1,000-guest event still fits
  both in a day; a runaway loop stops at 2,000 instead of draining the shared
  Resend quota. Every invitation email (bulk or a single resend) and
  reminder email counts, claimed when it is queued under a row lock on the
  event (`EventEmailClaim`, append-only, one row per send with its count;
  the queue's duplicate check and the claim in one transaction), so a
  refused email still counts, racing sends can't pass it, and an email left
  out as a duplicate isn't counted. All-or-nothing: 429
  `EVENT_EMAIL_DAILY_LIMIT`, nothing queued, no reminder cooldown started,
  saying how many could still go ("This would send 3 emails, but only 2
  more can go from this event in the next 24 hours (the limit is 2,000 a
  day), so nothing was sent. Choose fewer guests, or try again later."; "1
  more", "2 more", never "2 mores", which it said until 2026-11). A
  scheduled reminder over the limit has its own words (see "Reminders").
  SMS, announcements
  (their own limit), the cancellation email and registration emails are not
  counted.

### Memory Hub download

Behind `memoryHubDownload`. `POST /api/events/:eventId/memory-hub/download`
(organiser only, tenant-scoped, under the assignment lock, the plan's Memory
Hub gate; `memory-hub-download.service.ts`) returns links to zip files of the
event's **approved, live** items in original quality: `{ itemCount,
photoCount, videoCount, expiresAt, parts: [{ part, partCount, mediaType,
itemCount, bytes, fileName, url }] }`.

- **Never through this server.** Each `url` is a signed Cloudinary
  `generate_archive` URL in `download` mode
  (`shared/cloudinary/cloudinary-archive.util.ts`): the browser fetches it,
  Cloudinary zips the originals and streams them back, nothing is stored.
- **By exact public id**, never by folder prefix (the folder holds pending
  and rejected uploads too). Only ids in this event's own folder
  (`isSignedPublicIdInFolder`). Videos only while `memoryHubVideo` is on.
- **Parts.** One archive holds one resource type, so photos and videos are
  separate parts, photos first, oldest first. A part closes at 1,000 files
  (Cloudinary's limit), 95 MB of originals (its limit is at least 100 MB) or
  a 12,000-character URL, whichever comes first. The URL is what binds:
  every id is in it, and Cloudinary refuses a request line past about 16 KB
  with a 414 (measured: a 16,336-character URL worked, 16,628 did not), so a
  part holds about 80 photos.
- **Names.** Each zip is `<event name>-photos[-part-N-of-M].zip`, the name
  reduced to letters, digits and hyphens with anything like an email
  address or a phone number removed. Inside, each file is named by its
  public id's random UUID: Cloudinary's archive API can't name files one
  by one (only the public id, or the original upload filename, which is
  whatever the guest's phone called it and is never used).
- **Links last 30 minutes.** Every fetch rebuilds the zip at Cloudinary's
  cost, so a link should die before it can be forwarded and reused, yet
  live long enough to start every part on a slow connection (Cloudinary
  checks the expiry when a download starts).
- **Rate limited per event:** 5 sets of links an hour
  (`memoryHubDownloadLimiter`), counting only successes, then 429
  `MEMORY_HUB_DOWNLOAD_RATE_LIMIT`. Nothing approved is 422
  `MEMORY_HUB_NOTHING_TO_DOWNLOAD`.

### Feedback and sharing permissions

Behind `feedback`. After an event we ask its organisers how it went and
whether e-velope may feature their company, quote them, contact them about
a case study and share photos they choose. Guests decide for their own
photos.

**Consent records.** Every permission given or withdrawn is one
`ConsentRecord` (`src/modules/consent/`), append-only (see "Soft delete"):
who (exactly one of an organiser's `userId` or the uploading guest's
`guestId`), the event, the kind (`COMPANY_NAME_LOGO`, `QUOTE`,
`CASE_STUDY_CONTACT` for the whole event; `PHOTO_ORGANISER_SELECTED` and
`PHOTO_GUEST_PUBLIC_SHARING` per photo, with its `memoryItemId`),
`GRANTED` or `WITHDRAWN`, the exact wording shown and its version, and
when. **The current state of a subject (event + kind, + photo) is its
latest record by `seq`**, `NOT_GIVEN` when it has none
(`foldConsentStates`, `consent.service.ts`); never read a single record as
the state. Only a change is recorded: re-sending what is current appends
nothing. CHECK constraints keep a guest to `PHOTO_GUEST_PUBLIC_SHARING`
only, and an organiser off it.

**All consent wording lives in `consent-wording.ts`** (`src/modules/consent/`),
one list of versions per kind; the current wording is the last. The server
stores the current text and version on each record, and sends the same
text to the frontend (the feedback GET's `wording`, guest-view's
`publicSharing.wording`), which shows it and keeps no copy. **Changing the
words means a new version appended to the list**, never an edit: old
records keep the wording they were given.

**The guest's opt-in.** `POST /api/memory-hub/guest-items` takes an optional
`allowPublicSharing`, **off unless it is exactly `true`**; true records a
`PHOTO_GUEST_PUBLIC_SHARING` grant for the new photo in the same
transaction ("Happy for this photo to be shared publicly by the organiser
and e-velope."). Photos only (a video: 422 `PUBLIC_SHARING_PHOTOS_ONLY`).
The guest changes it later through their invite token, `POST
/api/memory-hub/guest-items/:itemId/public-sharing` (`{ token,
allowPublicSharing }`, their own live photos only, anything else 404,
allowed whatever the event's state so they can always withdraw; the upload
limiters). Guest-view's `publicSharing.myItems` lists each of their pending
and approved photos with its current setting. Organiser uploads carry no
opt-in, so they are never eligible.

**Organiser feedback** (`/api/events/:eventId/feedback`, organiser only,
tenant-scoped and under the assignment lock through `getScoped`): one per
event (`EventFeedback`), saved only once the event is `COMPLETED`, editable
afterwards. `GET` returns the feedback (or null), `available`, each
event-level permission's state, the eligible photos and the current
selection, the wording of every tick and the logo limits. `PUT` takes
`score` (0–10, required on the first save), `workedBest` and `toImprove`
(up to 2000 characters, blank stored as null), `permissions` (the three
event-level kinds, true/false), `selectedPhotoIds` (the whole selection:
added photos are granted, missing ones withdrawn) and `logo` (`{ url,
publicId, bytes }` from `POST .../feedback/logo-signature`, signed into the
tenant's own `feedback-logos` folder and checked like every Cloudinary
asset; null removes it). One transaction under a row lock on the event.
**A photo newly selected must be eligible now**, or nothing is saved (422).
A `SUPER_ADMIN` can read it but not save it (403): a permission is the
company's to give. `GET /api/events` carries `feedbackGiven` on every
event (live feedback exists), read for the whole list in one query, so the
list's cards never ask one by one; it is left out while `feedback` is off.

**Eligible and shareable — one rule** (`feedback-photos.util.ts`).
Eligible (the organiser may select it): approved, not archived, a photo, a
guest's upload to the event's live album, in the event's own folder, AND
its guest's opt-in currently granted. **Shareable** (the super admin may
use it): eligible AND the organiser's selection currently granted. **Every
condition, every time it is read**: a photo rejected or archived since, or
whose guest or organiser has since withdrawn, drops out with no other step.
A selection whose guest later withdraws stands as the organiser's record
but is not shareable.

**Super admin** (`/api/admin/feedback`, `SUPER_ADMIN` only, the global 404
for everyone else): the list (event, company, dates, score, answers, logo,
each permission's status with when it was given, the wording version and,
when withdrawn, when; selected and shareable photo counts), `GET
/:eventId/shareable-photos` (each shareable photo with both consents, and
Memory Hub download-style zip links of the originals, 30 minutes) and `GET
/export` (the list as CSV; every cell an organiser typed is defused for
spreadsheets, a leading `=`, `+`, `-`, `@`, tab or CR prefixed with `'`).

**The request email** (`feedback-request.service.ts`) is **a scheduled
job** (one of two, with the archived-media retention sweep): a periodic
in-process sweep, started by `server.ts` (never
`app.ts`, so tests start no timer), every 15 minutes. From 08:00 UTC the
day after an event's last day, once it is `COMPLETED`, its organisers (the
creator and the members assigned to it, active and able to open it; none
left, the tenant's active `TENANT_ADMIN`s: `resolveEventOrganisers`,
`event-organisers.util.ts`) are emailed once. **Once is the
claim, not the timer:** a `FeedbackRequestClaim` row, unique per event, is
inserted before anything is sent, so two sweeps racing (on one server or
several) or a restart email once; a send that fails after the claim is not
retried. It catches up: a server asleep at the due time sends on its next
sweep, for events whose last day was within the last 7 days, and never for
older ones. Never for a cancelled, draft or archived event, an archived
tenant, an event with feedback already given, or with `feedback` off.

### Archived events: Memory Hub retention

**30 days after an event is archived, its Memory Hub photos and videos are
deleted from Cloudinary** (`MEDIA_RETENTION_DAYS`,
`event/event-media-retention.util.ts`; the sweep is
`media-retention/media-retention.service.ts`). **Its cover and uploaded
invitation design go with them**, and a CANVAS design's images and
rendered card, which archives that design too (since 2026-11; before, they were deleted
at once when it was archived): archiving keeps them, so a restore before
the purge brings the event back as it was; the purge requests the cover's
and design's StoredFiles made before it began, clears the event's cover
fields and archives the uploaded design, so a restore after it brings the
event back without them. Not counted in `purgedCount`, but the purge isn't
complete until they are deleted; a cover or design alone needs no
reminder (the event is purged at 30 days).
**Its guests' documents follow the photos** (since 2026-11; before, they
were deleted at once): kept for the 30 days, downloadable read-only by its
organisers (`GET /api/events/:eventId/documents` and the document link,
see "Document fields"), kept if it is restored before the purge, and
deleted by the purge, after its reminder, which names them. The other
document rules still apply (see "Storage", retention rules); whichever
comes first wins. With `storageRetention` off (or within its resume's 7
days) the purge leaves them, and the storage retention sweep requests them
once it may.
Everything else is kept: the event and every `MemoryItem` row,
marked `purgedAt` and archived, so every live-items query (the gallery,
guest-view, the download, the storage quota, the feedback photos) leaves it
out with no check of its own. Until 2026-10 archiving changed nothing in
Cloudinary and the media was kept forever.

- **The clock.** Archiving sets `Event.archivedAt`; restoring clears it.
  Only a live event can be archived, so the clock never moves while
  archived. Events archived before the column existed were given the
  migration's own time (`20261026090000_archive_media_retention`), never an
  older guess, so nothing was purged at deploy.
- **The purge** is one `EventMediaPurge` per event and archiving (unique
  `(eventId, archivedAt)`), inserted under the event's row lock while it is
  still archived and due, so it is claimed once however many sweeps race on
  however many servers, and a restore lands either before it (cancelled) or
  after (the event comes back without its media). Working on it takes a
  lease (a conditional write, 10 minutes), so one sweep at a time. Every
  item of the hub that existed when the purge began, whatever its status,
  is claimed in batches of 100: marked purged (and archived) with its file
  requested, in one transaction, each id first checked against the event's
  own Memory Hub folder (`isSignedPublicIdInFolder`; one outside it is
  hidden and its record closed, never sent). The storage worker deletes the
  files (one by one, with `invalidate`), at once and then on its schedule,
  retrying a refusal with backoff. The purge is complete when every one of
  its files is deleted; until then each sweep records what is left
  (`failedCount`, `lastError`: the worker's reason) and asks again for any
  due. `purgedCount` counts items (and documents) claimed. A purge that has
  begun always finishes, a restore included, and never touches an item
  uploaded after it began. A purged item can't be restored (409
  `MEMORY_ITEM_DELETED`).
- **The reminder.** 7 days before (`MEDIA_PURGE_REMINDER_DAYS_BEFORE`), the
  event's organisers (`resolveEventOrganisers`, as the feedback request)
  get one email (see "Email"), claimed once per event and archiving
  (`MediaPurgeReminderClaim`) before it is sent. Not for a restored event,
  one whose purge has already begun, or one with nothing to download (no
  live approved item and, while `storageRetention` is on, no kept answered
  document). It says what goes: photos, documents, or both (see "Email").
  **A purge never runs until its reminder went at least
  7 days earlier** (`mediaPurgeDueAt(archivedAt, remindedAt)`, the later of
  archivedAt + 30 days and remindedAt + 7 days): a late reminder (the sweep
  down, or `archiveMediaPurge` off past the 30 days) goes on the next sweep,
  however late, with the date a week on, and the purge waits for that date.
  The claim records the sweep's own time as `claimedAt`, the time the
  email's date was worked out from. Only an event with nothing to download
  needs no reminder, and is purged at 30 days.
- **The sweep** runs every 15 minutes, in-process, started by `server.ts`
  only (two minutes after startup, after the feedback request's first): the
  reminders due, then the purges due, then every unfinished purge no other
  sweep holds. One event failing never stops the others.
- **Organisers can read an archived event, never write to it.** `GET
  /api/events?archived=true` lists the caller's archived events (scope and
  assignment lock as ever); `GET /api/events/:id`, the Memory Hub's detail,
  its items and its download open an archived event, so its organisers can
  keep the photos, and the document list and link (see "Document fields")
  so they can keep the guests' documents. Every other route, and every
  write, is still the 404.
  Restoring stays a super admin action (`POST /api/events/:id/reactivate`),
  held to the plan's active-event limit (403 `EVENT_LIMIT_REACHED`; an event
  that has held an Event Pass doesn't count, as at creation).
- **The countdown.** Every event in the lists (`GET /api/events`, with or
  without `archived`, and the super admin's `/api/tenants/:id/events`) and
  every event view (`GET /api/events/:id` and every response built on it)
  carries `archivedAt` (null while live), `mediaPurgeAt` (while archived:
  when the media is or was deleted: the purge's own start once begun; else
  `archivedAt` + 30 days, or a week after a late reminder; with a reminder
  overdue but not yet sent, a week from now, the earliest it can be; null
  while live, and while `archiveMediaPurge` is off unless a purge had
  begun) and `mediaPurgedAt` (when its
  media was last deleted completely, kept after a restore; null if never)
  (`withMediaRetention`). The frontend shows these and keeps no copy of the
  30 days.
- **A super admin can purge now:** `POST
  /api/admin/events/:eventId/media-purge`, `SUPER_ADMIN` only, the global
  404 for everyone else (`requireSuperAdminHidden`). The same claim and run
  as the sweep, recorded with who asked (`requestedBy`) and when
  (`startedAt`, `reason: SUPER_ADMIN`); it answers with the purge
  (`eventId`, `reason`, `requestedBy`, `startedAt`, `completedAt`,
  `purgedCount`, `failedCount`). A live event is 409 `EVENT_NOT_ARCHIVED`;
  a purge already begun for this archiving is 409
  `MEDIA_PURGE_ALREADY_STARTED`.
- **Private to guests at once.** From the moment it is archived (not 30
  days later), an event's album is closed to everyone but its organisers:
  the share link answers exactly as an unknown one (404, "This link isn't
  active."), guest-view is `{ available: false }` like every other blocked
  state, and a guest upload signature or save is 404 "This photo album isn't
  available." An upload signed before the archive and saved after has its
  file removed (only if it is in this event's folder). None of these says
  why. The guest's public-sharing toggle still works, so a guest can always
  withdraw. Restoring the event opens the album again (without its media,
  once purged).
- **The guest's invitation closes too.** `GET /api/rsvp/validate/:token`
  for an archived event is 410 "This event is no longer available." (one
  neutral line, nothing about the event), and `POST /api/rsvp/submit` and
  the ticket quote are the same 410 before anything is read or written;
  the Program tab (`POST /api/rsvp/program`) is `{ available: false }`.
  Until 2026-10 an archived event's invitation showed in full and still
  took RSVP changes. Restoring opens it again.
- **Behind `archiveMediaPurge`** (on unless switched off; see "Feature
  flags"): off, nothing is reminded or deleted. Archiving still records
  `archivedAt`, so the clock keeps running, but the purge still waits for
  its reminder: **switched back on, an event archived more than 30 days
  earlier is reminded on the next sweep and purged a week after it**,
  never at once.

### Check-in

Recorded **per event day**, never as one "arrived" flag on the guest: someone
invited to both days of a wedding can be there on Saturday and absent on
Sunday (`CheckIn`, one row per invite + day). It is not `Attendance` — that
is the guest's RSVP answer, and a guest editing their RSVP must never touch
who has been checked in.

The day list shows **everyone invited to that day**, RSVP status per row, so
walk-ins and non-responders can be found, checked in and undone; "expected"
in the counts is only those who said **yes** to that day. Plus-ones are
listed and checked in like anyone else (they have an `Invite`). A
registration awaiting approval isn't listed or found, by guest or by QR
(see "Approving registrations"). Check-in and
undo are **idempotent**, and refused only on a draft or cancelled event — a
completed event still accepts corrections. Done by a Tenant Admin or Event
Admin; there is no door-staff role.

**QR check-in** (behind `qrCheckIn`; `src/modules/check-in-pass/`). Each
accepted guest and each of their plus-ones gets a **check-in pass** per day
they said yes to that has a venue (`CheckInPass`; an online day has no
door, so none). A pass is **only a credential**: whether someone is checked
in is still the `CheckIn` row above, and a scan writes it through the same
code as the list (`checkInService.recordArrival`), so the two always agree
and the list's undo removes either.
- **The code is a signed string, never a URL**: `EV1.<passId>.<signature>`,
  HMAC-SHA256 with `CHECKIN_QR_SECRET` of the prefix, kind and pass id,
  compared in constant time (`check-in-pass-token.util.ts`). The prefix is
  the version and kind: `EV1` an RSVP pass, `EVT1` a ticket (ticket sales
  Round B: `EVT1.<issuedTicketId>.<signature>`). The payload is
  never stored, only rebuilt from the id, so the database alone can't make
  one. A deployed server refuses to start without the secret
  (`assertCheckInQrSecretConfigured`, in `server.ts`); each environment has
  its own. Never log a payload; Sentry masks one (`[checkin-code]`).
- **Tickets** (ticket sales Round B): a ticket's QR is its `IssuedTicket`,
  never a `CheckInPass` row, valid once on each venue day its type admits.
  Its check-in is one `TicketCheckIn` per ticket per day, written by the
  scan and by the guest list alike (`check-in/ticket-check-in.ts`'s
  `recordTicketArrival`), and undone by `DELETE
  /api/events/:eventId/check-in/days/:dayId/tickets/:ticketId`. The day's
  door list (`GET …/check-in/days/:dayId`, EG-80: a page at a time,
  `?search=&status=all|in|out&list=guests|tickets&limit=&guestsAfter=&ticketsAfter=`,
  at most and by default 5,000 of each, `paging: { limit, guestsNext,
  ticketsNext }` null on the last page; 400 `CHECK_IN_PAGE_INVALID`) carries
  `tickets: [{ ticketId,
  ticketNumber, buyerName, typeName, label, checkedIn, checkedInAt }]`,
  sorted by buyer name, then order (oldest first), then each ticket's
  position in its order (`indexInOrder`), so a buyer's tickets read 1, 2, 3
  (never by the random ticket number), and
  `ticketCounts: { valid, arrived }` beside the guests (always the whole
  day's, whatever the page); `POST
  …/check-in/days/:dayId { ticketId }` checks one in (`CheckInResult` then
  has `ticket`, and `guest` null; 422 `TICKET_CANCELLED` or
  `TICKET_WRONG_DAY`). A scan's `person` for a ticket: `guestId` null, the
  buyer's name, `detail` "Ticket 2 of 3 · General", `ticketId`,
  `ticketNumber` (all three null for a guest). A ticket cancelled, refunded
  or charged back is RED `TICKET_CANCELLED` ("This ticket has been
  cancelled."); another day, or an online one, `WRONG_DAY` naming its days.
  The RSVP reconcile only ever revokes RSVP passes. A paid public event
  issues no RSVP passes, and an old one found there is revoked at its scan.
- **The scanner's numbers** (EG-80, Round 3c): `GET
  /api/events/:eventId/check-in/days/:dayId/counts` → `{ arrived, expected,
  walkIns }`, guests and tickets together, for whoever may open the door list
  (asked on every request, never kept). `arrived` is everyone who is in,
  walk-ins included; `walkIns` how many of them are guests who hadn't said
  yes; `expected` those who said yes or hold a valid ticket, from the day's
  counters when it has them (`EventDayTicketCount`). The scanner asks after
  each green. A server counts a day at most once a second and everyone asking
  shares it (`check-in/door-counts.ts`): whoever asks after a check-in waits
  for the next count, so the answer always has their own scan in it. At a
  quiet door that is at once, at a busy one up to a second. A cancelled
  ticket, a new reply, or a scan another server recorded shows within a
  second.
- **One active pass per person per day**, by a partial unique index; a pass
  is never edited except to REVOKED (`revokedAt`, `revokeReason`) and never
  deleted. Who a pass admits is decided in one place,
  `check-in-pass-kinds.ts`, for issuing and scanning alike.
- **Issuing** reconciles the whole party (the guest and their plus-ones)
  under a lock on the guest's row: after RSVP submit, registration,
  approving or declining one, and removing or restoring a guest or an
  invite; and lazily when the guest's page asks
  (`POST /api/rsvp/passes { token }`, refused exactly as the invitation is),
  which is how guests who accepted earlier get theirs. **The page reads
  before it writes**: it compares the active passes with the RSVP as it is
  (people, days with a venue, approval and removal, the plan setting) and
  takes the lock only when something is missing or out of date, re-reading
  under it; an unchanged load writes nothing. Every other trigger above
  reconciles at once. Inside the lock the party is read as flat queries,
  never a nested `select`/`include`: inside an interactive transaction
  Prisma loads relations in parallel on its one connection, which pg
  deprecates (see Known gaps). A pass still wanted
  keeps its code; anything else is revoked (a decline, other days, a
  replaced plus-one: plus-ones are new rows on each RSVP edit, so their
  codes change). Removed, archived, pending or declined guests, cancelled
  and draft events have none. The reconcile never fails the write it
  follows; **a scan re-checks the pass against the RSVP** anyway, and
  revokes one found out of date.
- **Scanning** (`POST /api/events/:eventId/check-in/scan { eventDayId,
  payload }`, organisers and their assigned members, 900 per 5 minutes per
  user) always answers 200 with GREEN (checked in), AMBER (already, with
  the time in South African time and who) or RED with a reason: `INVALID`,
  `INVITATION_LINK` (the guest showed their invitation's QR, its link:
  <FRONTEND_BASE_URL>/rsvp?token=… or a text's /r/<code>, on any
  e-velope.co.za host, with or without a scheme; recognised by shape only,
  never looked up, so a real, another event's and a made-up token answer
  identically and nobody is checked in or named; `invitation-link.util.ts`),
  `REVOKED` ("This code is no longer valid.": nobody holds a pass for that
  person and day now), `REPLACED` ("This code has been replaced. …": the
  same person holds a newer one: the guest's own pass for that day, or for
  a plus-one their own row's, or else the party bringing at least as many
  plus-ones that day as were replaced together with this one, since a
  plus-one is a new row on each RSVP edit; neither names anyone),
  `WRONG_EVENT` (naming nothing about the other event),
  `WRONG_DAY` (naming the code's day), `EVENT_CANCELLED`, `NOT_ALLOWED`
  (any event the scanner can't see, the same as one that doesn't exist).
  Never the guest's email, phone or answers. `table` is null until there
  is a seating plan.
- **An event selling tickets** (a paid public event, while `ticketing` is
  on) issues no RSVP passes: the ticket will be the pass (ticket sales Round
  B), and passes issued before sales were switched on are revoked on the
  next reconcile (`NO_LONGER_VALID`). A paid private event from before
  2026-11 keeps them.
- **Plan setting `qrCheckInEnabled`**, on for every tier and custom tier.
  Off for an event's plan: no pass is issued or shown, and a scan is 403
  `QR_CHECK_IN_UNAVAILABLE`. The guest-list check-in never depends on it.

### Sign-up: the organisation address

The organisation's address (`Tenant.slug`, unique across every tenant,
archived ones included) is **optional at sign-up** (`POST
/api/auth/register`: `{ username, tenantName, tenantSlug? }`). The form
fills it from the organisation's name but no longer presents it as a
required field (`src/modules/auth/tenant-slug.util.ts`):

- **Blank, missing or `null`**: made from `tenantName`: accents dropped,
  lowercased, every run of other characters one hyphen, none at either end,
  at most 60 characters. A name with no letters or digits gives
  `organisation`.
- **Typed**: trimmed and lowercased, then it must already be valid
  (lowercase letters, digits and single hyphens, at most 60 characters), or
  it is 422 `TENANT_SLUG_INVALID`. A typed address is never rewritten into
  something the person didn't type.
- **Taken** (typed or made): never refused. The next free one is used
  instead, `name-2`, `name-3`, ..., shortening the base so the suffix fits
  in 60. Two sign-ups racing for the same address: the loser looks again
  (up to three times) instead of getting an error.

`tenantName` is required and must not be blank (400). The response's
`tenant.slug` is the address actually given.

### Team roles and invitations

Behind the `teamMembers` flag. A tenant has two kinds of member:

- **`TENANT_ADMIN`** manages the team, billing and every event. Never
  locked by assignments: a promotion to it clears the user's assignments
  in the same transaction (a later demotion starts unlocked, never with
  stale ones), and assignments for one are 422.
- **`EVENT_ADMIN`** (a team member) works on events, subject to the
  assignment lock (see Tenant scoping).

**A tenant always keeps one active `TENANT_ADMIN`.** Demoting or
suspending the last one is 409, whoever asks (a `SUPER_ADMIN` too),
checked inside a transaction that holds a row lock on the tenant
(`user.repository.ts`'s `withTenantTeamLock`), so two admins demoting or
suspending each other at once can't both succeed. **Nobody can suspend
themselves** (403), or change their own role (403, as before).

Team management is the existing `/api/users` router, extended:
`GET /api/users` for a `TENANT_ADMIN` lists every member of the tenant,
suspended ones included (where else would they be reactivated?), each
with `status` (`ACTIVE`/`SUSPENDED`) and `assignments`;
`PUT /api/users/:id` writes only `username` and `role` (it used to spread
the body into Prisma); a `TENANT_ADMIN` may now suspend and reactivate
their own members (`POST /:id/suspend`, `/:id/reactivate`); assignments
are `PUT /api/users/:id/assignments` (the whole list). Suspending revokes
every device token, as before. With `vendors` off, creating an
`EVENT_VENDOR` or **changing** someone to one is 422.

**Invitations** (`TeamInvite`, `/api/users/invites`, `TENANT_ADMIN` only):
an email, a role (`TENANT_ADMIN` or `EVENT_ADMIN`) and, for an
`EVENT_ADMIN`, optional event assignments. The token is 256 random bits
in the emailed link only; the row keeps its SHA-256 hash, like a device
token, and it is never logged. Valid 7 days, single use, at most one open
invite per tenant and email (a partial unique index). Resending mints a
new token and expiry (the old link stops working); revoking sets
`revokedAt`. Acceptance: the frontend's `/join` page reads the invite
(`POST /api/team-invites/lookup`: email, company name, role, expiry),
creates the Firebase account for that email, locked, and calls `POST
/api/team-invites/accept` with the new account's Firebase ID token, the
invite token and a name. The backend checks the Firebase email matches,
then in one transaction claims the invite, creates the `User` in the
inviting tenant with the invited role, and creates the assignments that
still name live events. The device code step follows on first sign-in.
Users belong to one tenant: an address that already has an account can't
be invited or accept (409 `USER_EMAIL_TAKEN`). An `EVENT_ADMIN` invite all
of whose events have been archived since is refused (422) rather than
accepted unlocked. Create and resend are limited per admin; lookup and
accept per token hash and per IP (failures only).

### Invitation designs

An event has at most one active `InvitationDesign` (a partial unique
index in its migration, since Prisma can't express one): an **UPLOAD** (an
image in the event's own Cloudinary folder) or a **CANVAS** design (the
organiser's own, made in the editor; below). Switching kind rewrites the
same row; a CHECK constraint keeps each kind's columns and nothing else
(`20261126090000_canvas_designs`). Guests get it as `design` on
`GET /api/rsvp/validate` and **nowhere else** (the public event view has
never sent it), through the explicit projection in
`invitation-design-guest.util.ts`.

**CANVAS is the design system** (EG-64): the editor, its starter designs and
its card. It is the only one: the old template engine (kind TEMPLATE,
frontend-drawn templates with the organiser's overrides) was removed from
the code in 2026-11. An UPLOAD is the organiser's own finished image, not a
design system.

**The retired kind, until the clean-up migration.** The database still has
the TEMPLATE enum value and its columns (`templateId`, `templateVersion`,
`overrides`), and `dragDropBuilder` on `SubscriptionTierConfig` and
`CustomTier`, until the clean-up migration drops them (branch
`chore/design-cleanup-migration`, deployed after the code, once
`scripts/sql/design-cleanup-check.sql` has been run on each environment).
Until then no code reads them, and:
- **saving kind TEMPLATE is 422 `DESIGN_KIND_RETIRED`**, on every plan;
- **a stored TEMPLATE row is no design**: every read of an event's design
  matches `ACTIVE_DESIGN` (`design-kinds.ts`: UPLOAD and CANVAS only), so
  guests get `design: null`, the organiser's GET shows nothing, duplication
  doesn't copy it, emails and link previews go without it, and a save
  archives it and writes a new row.

**The security allowlist is one file**, `design-allowlist.json` (see
"Invitation designs: the allowlist file"). **Any change to what a design
may contain (an element, a key, an attribute, a style property, a font, a
cap, a value's shape) starts there**, backend first, then the frontend's
copy, in the same piece of work. The frontend's editor
(`design-editor/engine/design-rules.ts`) and guest page cleaner
(`shared/design-svg/guest-design-svg.ts`) build their rules from that copy,
so changing the copy changes both; one copy missed means the editor saves
what the server refuses, or the guest page strips what the server kept.

**On a CANVAS invitation, the guest portal takes the seal's colour**
(frontend `features/public/rsvp/guest-theme/guest-theme.ts`). Everything on
the guest's page that would be the brand blue is drawn in shades of
`sealColor` instead, worked out to stay readable (WCAG 2.2): **text 4.5:1**,
**fills and borders 3:1** against what they sit on, with the ink on a fill
at 4.5:1. A seal colour that can't carry the page (too light, or with no
colour left once darkened to 4.5:1) falls back to **`envelopeColor`** by the
same test, then to **the brand blue** (no override at all). An UPLOAD, no
design, or designs switched off: the brand blue. **e-velope's own brand
marks keep their colours** (`--eg-brand-*` is never overridden). **The
public event page stays brand blue**: it never receives the design (see
above).

### Invitation designs: CANVAS (the editor)

The organiser designs freely in the browser (Fabric.js 7.4, in a 4:5
1080 × 1350 or 9:16 1080 × 1920 card). A save sends three things: the
**design document** (Fabric's JSON, the organiser's only), an **SVG** of
the card (what guests see, cleaned here) and a **rendered card** (PNG or
WebP, for email and share previews, uploaded first). Module
`src/modules/invitation-design/` (`canvas-*.ts`).

**The plan setting `invitationDesignsEnabled`** (`SubscriptionTierConfig`
and `CustomTier`; Elevate on, Free, Spark and Celebrate off, custom tiers off
unless a super admin switches it on; off on a tier with no row), read
from the EVENT's plan (`resolveEventPlan`), so a Large Event Pass
(Elevate's settings) has it and a Small or Standard one (Celebrate's)
doesn't; a granted event that includes designs has it (see "Custom tiers"),
and so does every event of **the internal e-velope organisation** (templates),
whatever that organisation's plan, so the super admin can always design a
template. The super admin switches it per standard tier
(`PUT /api/subscription-tiers/:tier`) and per custom tier
(`PUT /api/admin/custom-tiers/:id`), audit-logged like every setting; the
gate reads only the setting, never a tier's name. Saving a CANVAS design and signing its uploads need it: without
it, **403 `INVITATION_DESIGNS_NOT_ON_PLAN`** (a plan refusal, like every
tier refusal; see "Errors"), worded by
`tierRefusalMessage` ("The Free plan doesn't include invitation designs.
Upgrade your plan to design your own invitation."; a custom tier's name
with the contact wording; the free-trial wording while `payments` is off).
**Reading and resetting never need it.** After a downgrade the saved
design stays: guests keep seeing it, the organiser's GET shows it with
`editable: false` and that message as `notEditableReason`, saving is
refused and resetting to default works. An UPLOAD isn't gated.

**The document** (`canvas-document-validation.util.ts`) is an allowlist
over Fabric's own `toObject` output: `{ version, objects, background?,
backgroundImage? }`, objects of type `Textbox` (text), `Image`, `Rect`,
`Circle`, `Line`, `Path` (icons and illustrations), and `Group` only with
`egRole: 'rsvpButton'` (the RSVP button: shapes, an icon among them, and
one label; at most one). Every key Fabric writes is
listed with a fixed type and range, the ones the editor doesn't use pinned
to Fabric's harmless default (`shadow: null`, `filters: []`, empty `styles`,
`globalCompositeOperation: 'source-over'`, no text `path` or `clipPath`), plus the
editor's `egId`, `egLabel`, `egSource`. Anything else, an unknown key
anywhere included, is a 422 naming it, never dropped (the document is
stored as sent). Colours `#RRGGBB` only (Fabric's untouched default fill
`rgb(0,0,0)` is accepted on an image, line or group, which never paint
it); fonts only the ten below; text drawn at least **36 units** (12px on a
360px card: `fontSize` times its scale and its group's); images only by URL,
and only this event's own DESIGN_ASSET files in our Cloudinary account
(`<env>/t/<tenant>/e/<event>/design-asset/<uuid>`, no transformation or
query). **Limits** (the allowlist file's `caps`): 100 elements (the
button's parts and a background image count), 10 images, 200 KB
serialised. The element types, their keys and each key's rule are the
file's `document` section. Contrast is the editor's job (it
warns); the server doesn't check it. `hasRsvpButton` is worked out from
the document, never sent.

**Paths** (`canvas-path.util.ts`, one rule for the document and the SVG).
A `Path` has the common keys and its drawing, `path`, in Fabric's form:
`[["M", 20, 0], ["C", 31, 0, 40, 9, 40, 20], ["Z"]]`, one command per
segment, each only a standard command, either case (M, L, T with 2
numbers; H, V with 1; C with 6; S, Q with 4; A with 7; Z with none) and
exactly its finite numbers; nothing else (422 `DESIGN_PATH_INVALID`, also
for a Path with no `path`). Each path's drawing is at most **20 KB**
serialised (422 `DESIGN_PATH_TOO_LARGE`), and every path counts towards the
100 elements. Fill and stroke are hex only, as for every shape. In the
SVG, a `d` is kept only on a `<path>`, only when it is commands and
numbers (spaces and commas between them) starting with a command, at most
20 KB: anything else, `url()`, `javascript:` or any other text included,
is stripped and logged as `attribute:d`.

**The SVG is untrusted and cleaned before it is stored**
(`canvas-svg-sanitiser.util.ts`): DOMPurify on jsdom, as an allowlist,
parsed with the HTML parser (the one the guest page inlines it with; a
DOCTYPE's entities are never expanded), only the single root `<svg>` kept.
What it keeps is the allowlist file's `svg` section. Elements: svg, g, defs, clipPath, linearGradient, radialGradient, stop,
rect, circle, ellipse, line, polyline, polygon, path, text, tspan, image;
a removed element goes with its content. Never: script, style,
foreignObject, use, a, iframe, animation elements, filters, patterns,
masks, any `on*` handler, javascript: or data: URLs, any external
reference. Every kept attribute value is checked: `url()` only as
`url(#id)` within the SVG, transforms only as numbers, a path's `d` only
path commands and numbers (above), `style` only known
paint and text properties with the same values, `font-family` only one of
the ten (no `@font-face`, no font URLs), `href`/`xlink:href` only on an
`<image>` and only one of the document's own image URLs, and
`data-evelope-action="rsvp"` only on a `<g>` (the RSVP button's, exactly
once when the document has a button, never otherwise; the guest page turns
it into the real RSVP link). Stripping is not a refusal: the cleaned SVG is
stored and the KINDS stripped are logged (`element:script`,
`attribute:on*`, `style:fill`), never the content. Refused (422): not one
`<svg>`, a viewBox other than the format's (`0 0 1080 1350` or
`0 0 1080 1920`), over **300 KB** cleaned (1 MB as sent), or an RSVP
marker that doesn't match the document.

**The rendered card** (DESIGN_RENDER) is an upload made before the save,
checked with Cloudinary's own figures (an `explicit` call at save): PNG or
WebP, exactly 1080 wide and the format's height (422
`DESIGN_RENDER_INVALID`), at most 5 MB (422 `DESIGN_RENDER_TOO_LARGE`,
requested for deletion). Sent back unchanged, it isn't measured again.
**Images** (DESIGN_ASSET) are uploads too, at most 10 MB, WebP, JPG or PNG
(the browser shrinks them to 1600px WebP first), kept 7 days unsaved
(see "Storage"; the frontend explains `UPLOAD_NOT_FOUND` when one has
gone). Both go through
`acceptUpload` like every upload (422 `UPLOAD_NOT_FOUND` for one that
isn't this event's), are attached in the save's transaction under the
event's write lock, and what the design stops using is requested for
deletion in it (see "Storage").

**Fonts: the self-hosted ten** (all SIL Open Font License), Fraunces,
Inter, Poppins, Playfair Display, Cormorant Garamond, Montserrat, Lora, DM
Serif Display, Great Vibes, Dancing Script: the allowlist file's `fonts`
(read as `CANVAS_FONT_ALLOWLIST`, `canvas-design.constants.ts`). They are
the only fonts a design may use. Every entry is spelled as Google Fonts
spells it; removing one breaks re-saving every design that uses it.

The routes (behind `invitationDesigns`, `requireEventAdmin`, tenant-scoped):

```
GET    /api/events/:eventId/invitation-design
       → 200 { data: null | <the design row> & { pngUrl, editable, notEditableReason } }
         (the document included; pngUrl and notEditableReason null when not CANVAS)
PUT    /api/events/:eventId/invitation-design
       { kind: 'CANVAS', format: '4:5' | '9:16', document, documentVersion (whole, ≥ 1),
         svg, pngPublicId, envelopeColor: '#RRGGBB', sealColor: '#RRGGBB', altText (1–300) }
       or { kind: 'UPLOAD', imageUrl, cloudinaryPublicId, width, height, altText? }
       → 200 the same shape as GET
       { kind: 'TEMPLATE', ... } → 422 DESIGN_KIND_RETIRED (any plan); another kind → 422
DELETE /api/events/:eventId/invitation-design     → 200 { data: null }   (reset to default: archived, any plan)
POST   /api/events/:eventId/invitation-design/canvas-upload-signature
       { purpose: 'ASSET' | 'RENDER' } → 200 the usual upload signature (60 / 5 min per user)
```

Guests get, for a CANVAS design, exactly `{ kind: 'CANVAS', format, svg,
pngUrl, altText, envelopeColor, sealColor, hasRsvpButton }`: never the
document (the guest read doesn't even load it). A cancelled event's
design can't be saved or reset (409), as before.

### Invitation designs: starter designs

Organisers don't face a blank canvas: the super admin makes **starter
designs** in the same editor and publishes them (module
`src/modules/invitation-starter/`, `InvitationStarter`,
`20261127090000_invitation_starters`). An organiser picks one and gets
**their own copy**, fully editable: nothing is locked, and the starter is
never referenced by a design, so editing, retiring or deleting a starter
never touches a design made from it.

**A starter is a CANVAS design without an event**: name (1–60 characters),
a category (WEDDING, BIRTHDAY, KIDS_PARTY, GRADUATION, BABY_SHOWER,
CORPORATE, NETWORKING, RELIGIOUS, YEAR_END, OTHER), a format, and the
design columns a CANVAS design has (document, documentVersion, cleaned
SVG, `hasRsvpButton`, its preview, envelope and seal colours, alt text),
`sortOrder`, `publishedAt`, `createdById`/`updatedById`. **Statuses:**
DRAFT (made by create, unfinished allowed), PUBLISHED (organisers see it),
RETIRED (out of the pickers, kept). Publish: DRAFT → PUBLISHED, sets
`publishedAt` (never cleared). Unpublish: PUBLISHED or RETIRED → DRAFT.
Retire: DRAFT or PUBLISHED → RETIRED. Another move is 409
`INVITATION_STARTER_STATUS_CONFLICT`.

**Checked by Round 1's own code, unforked**: the document validator
(`assertValidCanvasDocument`), the SVG cleaner and the rendered-card checks
(`canvas-render.util.ts`). The only difference is **where its images may
come from**: the validator takes the owner's asset folder
(`CanvasImageContext`), a design's event folder (`designImageContext`) or
the starter's own (`<env>/platform/starters/<starterId>/asset`). So a
starter can use only its own images (never another starter's or an
event's), and an event's design can never use a starter's. **Publishing**
needs the design, the preview, both colours and the alt text (422
`INVITATION_STARTER_INCOMPLETE` naming what's missing) and checks the
design again as saved: the document passes, the stored SVG cleans with
nothing to strip, and every image and the preview are the starter's saved
files.

**Its files are the platform's**: StoredFile kinds STARTER_ASSET (an image,
10 MB, WebP, JPG or PNG) and STARTER_RENDER (the preview: PNG or WebP,
1080 × the format's height, 5 MB), signed through `signUpload` and saved
through `acceptUpload` like every upload, with `starterId` set, no event,
and the **internal e-velope organisation** as their tenant (StoredFile needs
one; `tenantRepository.findInternal()`, the organisation that holds event
templates). A new kind for the preview, not DESIGN_RENDER: a DESIGN_RENDER is
an event's (signing, event deletion, the purge and duplication all find it
by its event). An unsaved STARTER_ASSET gets the design images' 7 days. A
save releases what the design stops using (as for a design). **Retiring
keeps every file** (its preview still shows in the super admin's list).
**Deleting** is only for a starter never published (409
`INVITATION_STARTER_WAS_PUBLISHED` otherwise: retire it, so the audit trail
stays); its files go with it.

**Picking a starter** copies each of its images into a **new DESIGN_ASSET
file of the organiser's event** (`storedFileService.copyFile`, the event
named on the row at once, uploaded by the organiser, unsaved: the 7-day
window, then the event's own rules once saved) and returns its document
with every image URL now the copy's. **Nothing is saved**: the organiser
edits it and saves through the CANVAS save, which checks the copy like any
design. A draft, retired or unknown starter is 404
`INVITATION_STARTER_NOT_FOUND`; one whose image is gone, 409
`INVITATION_STARTER_UNAVAILABLE` (the copies made so far released).

```
Super admin (global 404 for anyone else; every change audit-logged, INVITATION_STARTER_*):
GET    /api/admin/invitation-starters[?status&category&format]   → [StarterSummary]  (by sortOrder; 400 for an unknown filter)
GET    /api/admin/invitation-starters/:id                        → StarterSummary & { document, documentVersion, svgMarkup, previewPublicId }
POST   /api/admin/invitation-starters   { name, category, format, envelopeColor?, sealColor?, altText? }  → 201 the same   (a DRAFT, last in order)
PUT    /api/admin/invitation-starters/:id
       { name?, category?, envelopeColor?, sealColor?, altText?,
         document, documentVersion, svg, previewPublicId, format? }   (the design whole or not at all; format only with it)
POST   /api/admin/invitation-starters/:id/publish | /unpublish | /retire   → the starter
DELETE /api/admin/invitation-starters/:id                        → { data: null }    (never published only)
PUT    /api/admin/invitation-starters/order   { starterIds: every starter, once, in order }  → [StarterSummary]
POST   /api/admin/invitation-starters/:id/upload-signature   { purpose: 'ASSET' | 'PREVIEW' }  → the usual signature (60 / 5 min)
StarterSummary = { id, name, category, format, status, sortOrder, publishedAt, previewUrl, envelopeColor,
  sealColor, altText, hasDesign, hasRsvpButton, createdById, updatedById, createdAt, updatedAt }

Organisers (behind invitationDesigns; event admins):
GET  /api/invitation-starters[?category&format]   → [{ id, name, category, format, previewUrl, envelopeColor, sealColor }]
     published only, by sortOrder; EVERY plan (the frontend shows them locked without invitationDesignsEnabled)
POST /api/events/:eventId/invitation-design/from-starter   { starterId }
     → { starterId, name, format, document, documentVersion, envelopeColor, sealColor, altText }
     needs the plan setting (403 INVITATION_DESIGNS_NOT_ON_PLAN); 20 / 5 min per user; saves nothing
```

**Moving starters between environments: the export bundle** (the frontend's
`features/admin/starters/starter-bundle.ts`). A starter travels as one JSON
file with everything the design needs and nothing about where it came from:

```
{ "kind": "e-velope-starter", "bundleVersion": 1,
  "name", "category", "format", "documentVersion",
  "document": { Fabric's document, each Image's src "bundle-image:<place>" },
  "envelopeColor", "sealColor", "altText",
  "images": { "<place>": "data:image/webp|png|jpeg;base64,..." } }
```

- **No ids** (the starter's, its people's or its elements') **and no URLs**
  (storage or environment). Each image travels as its bytes, a data URL keyed
  by its place in the document (`objects.<n>`, from 0, or `backgroundImage`).
  Any other key is refused.
- **Import creates a DRAFT and never publishes.** The super admin checks it
  in the editor and publishes it through the ordinary publish (and its
  checks). The images are uploaded as the new starter's own STARTER_ASSET
  files through the ordinary signed uploads, and the preview is rendered
  again, so the backend sees an import as any super admin save.
- **The bundles live in the frontend repo's `design/starters/`** (one
  `.json` per starter beside its preview `.png`, and a README), and are
  **imported per environment by the super admin** (dev, staging and
  production each hold their own starters; nothing copies them between
  databases).
- The editor's tests render with `canvas`, so the frontend's `package.json`
  approves **`canvas@3.2.3`'s install script in `allowScripts`**. A new
  `canvas` version needs its entry updated, or its install script won't run
  and the editor's tests fail.

### Link previews and share links

**When an e-velope link is pasted into WhatsApp, iMessage, Google Messages or
social media, the app fetches the page behind it** and shows its image and
title. Preview tools read only what the link's own host returns and run no
script. The frontend is a single-page app on Firebase Hosting (every path
rewritten to `index.csr.html`, only the marketing pages prerendered, no
functions), so a link there can only show the site's default preview. So
**share links are served by this server on a share host**
(`SHARE_BASE_URL`), which answers each one with the event's preview and
sends the person on to the frontend (module `src/modules/share-preview/`).

**`SHARE_BASE_URL`** (`shared/utils/share-url.util.ts`, its only reader):
the share host's origin, e.g. `https://go.e-velope.co.za`. Unset or blank:
every link is today's frontend link, unchanged. Set to anything but an
origin (a path, query, credentials, not http(s)) stops the app at load
(`assertShareUrlConfigValid`, `app.ts`). Each environment has its own:

| Environment | `SHARE_BASE_URL` | Its Render service |
|---|---|---|
| Production | `https://go.e-velope.co.za` | the production API |
| Staging | `https://staging.go.e-velope.co.za` | the staging API |
| Dev | `https://dev.go.e-velope.co.za` | the dev API |

**Which links use it** (every share link the backend builds):

| Link | With `SHARE_BASE_URL` | Without (today) |
|---|---|---|
| A text's short link (invitations, reminders) | `<share>/r/<code>` | `<frontend>/r/<code>` |
| A public event's link (`GET /api/events/:id/share-link`, `POST …/regenerate`) | `<share>/e/<shareToken>` | `<frontend>/register?token=<shareToken>` |
| A vendor's public page (`GET /api/vendors/:id/page`'s `shareUrl`, Ticket 21) | `<share>/v/<name>` | `<frontend>/v/<name>` |

Emails keep the frontend's `/rsvp?token=` link and its QR code. A
`www.e-velope.co.za/r/<code>` link already sent keeps working as it does,
without the event's preview. The Memory Hub's share link is built by the
frontend (`/memories/<token>`) and isn't a share-host link yet.

**The routes** (at the root, not under `/api`: they are the links people
paste; public, no session):

```
GET /r/:code         a text's short link   → sent on to <FRONTEND_BASE_URL>/r/<code>
GET /e/:shareToken   a public event's link → sent on to <FRONTEND_BASE_URL>/register?token=<shareToken>
GET /v/:name         a vendor's page       → sent on to <FRONTEND_BASE_URL>/v/<current name>   (Ticket 21)
```

Each answers a small HTML page: `og:title`, `og:description`, `og:url`
(the link as shared), `og:image` with `og:image:secure_url`, `:type`,
`:width`, `:height` and `:alt`, `twitter:card` `summary_large_image` and the
twitter title, description and image, then a meta refresh (`0;url=`), a
script (`location.replace`) and a plain link to the frontend page, so a
person barely notices. The frontend page then does exactly what it does
today (the `/r/:code` page swaps the code for the token).

**The image**, first that exists, 1200 × 630, JPEG with automatic quality
through a Cloudinary transformation (well under the ~300 KB above which
WhatsApp shows no image):
1. **the design's rendered card** (CANVAS, its StoredFile ATTACHED, while
   `invitationDesigns` is on), **padded, never cropped**, onto 1200 × 630 in
   the design's envelope colour, so the whole portrait card shows:
   `c_pad,w_1200,h_630,b_rgb:<envelope>,f_jpg,q_auto`;
2. else **the event's cover image**, only one of ours (its URL exactly its
   public id's delivery URL in this account), **cropped to fill** with
   automatic focus: `c_fill,g_auto,w_1200,h_630,f_jpg,q_auto`. An externally
   hosted cover is left out;
3. else **the e-velope default**, the frontend's
   `/brand/e-velope-og-image.png` (1200 × 630 PNG, made by `npm run
   brand:assets`).

Built from public ids (which hold only tenant and event ids), **never with a
code or token in an image URL**.

**The words.** The title is the event's name. The description: for a text's
link, "<host> invites you" ("You're invited" without a host of its own, or
when the host is the event's name); for a public event, its first live
day's date and venue ("Online" for an online day). **Never a guest's name,
contact details or answers**, even on a personal invitation's link: the
lookups (`share-preview.repository.ts`) select the event's columns only,
never the guest.

**Links that name no live event** (an unknown or malformed code, a removed,
pending or declined guest's or an archived invite's code, a cancelled,
draft or archived event, a public event's link that is no longer public, or
`publicEvents` off) get **the default preview with a neutral title**
("e-velope | Make it Memorable"), identical for all, and the same redirect,
where the frontend answers as it does today.

**Safety.** Every value is escaped (`escapeHtml`), and the redirect reaches
the script as JSON with `<` escaped; the response's
`Content-Security-Policy` allows only its own script, by a per-response
nonce. `Cache-Control: public, max-age=300` (the page holds nothing about a
guest), `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`. Neither the
code nor the token is logged: a failed lookup is logged and reported as its
error's name only (a database error's text can quote the query), and the
Sentry scrubber masks `/r/<…>` and `/e/<…>` as a path or after a host. **Rate
limits never refuse a person:** over 600 a 5 minutes per IP
(`sharePreviewLimiter`), or 30 links that named no live event per IP per 15
minutes (`sharePreviewFailureLimiter`, as the short-link lookup's, so a
preview is never a faster way to test codes), the answer is a 429 with the
default preview, looked up from nothing, not cached, still sending the
person on.

**A vendor's page, `/v/<name>`** (Ticket 21, "Vendor public pages" below)
is the same page from the same code: the vendor's name as the title, its
description on one line cut at a word to about 160 characters ("<name> on
e-velope" without one), its picture cropped like an event's cover (only one
of ours; else the default), and `og:url` plus a `<link rel="canonical">`
of the page's **current** link, then on to the app's page under the current
name, so an earlier name leads to the current one. Whether it shows is
`vendorPageService.resolvePublicPage`, the public API's own rule. Unavailable
for any reason, it is the default preview, identical to an unknown name's.
Cached 60 seconds, not 300, as the public API's reads. `/r/` and `/e/` are
unchanged (no canonical link, 300 seconds). Vendor names are public, so the
Sentry scrubber leaves `/v/<name>` as it is.

**Setting it up per environment:** a DNS `CNAME` from the share host to the
Render service (`go` → the production service's `onrender.com` address;
`staging.go` and `dev.go` likewise), the host added as a Custom Domain on that
Render service (Render issues its certificate), then `SHARE_BASE_URL` set on
that service. Set the variable last: until it is set nothing changes, and set
before the domain resolves, new texts would carry a link that doesn't open.

### Vendor public pages (Ticket 21)

**A vendor space may have a public page**, a small website at
`go.e-velope.co.za/v/<name>` (the shared and copied link, on the share host)
whose real visitors land on the app's `www.e-velope.co.za/v/<name>`, which
reads `GET /public/v1/vendor-pages/:slug` (`docs/public-api.md`). Module
`src/modules/vendor-page/`.

- **A premium plan setting, `vendorPublicPage`**: per standard and custom
  tier, on for Elevate, the organisation's own plan only (never a pass or
  grant), on `/me` and `/api/config/plans` while `publicWebsite` is on.
- **`VendorSpace.publicPageEnabled`** (default off) and **`pageSlug`**:
  lowercase letters, digits and single hyphens, 3 to 60 (a CHECK too),
  unique across e-velope, reserved words refused (`RESERVED_PAGE_SLUGS`).
  Switching on and any rename need the plan (403 `VENDOR_PAGE_NOT_ON_PLAN`);
  off is always allowed, a re-send never checked. First switch-on with no
  name takes a suggestion from the space's name (-2, -3, … while taken).
  A rename keeps the old name in `VendorPageSlugHistory`, which no other
  space can take; the space may take it back. All name writes run under one
  advisory lock (`vendor-page-slug`). Set by a tenant admin, the space's
  own vendor admins or a super admin; audited `VENDOR_PAGE_UPDATED`.
- **Shown only while, on every read:** switched on and named; found by the
  discovery engine's `PAGE` audience (listed, not archived, organisation
  active and not suspended, its plan with the marketplace and
  `vendorPublicPage`, `vendors` and `publicWebsite` on, never a
  platform-level space). Otherwise one answer for every reason, with nothing
  about the vendor: 404 `VENDOR_PAGE_UNAVAILABLE` "This site is currently
  unavailable." on the API, the default preview on the share host. Nothing
  is deleted, so a page comes back as it was.

### Invitation designs: the allowlist file

**What a CANVAS design may contain is one JSON file,
`src/modules/invitation-design/design-allowlist.json`** (canonical here).
The frontend keeps a **byte-identical copy**, like this file: change the
backend copy first, then copy it over unchanged, in the same piece of
work; never edit only one. Check with `cmp` on the two files, or compare
their SHA-256 (`shasum -a 256`, `Get-FileHash`): no difference means in
sync. If you find the two differ, say so before relying on either. (Git
may check a file out with CRLF line endings on Windows: compare copies
checked out the same way.)

It holds:
- `formats`: the width and each format's height (`4:5` 1350, `9:16` 1920).
  The format names are also pinned in code and by the database's CHECK, so
  a new format needs a migration first.
- `fonts`: the ten fonts (see "Invitation designs: CANVAS").
- `caps`: `elements`, `images`, `documentBytes`, `svgBytes` (cleaned),
  `svgInputBytes` (as sent), `pathBytes`, `minTextUnits`.
- `document`: the top-level keys, `commonKeys`, each element type's own
  keys (`elements`), and the RSVP button (`rsvpButton`: its type, role,
  most parts and part types, and keys). A key's rule is a named rule,
  `{ "number": [min, max] }`, `{ "oneOf": [...] }` or
  `{ "plainText": maxCharacters }`.
- `svg`: the elements kept, the elements always removed
  (`forbiddenElements`), every attribute kept with its rule, and every
  style property kept with its rule.
- `valueRules`: the rules that need code (the colour, Fabric version, id,
  dash array, path data and image URL checks for the document; the safe
  value, namespace, id, transform, paint, clip reference, font, path data,
  image link and RSVP marker checks for the SVG), **named and described
  there as documentation**, implemented in
  `canvas-document-validation.util.ts`, `canvas-svg-sanitiser.util.ts` and
  `canvas-path.util.ts`.

The document validator (`createCanvasDocumentValidator`) and the SVG cleaner
(`createCanvasSvgCleaner`) build their configuration from it, through
`design-allowlist.ts`, which checks the file's shape at load. **A broken
file stops the app** rather than loosening a check: a missing or
non-numeric cap, an unknown section, a format the database doesn't allow,
a rule name the code doesn't implement, or a documented rule the code
lacks. A new value rule is code first (backend and frontend), then its
name in the file.

### Dates

Every guest-facing date is formatted in **UTC**, through
`shared/utils/guest-date.util.ts` — never `toLocaleDateString`, `getDate()`
and friends on a stored date, which read the *server's* timezone. Every
client date string becomes a `Date` through `parseClientDateTime`
(`shared/utils/date-input.util.ts`), never `new Date(string)`: an offset-less
`2026-09-19T23:59:59` means literal UTC, matching what the frontend assumes,
whereas plain `new Date` reads it in the server's zone. The organiser picks
calendar dates; UTC is the identity that prints back the date they picked.
Events have no timezone of their own (see Known gaps). **One exception:
a scheduled reminder's time** is a real instant, entered and shown in
South African time (see "Reminders", scheduled reminders).

**"RSVP by 25 October" means until the end of 25 October.** The RSVP
deadline and the registration closing date are dates
(`event/event-rsvp-deadline.util.ts`). A date-only value (`2026-10-25`) is
stored as the end of that day (`parseDeadline`), and every comparison reads
a stored one through `deadlineEnd`/`hasDeadlinePassed`: one stored at UTC
midnight (written date-only before 2026-10) or at 23:59:59 (the wizard's
`toRsvpDeadlinePayload`) closes at 23:59:59.999 of its day; any other time
is a deliberate instant, kept as given. RSVP submit, the guest page's
`isRsvpDeadlinePassed`, reminders, registration closing, the settings'
"not after the deadline" and "not in the past" at creation all use it. The
deadline can be any day up to and including the event's last day, whatever
time that day ends: a lunch ending at 14:00 can take replies "by" its own
date. Never compare a deadline with `<` on the stored value.

### Terminology

| Term | Applies to | Means |
|---|---|---|
| **Suspend** | Tenants and users only | Locked out of the platform |
| **Archive** | Everything else | Soft-deleted, reversible |
| **Cancel** | Events only | Called off, irreversible |
| **Finances** | The money across activities (Team ▸ Finances, `/finances`; "Money" at `/money` before 29 Dec 2026, which redirects) | Its name everywhere users see it: the menu, title, headings, buttons, empty states, notices, the categories manager ("Finance categories"), an activity's "Finances" access switches and the CSV (`e-velope-finances-<range>.csv`). "Money in" and "Money out" stay as the two directions; an activity's own budget stays "Budget" |
| **To-dos** | The to-dos across activities (Team ▸ To-dos, `/todos`; "My to-dos" before 29 Dec 2026) | Its tabs stay "Assigned to me" and "On my activities"; one activity's list is its "To-do list" tab |

Never use "Delete" in user-facing copy. Nothing is deleted, with one
exception that says so plainly: an archived event's Memory Hub photos and
videos really are deleted after 30 days, so their reminder, the countdown
and their refusals say "deleted" (see "Archived events: Memory Hub
retention"). "Archive" there would promise a restore that can't happen.
The same goes for guests' uploaded documents (see "Document fields"):
copy about deleting an event that has them says they are deleted 30 days
later (with its photos), and copy about removing a guest says when theirs
are deleted.

---

## 5. UI conventions

Reuse the existing shared component library — button, badge, toggle,
spinner, confirm-modal, toast. Introduce no new colours, fonts, or
component patterns. Use design tokens (`var(--eg-*)`), never literals.

Every list screen needs **loading, empty, and error** states.

**Confirmation modals** match the weight of the action:

- Reversible (archive, publish) — neutral or primary styling, reassuring
  copy: *"can be restored later"*
- Irreversible (cancel) — cautionary styling, explicit about what cannot
  be undone

Never label a modal's dismiss button "Cancel" when the confirm button is
also "Cancel Event".

### Modals

Every modal renders inside the shared shell, `<app-modal>`
(`src/app/shared/components/modal/`); `ConfirmModal` is built on it. A
modal never builds its own backdrop.

- **A tap on the backdrop never closes a modal.** On a phone it is
  nearly always an accident, and it threw away what had been typed.
- A modal closes only through its own Close (✕, `<app-modal-close>`,
  visible and 44×44) or Cancel button (`requestClose()`), or Escape.
- **With unsaved changes**, each of those first asks "Discard your
  changes?" (Keep editing / Discard). Unsaved is real state wherever
  the form layer can supply it: the form's `dirty()` for an edit form
  that knows what is saved (`changed`); else its `modified()`, which
  compares the form's `value` with what it held when the modal opened
  (`reset()`), so a change made by a button (the day editor's "Same
  venue as day 1") counts and one put back does not. Every form-layer
  form in a modal supplies `value`. Only a form outside the form layer
  (the vendor forms) falls back to "anything typed since the modal
  opened". The owner's own `dirty` input overrides all of these.
- A purely informational modal (nothing to type) closes on Escape with
  no question. Only the top modal answers Escape.
- `dismissible: false` (the idle warning, whose Cancel is "Log out"):
  no ✕ and Escape does nothing; its own buttons still work. While a
  request is in flight (`busy`), nothing closes a modal.
- The auth modal keeps its own stricter rule: Escape does not close it
  either (see `AuthModal`).

**Backend messages reach the user.** Surface the API's message rather
than replacing it with generic text. `"'0821234567' is missing a country
code, use +27821234567"` is far more useful than "Invalid input".

**No dashes as punctuation in user-visible text; hints are one short
line.** This covers both repos: messages, emails, SMS, spreadsheets, labels
and alt text. Use a full stop, comma or colon instead of an em dash (—), an
en dash (–) or a spaced hyphen between clauses, and "to" in a range ("14:00
to 22:00"). Hyphens inside words stay ("e-velope", "plus-ones"). A message
is at most two short sentences, and keeps what the person needs to fix the
problem.

**Bulk operation results** get a modal listing every failure with a
specific reason. For imports, the row number must match what the user
sees in Excel.

Tier rejection and partial failure are **different**: one says "nothing
happened, here is why"; the other says "here is what happened". Style
them distinctly, and preserve the user's selection on rejection so they
can adjust and retry.

Required fields are marked with an asterisk — only fields the server
requires.

### Form validation

Every frontend form (vendor forms excepted, for now) validates through
one shared layer, `src/app/shared/forms/`. No form builds its own.
Signals and explicit `(input)` handlers, as above; not the Forms API.

- **Rules** (`rules.*`): required, email (the backend's own pattern),
  phone (the backend's own check: same `libphonenumber-js` version, pinned
  in both repos; since 2026-11 the backend reads a number without a
  country code in the selected country, ZA by default, and the frontend
  rule doesn't follow yet: see Known gaps), whole number / number range,
  maximum and minimum length, pattern, matches, date and time order
  (`after`, `notAfter`, `notBefore`), and custom. A form is a list of
  field checks (`field()` for a value it owns, `check()` for one held
  elsewhere), each keyed by its control's DOM id.
- **Rules mirror the backend.** Required fields come from its
  required-field audit, formats and limits from its validation: the UI
  never accepts what the server refuses, nor refuses what it accepts. A
  rule the backend lacks is added only when a task asks for it, and is
  listed for a backend follow-up — fix the backend, don't drift.
- **Behaviour, identical in every form:** a field's error appears when it
  is left (blur), not while it is first typed, and then updates live.
  Save/Next *looks* disabled while the form is invalid, or in an edit
  form while nothing has changed (`aria-disabled`, never the `disabled`
  attribute), with a line beside it ("Complete the highlighted fields to
  continue." / "No changes to save yet."). Tapping it saves nothing, marks
  every field touched, shows every error and moves focus to the first.
  While saving, the button shows progress and can't be pressed again.
  A wizard's Next checks its own step only. In the event wizard's edit
  mode, Next saves nothing: see "Editing an event: the full update" under
  Domain rules.
- **Pieces:** `createForm()` (valid, dirty, submitting, first invalid
  field; `begin()` at the top of every submit handler, `end()` when the
  save settles), `FormFieldDirective` (`[egField]` on a native control:
  `aria-invalid`, `aria-describedby` to `<id>-error`, touch on blur),
  `FieldError` (`<app-field-error>`, the message under the field), and
  `SubmitButton` (`<app-submit-button>`). A custom control (password,
  address search, colour) takes `inputId`/`invalid`/`describedBy` inputs
  and emits `blurred`.
- **Server errors:** a 422/409 the backend ties to a field (its message
  names the value) goes beside that field with `failField()`; anything
  else stays in the form's banner.
- **Messages** are short and plain: "Enter the venue name", "Use the
  format +27 82 123 4567", "The end time must be after the start time" —
  never "Invalid input" or "This field is required".
- A numeric field where blank means something (unlimited) is a text input
  with `inputmode="numeric"`, so a typo reaches the rule instead of the
  browser silently turning it into blank.

### Accessibility: boundaries people must see

**Anything a person needs to see as a boundary has at least 3:1 contrast
against what is beside it** (WCAG 2.2, 1.4.11 non-text contrast), app-wide:
dividers, panel and card edges, inputs, buttons. Against both sides: a
card's edge against the card and against the page behind it. `--eg-border`
(1.2:1) is a soft hairline for decoration only, never the one thing that
shows where something starts. The design editor added three tokens for this
(the frontend's `src/styles.css`, light theme; the dark theme redefines each
to keep the same ratios):

| Token | Light | Why |
|---|---|---|
| `--eg-line-strong` | `#6E7384` | A boundary that must be seen: 4.7:1 on white, 4.0:1 on `--eg-workspace` |
| `--eg-workspace` | `#E9ECF2` | The grey behind a card being edited, so the card reads as a card |
| `--eg-card-edge` | `#4A4E5C` | The edited card's edge: 7.0:1 on `--eg-workspace` |

A new boundary uses one of these (or another token measured at 3:1 on both
sides in both themes), never `--eg-border`.

### Brand

The public brand is **e-velope** (website: e-velope.co.za; tagline:
"Make it Memorable"). Internal names stay as they are and are never
renamed as brand work: classes, files, services, packages, storage keys
(`eg.*`), the `eg-` CSS prefix, Cloudinary folders, and the repo names
`EventGenie-back` and `eventgenie-front`.

**Rules.** Always "e-velope", lowercase, even at the start of a sentence
or heading. Never "E-velope", "Evelope" or "EventGenie". Where a sentence
reads awkwardly with the brand lowercase at the start, rephrase it ("We
offer…", "The e-velope platform is…"); never capitalise it. CSS that
uppercases text must not reach the brand either: an eyebrow containing
it carries `eg-eyebrow--brand`, which turns the transform off.

**Voice.** The invitation a guest receives *is* an e-velope: something
personal that arrives, gets opened, and gets answered. Like real post,
but better. "e-velope" is a noun (plural "e-velopes"): you send one,
receive one, open yours.

- **Guest-facing copy uses it.** "You've received an e-velope", "Open
  your e-velope", "Your reply is on its way back to Thandi & Sipho".
  Guests still never see internal feature names (see "Guest-facing
  responses"): "photo album", not "Memory Hub".
- **Landing and marketing copy uses it**, once a page at most ("Open
  your e-velope", "Send an e-velope"). Since Ticket 19, Round 3 (Levy)
  the website presents e-velope as event management for people planning
  together: the headline is "Event management at your fingertips", vendor
  discovery and planning together come first, and the invitation-first
  line "Invitations people actually open" is retired. Working together is
  shown (a shared calendar, roles, vendors), never named as "team".
- **Organiser working screens don't.** Guest lists, check-in, payments,
  settings and tables keep plain words ("event", "invitation",
  "guests"), so they stay clear. The two exceptions are the main send
  action ("Send e-velopes") and its confirmation ("Your e-velopes are on
  their way").
- **Restrained and warm, never cute.** No puns stacked on puns; one
  e-velope reference per screen is plenty.
- **Product wording is neutral about who the event is for:** never
  mention year-end functions, companies or any target audience in the
  product; targeting belongs in marketing. **Year-end functions are never
  mentioned in product or marketing wording**, so e-velope never feels
  seasonal. That rule covers wording only: **starter designs may be
  seasonal**, in their category and their content (a Year-end or Christmas
  starter is fine). Custom RSVP questions are
  called 'Additional fields' in all user-visible text.

**Logo files** live in the frontend's `public/brand/`. Frontend code
reads the SVGs through `src/app/shared/brand/brand-assets.ts`, never a
literal path. The SVGs are the source; every PNG is generated from them
by `npm run brand:assets` (`scripts/build-brand-assets.mjs`, resvg).
Never edit a PNG by hand, and re-run the script after changing an SVG.
The icon is the sealed envelope from the guest's invitation reveal; its
lettering is outlined to paths, so no file depends on a font.

| File | What | Used by |
|---|---|---|
| `e-velope-logo.svg` | The icon: envelope and wax seal, square | Source of the app icons and email seal |
| `e-velope-logo-white.svg` | The icon in white | Dark backgrounds (nothing uses it yet) |
| `e-velope-lockup.svg` | Icon beside the word "e-velope" | Site header and footer (light), tenant and admin shells |
| `e-velope-lockup-white.svg` | The lockup in white | Site header and footer in dark mode, or over a photo |
| `e-velope-seal.svg` | The icon's wax seal alone | Guest invitation reveal, which draws its own envelope |
| `e-velope-favicon.svg` | Icon simplified for 16–32px | Favicon; source of the PNG favicons |
| `e-velope-favicon-16.png`, `-32.png` | Favicons | `index.html` |
| `e-velope-apple-touch-icon.png` | 180px, on white | `index.html` |
| `e-velope-icon-192.png`, `-512.png` | App icons | Web manifest; the 512 is also `og:image` |
| `e-velope-logo-email.png` | Lockup, 400px wide (2x for 200px), transparent | Email headers (backend); the ticket PDF, from the backend's own copy in `assets/brand/` (re-copy it whenever this one is regenerated) |
| `e-velope-seal-email.png` | Icon, 128px (2x for 64px), transparent | The seal in invitation emails (backend) |

Email clients don't show SVG, and dark-mode clients show the same PNG on
a dark background. So the email PNGs are transparent and use only
colours that read on both: the solid-blue icon, and the wordmark in
`#4C6EF5` (4.3:1 on white, 3.8:1 on `#1F1F1F`) rather than the ink the
site uses. A copy kept anywhere else is regenerated from these files,
never redrawn.

**Colour tokens** live in `:root` in the frontend's `src/styles.css` and
are the same in both themes. The logo files and the backend's emails use
exactly these hex values:

| Token | Hex | Use |
|---|---|---|
| `--eg-brand-blue` | `#3452E1` | Envelope and wax seal; the primary brand colour |
| `--eg-brand-blue-deep` | `#253BB3` | Closed flap; seal ring |
| `--eg-brand-blue-bright` | `#4C6EF5` | Envelope folds; the email wordmark |
| `--eg-brand-ink` | `#14161F` | Wordmark on light backgrounds |
| `--eg-brand-paper` | `#FFFFFF` | The seal's "e"; wordmark on dark backgrounds |

Change one and you change all three together: the token, the SVGs (then
re-run `npm run brand:assets`), and the backend's email colours.

**The site's own fonts are self-hosted** in the frontend's
`public/fonts/site/` (Fraunces, Inter, Alex Brush, IBM Plex Mono: Latin
subset WOFF2 from Fontsource, each with its SIL OFL licence beside it; the
folder's README lists them), declared by `@font-face` in `src/styles.css`.
**No Google Fonts anywhere**: no page, stylesheet or script loads from
`fonts.googleapis.com` or `fonts.gstatic.com`. `npm run check:fonts`, run
after `npm run build`, checks the build: nothing names Google Fonts, and
every font the CSS asks for is a file the build ships. The invitation
design fonts are separate (`public/fonts/design/`, see "Invitation designs:
CANVAS").

**Coloured words in headings use `--eg-emphasis`**, never `--eg-gold`
(the italic in a call-to-action title, a hero's highlighted word). It is
the brand blue on light and the dark theme's own accent (`#8CA0FF`) on
dark: the brand blue on the dark surface is 2.8:1, below the 3:1 large
text needs.

**MashWare.** The frontend's `/mashware` page says who built e-velope, and
the footer carries a quiet "Built by MashWare" line linking to it. The
files are in `public/brand/mashware/`, read through `brand-assets.ts`:

| File | Use | Alt text |
|---|---|---|
| `mashware-logo.svg` | Full logo with tagline, olive lettering: `/mashware` in light mode | "MashWare: Brave As Code, Emerging While Others Crash" |
| `mashware-logo-dark.svg` | The same with gold lettering: `/mashware` in dark mode | the same |
| `mashware-mark.svg` | Olive tile, gold "M": the footer, in both modes (there is no white version) | "MashWare" |

**One exception to "no new colours"** (§5) is that page. MashWare's
olive `#3B4630` and gold `#E0C36F` are custom properties scoped to it, and
appear as accents only: the grid's icons, the quote's rule, a faint wash
behind the call to action. They are never text and never a solid
background; every word on the page uses e-velope's tokens. Olive is the
accent in the light theme and gold in the dark, because each fails the
other: olive on the dark background is 1.84:1, gold on white 1.72:1, both
below the 3:1 a non-text accent needs. No other page uses these colours.

**The other exception is the activity colours** (EG-84, agreed by Levy
on 2026-12-28): the nine an activity can carry, by the backend's names,
as `--eg-act-blue`, `-green`, `-yellow`, `-orange`, `-red`, `-pink`,
`-purple`, `-teal` and `-grey` in `src/styles.css`, one set for each
theme, set on an element by `.eg-act-color--<NAME>`. They mark an activity
only: its bar, a 12% tint behind its words, and the form's swatches. Words
stay in the ink tokens, at least 4.5:1 on the tint, and each colour is at
least 3:1 against the surface, the page and its own tint, in both themes
(`2026-12-28-1544-eg-84-activities-frontend.md`). Nothing else uses them.

---

## 6. Testing

**SMSPortal is never reached by a test.** `tests/setup.ts` installs the
fake SMS provider (`tests/helpers/fake-sms.ts`, reset before each test,
`setSmsProviderForTests`): it records every text, accepts each as one part,
and answers differently when a test calls `fakeSms.next(...)`. Test mode is
forced on whatever `.env` says. The SMSPortal provider's own test stubs
`fetch`.

**Cloudinary is never reached by a test.** `tests/setup.ts` puts every
request to `api.cloudinary.com` through an in-memory fake
(`tests/helpers/fake-cloudinary.ts`, reset before each test): it holds what
a test `put()`s, answers explicit, destroy, the batch delete, listing and a
private upload, can be made to fail, and records every call. A test
"uploads" through `signedUpload` (`tests/helpers/storage.ts`): a real
signature and StoredFile, then the file in the fake at the size Cloudinary
would report. `STORAGE_ENV` is `dev` in tests whatever `.env` says.

**Paystack is never reached by a test**, test mode included.
`tests/setup.ts` puts every request to `api.paystack.co` through an
in-memory fake (`tests/helpers/fake-paystack.ts`, reset before each test):
it starts checkouts, and a test completes one with `pay(reference)` (which
returns the `charge.success` data, and makes the subscription for a plan
checkout), fails one with `fail`, adds renewals and subscriptions, makes the
next matching call time out, lose the network or answer a status with
`failNext`, and reads `calls`. Webhooks are sent signed, through the real
route (`tests/helpers/paystack-webhook.ts`'s `sendWebhook`). Retries wait
1 ms (`PAYSTACK_RETRY_DELAY_MS`). A test file that `vi.mock`s
`paystack.client.js` keeps doing so; the fake sits underneath, at fetch.
Its ids (transaction ids, `SUB_`, `tok_` and `T` references) start at a
random point per process, and a customer code is a hash of the whole email:
the test database outlives a run, and a run stopped before its cleanup
must not hand the next run a subscription code or transaction id a
leftover row already holds.

**A test never runs a migration's SQL over whole tables**: other test
files' rows, and rows left in the test database, are there too. Scope it
to the test's own rows (`tests/team/email-normalization.test.ts` adds a
`WHERE` to each statement of the `lowercase_emails` migration and asserts
each was added once).

**Automated tests (Vitest, `tests/`) run against `DATABASE_URL_TEST`
only** — a local Postgres database (`localhost:5432`), never dev's,
staging's or production's. The
isolation guard (`resolve-database-url.util.ts`) refuses to run
otherwise. New migrations reach it through the guarded harness
(`npm run test:db:reset`, or `NODE_ENV=test npx prisma migrate deploy`);
see "Migrations and the databases". Fixtures are created and
hard-deleted by the tests themselves (`tests/helpers/`). **The tier rows
(`SubscriptionTierConfig`) are shared by every suite:** a test that changes
one saves every row first and restores it with an upsert of the whole saved
row, `updatedAt` included, or removes a row only if it created it; it never
deletes a row it found. To test "no config row", stub
`subscriptionTierConfigRepository.findByTier` (`vi.spyOn`) instead
(`tests/subscription/tier-capability-settings.test.ts`). The test database
is a real Postgres, so the SQL itself is tested (the queue's claim
returned more rows than its limit against it; `tests/storage/claim-limits.test.ts`
pins the plan that showed it, with `SET LOCAL` in the claim's own
transaction, so it fails on the old form every time); it is local and fast, so a
round-trip cost like the Prisma transaction timeout at 50 rows (found on
the remote Neon test database it replaced) needs a realistic row count,
not a 5-row fixture. On Windows, run vitest from PowerShell: from Git
Bash every suite fails with "Vitest failed to find the runner".

**The email-send worker never starts in tests**; a test runs it
(`emailSendWorker.runOnce({ eventId })`, or `startEmailSendWorker({
eventId })` for a restart) scoped to its own event, since the test
database holds every test file's queue. `runOnce({ now })` steps past a
retry's backoff or a lease. The scheduled-reminder worker is the same
(`reminderScheduleWorker.runOnce({ eventId, now })`), and queues only: a
test then runs the email-send worker to send. The custom tiers sweeps are
too, scoped to the test's own tenants: `customTierEndingService.sweep(now,
{ tenantIds })` and `eventGrantService.sweep({ now, tenantIds })` (a grant
to all would otherwise reach every tenant in the test database). Tests that
make custom tiers, grants, requests or audit entries remove them
(`tests/custom-tiers/custom-tier-fixtures.ts`); a super admin's write
leaves an audit entry, which has no foreign key, so a test that deletes its
super admin deletes that user's entries too.

**Every fixture user has accepted the current Terms of Service** unless the
test says otherwise: the user helpers (`createTestTenantAndUser`,
`createTestUserRow`, `createActor`) add the acceptance row in the same
create (`termsAcceptedUnless`, `tests/helpers/db.ts`); pass `acceptTerms:
false` for a user who hasn't. A user created another way (through
register or a team invitation, or a bare `prisma.user.create`) has none,
and gets 403 `TERMS_NOT_ACCEPTED` on any authenticated route until the test
accepts for them.

**Every feature flag is on in tests,** whatever `.env`'s
`FEATURES_DISABLED` says: `tests/setup.ts` sets it empty before anything
loads `.env`, so a developer's launch-mode `.env` can't make a test pass or
fail. A test about a switched-off feature sets the flag itself
(`vi.stubEnv('FEATURES_DISABLED', …)`, undone by `vi.unstubAllEnvs()`).

**Paced email sends don't wait in tests**: `tests/setup.ts` sets
`EMAIL_SENDS_PER_SECOND` to 1000 (Resend is mocked); the pacing itself is
tested at a real rate (`tests/email/paced-sending.test.ts`). **A QR code is
tested by decoding it** (`tests/helpers/qr.ts`'s `decodeQrPng`, jsQR), as a
phone would, never by its presence alone; `inlineQrOf` reads one from what
Resend was handed.

**Manual smoke runs use the dev database** with the seed accounts
(`npm run seed`). They exist specifically so authenticated and
cross-tenant flows can be clicked through, and two tenants exist
deliberately. Nothing automated ever points at dev.

The seed accounts are `superadmin@`, `tenantadmin@`, `eventadmin@` and
`sparkadmin@evelope.test` (`prisma/seed.ts`; despite the name, its tenant
is on Free). Addresses at `@evelope.test`
cannot receive mail, so read the OTP from the `OtpRecord` table in the dev
database.

**Always clean up smoke-run fixtures**, then re-run `npm run seed` and
confirm it reports everything already exists.
The seed **never overwrites** an existing tier config, tenant or user — a
tenant you put on Celebrate for a test stays there. To reset on purpose:
`--reset-tier-configs`, `--reset-tenants`, `--reset-users` (see the README).

---

## 7. Report format

Every task ends with a written report covering:

1. **Mismatches found** between the prompt and the actual code
2. **What changed** — quote the important code
3. **Call sites** — every one touched by a changed signature, and what
   happened at each
4. **Test results** — real output pasted, not summarised
5. **What you could not test** and why, stated plainly
6. **Build status**
7. **Anything else found** — flagged, not fixed

---

## 8. Known gaps

Carried deliberately. Do not treat as bugs to fix opportunistically.

- **pg's "client.query() when the client is already executing a query"
  deprecation in test runs.** Prisma 7's query interpreter loads a nested
  `include`/`select`'s relations with `Promise.all`; inside an interactive
  `$transaction` they share one connection, which pg 8.23 (the test-only
  adapter, `@prisma/adapter-pg`) deprecates. Two sites, both older than QR
  check-in: RSVP submit's first read (`rsvp.service.ts`, the
  `tx.invite.findUnique` with its include, kept as one query on purpose: each
  round trip inside that transaction costs on Neon) and the documents purge
  claim (`storage-retention.service.ts`'s `findEvent(eventId, tx)`).
  Production runs `@prisma/adapter-neon`, whose client queues the queries
  without warning, so the same paths run correctly there. It becomes an
  error in the tests at pg 9. New code inside an interactive transaction
  reads flat (check-in passes' `findPartyLocked` does).
- **Reminders and organiser resends are refused on public events**
  (`assertEventAcceptsInvites`). Registrants are accepted, so a reminder
  would skip them anyway; a registrant who lost their link registers again
  with the same email to have it re-sent.
- **The email pace is per process.** Two server instances sending at once
  together exceed 6 a second; the 429 retry absorbs it. A 300-guest send
  takes about 50 seconds to finish in the background (the request itself
  answers at once).
- **SMS is on** (Levy, 2026-12-27; it was switched off at launch). What
  is live: invitations and resends by SMS, and the organiser's "Remind
  non-responders" button, which texts each guest whose invitation went by
  SMS. Texts go only to South African mobile numbers, need the plan's SMS
  setting (`smsEnabled`) and use SMS credits. With `sms` on, a guest may
  have a phone number and no email. Scheduled reminders and announcements
  stay email only (below). Real texts need the `sms` flag on (not in
  `FEATURES_DISABLED`) and `SMSPORTAL_TEST_MODE=false`. If a text or a
  delivery report goes wrong, look first at what was only checked against
  SMSPortal's documentation: the destination format (sent as
  `27821234567`), the delivery report's body (one object or a list, camel
  or Pascal keys are all accepted), and the signature's URL behind Render's
  proxy.
- **A text whose provider call got no clear answer is never re-sent**
  (SMSPortal has no idempotency key): it is FAILED as unconfirmed until its
  delivery report, if one comes, says otherwise. The organiser can resend
  it by hand.
- **SMS credits are reserved under the organisation's credit lock**
  (Ticket 14, Rounds 5 and 6: invitations and reminders), so two sends for
  different events can't both take the last ones. An active pass's event
  bundle is still checked outside a lock: two sends on that one event at
  the same moment can both pass it.
- **Scheduled reminders are email only**, whatever `sms` says (a text
  costs quota nobody was there to approve); an SMS-only guest is counted in
  `skippedOther`.
- **Announcements are email only and sent in the request.** A guest
  without an email can't be reached (they are listed to the organiser).
  Every guest send still finishes before the response returns: batched,
  300 guests are three Resend calls rather than 300, but there is no queue
  behind it. A crash mid-send leaves fewer delivery rows than the
  announcement's recipient count.
- **The RSVP deadline is read as UTC, not South African time.** An
  organiser-picked deadline ("RSVP by 25 October, 23:59") is a literal UTC
  clock ("Dates") compared with the real time, so replies close about two
  hours late. Ticket sales windows were fixed for the same bug (they use the
  scheduled reminders' Africa/Johannesburg helper); the deadline, and
  registration's closing date with it, are a separate ticket.
- **Ticket sales, what is still open** (see "Ticket sales"): Rounds A and B
  (2026-11) cover the payout account, ticket types, checkout and
  confirmation with every check, issued tickets and their QR, refunds and
  chargebacks, and reconciliation; the invitation purchase path is retired
  (its A2/B1 gaps go with it). Still open: **international cards** share the
  `card` channel and cost more than the local rate the price assumes (the
  negative-net alert catches each one; pricing at the international rate is
  a decision for later); **cancelling a paid event** has no refund pipeline
  (the organiser refunds, tickets can be cancelled per order); Paystack's
  `fees_split` and `subaccount` fields on a split charge are read
  defensively and must be checked on a real test-mode payment before going
  live (a split payment's `data.subaccount` missing makes confirmation hold
  the order for review).
- **Paystack's refund and dispute payloads are unverified** against its
  own documentation (its pages refused automated reads): the fields are read
  defensively, and an outcome we don't recognise changes nothing and alerts.
  Check a real test-mode refund's payload before going live (see
  "Payments").
- **The frontend doesn't follow the 2026-10 deadline and registration
  changes yet** (backend `hotfix/rsvp-deadline`). The wizard's own check
  (`event-wizard.form.ts`'s `rsvpDeadlineProblem`) still refuses a deadline
  on a last day that has an end time; the registration settings panel loads
  its settings once, so after publishing from the control center it shows
  "Closed" with the draft's "not open yet" message until reloaded; it and
  the register page key on `reason` only, not `code`; the register page
  doesn't show or send the event's questions (`rsvpFields`,
  `rsvpResponses`); and `isRsvpDeadlinePassed` and the reminder check in
  `event-display.util.ts`/`reminder.util.ts` compare the stored instant.
- **Archived-event retention needs its frontend half** (backend
  `feature/archive-retention`): an Archived list (`GET
  /api/events?archived=true`) with the countdown to `mediaPurgeAt`, an
  archived event opening read-only (its Memories tab and download working,
  every write hidden), and the super admin's purge button. Until then the
  reminder's button opens the event's Memories tab, which the current
  frontend may not show for an archived event. Remove this entry once
  built.
- **Approving registrations needs its frontend half** (backend
  `feature/auto-approve`): the `autoApprove` switch in the registration
  settings; the registration page saying "You'll get an email once the
  organiser approves your registration." for `outcome: 'PENDING_APPROVAL'`
  (its `emailSent` is always false there, and is not the "couldn't send"
  case); a pending list with each registrant's answers and documents, and
  approve and decline, each code placed (see "Approving registrations"); the
  guest list marking `pendingApproval`; the event detail showing
  `pendingApprovalCount` beside the accepted count; and restoring a guest
  answering `GUEST_RESTORE_OVER_REGISTRATION_CAP` (see "Soft delete"). Until
  then nothing changes for anyone: every event keeps auto-approve on. Remove
  this entry once built.
- **The pilot polish needs its frontend half** (backend
  `feature/pilot-polish`): a Terms screen answering `TERMS_NOT_ACCEPTED`,
  event forms requiring a host name, and the sign-up form no longer
  requiring the organisation address. **Deploy the frontend's Terms screen
  with or before this backend**: without it, every signed-in user, super
  admins included, gets 403 on every page. Remove this entry once both
  are live.
- **Document fields need their frontend half** (backend
  `feature/document-fields`): the DOCUMENT type with its description in the
  wizard's additional fields, the upload on the RSVP and registration forms
  (sending the returned `id` as the answer, showing `documents`), the
  organiser's guest details showing what was received with a "View" that
  asks for the link, and the codes placed on the right field. Remove this
  entry once built.
- **Online days need their frontend half** (backend
  `feature/document-fields`): a venue-or-online choice on each day in the
  wizard and day editor (online: no address search, no map, an optional
  https link, the two codes placed on it), and "Online" with the link on
  the invitation page and RSVP confirmation, "Online" alone on the public
  page and in the event lists. Remove this entry once built.
- **Calendar files are not built.** Neither repo makes an .ics file today,
  so nothing gives a calendar entry "Online" and the link. When one is
  built, an online day's location is "Online" plus its link, for invited
  or registered people only.
- **Automated test coverage is thin.** The backend has a Vitest suite
  (`npm test`, `tests/`) on real Postgres in a separate
  `DATABASE_URL_TEST` database (never dev's, staging's or production's — see
  `resolve-database-url.util.ts`'s isolation guard), Firebase Admin
  stubbed at exactly `verifyIdToken`. Tests are HTTP-level (`supertest`
  against the real Express app) or call a service directly, and cover
  targeted guarantees rather than whole modules:
  - **Auth** (`tests/auth/`): `exchange-session` and `logout`
    (valid/garbage/wrong-user/expired device tokens, the
    `FIREBASE_TOKEN_INVALID`/`DEVICE_NOT_RECOGNISED` codes, a suspended
    user refused cleanly rather than a masked 500), `refresh-session`'s
    strict Firebase verify, `forgotPassword` no longer revoking on
    request, both rate limiters (`skipSuccessfulRequests`, hash-keying),
    `DeviceToken.userAgent`, only the token's hash ever stored, the
    `authenticate` middleware, `register`, `request-otp` and `verify-otp`
    answering a rejected Firebase token with a 401 (and an outage still
    with a 500), the test-database isolation guard,
    username escaping in auth emails, and the organisation address at
    sign-up (`register-slug.test.ts`: made from the name when blank, the
    next free one when taken, a typed invalid one 422 `TENANT_SLUG_INVALID`).
  - **Terms of Service** (`tests/terms/`): a new user blocked until they
    accept, super admins too; the wrong or a missing version refused with
    nothing stored; accepting twice keeps one row; a user holding only an
    earlier version blocked again; the exempt routes (status, accept,
    `/api/tenants/me`, `/api/config/features`, exchange, refresh, sign-out)
    working before accepting; a new sign-up and a team member joining by
    invitation blocked until they accept; a guest's RSVP page unaffected.
  - **Tenant scoping** (`tests/tenant-scope/`): fail-closed lookups for
    a caller with no tenant, event program and program items across
    tenants, vendor-space membership, `TENANT_ADMIN`/`EVENT_ADMIN`
    refused without a tenant at creation, tickets and custom RSVP fields
    across tenants and under the wrong event (plus the Free plan's custom-field
    gate and organiser-only ticket reads), event days under the wrong
    event, and Event Pass and SMS-bundle reconcile scoped to the URL's
    event and the caller's tenant.
  - **Program defaults** (`tests/event-program/`): visible by default on
    both creation paths and still hideable, the publish migration, and a
    program item's `order` defaulting to the end of the list.
  - **Guest-facing responses**: RSVP `submit()`'s exact response shape,
    the guest program contract, archived event days hidden from guests
    and refused at submit (`tests/rsvp/`); Memory Hub guest view,
    guest-safe wording and the per-invite upload rate limit
    (`tests/memory-hub/`); invite email escaping (`tests/invite/`, which
    sets its own `FRONTEND_BASE_URL` so it runs alone).
  - **Batched sending** (`tests/invite/batch-sending.test.ts`): 100 per
    Resend call in order, one refused email failing alone, a refused or
    thrown batch call failing only its own recipients while the next batch
    goes; over HTTP on a 205-guest event, invitations (each guest's own
    link, delivered marked), reminders (cooldown and log per guest) and an
    announcement (delivery rows) across three batches, with one batch
    failing. How long a 300-guest send takes is measured, opt-in, by
    `MEASURE_SEND_TIMING=1 npx vitest run tests/perf/send-timing.test.ts`.
  - **Emails** (`tests/email/`): every email through the shared layout,
    with a plain-text part, every user value escaped, the sender name
    sanitised, no "RSVP" in a subject, the design image for UPLOAD and the
    rendered card for CANVAS in the same four emails (its URL, alt and link
    to the invitation, at its real width and never enlarged, no card when
    its file is missing, none for a leftover TEMPLATE row;
    `design-card-email.test.ts`), and every URL built from
    `FRONTEND_BASE_URL`.
  - **Link previews and share links** (`tests/share-preview/`,
    `tests/config/share-base-url.test.ts`,
    `tests/monitoring/share-link-scrub.test.ts`): the tags for a card, a
    cover only and neither; the card padded in its envelope colour and the
    cover cropped to fill; no guest data anywhere in a personal invitation's
    page; escaping; the default for cancelled, archived and unknown links;
    the redirect targets; no code or token in an image URL; the failed-lookup
    limit; links on `SHARE_BASE_URL` when set and today's when not (the API's
    share link and a queued text); one SMS on every share host; the Sentry
    masking.
  - **Invitation designs** (`tests/invitation-design/`): cross-tenant
    404, cancelled-event 409, every 422 validation, create/replace/switch
    kind, and the guest projection's exact keys. CANVAS designs
    (`canvas-*.test.ts`, fixtures from Fabric 7.4.0's own output in
    `canvas-fixtures.ts`): every document refusal, every SVG attack payload
    removed while a real export passes unchanged, the rendered card's checks,
    the plan gate per plan and pass, a downgrade, the guest shape, the
    files through replacement, deletion, the purge and duplication, and a
    retired TEMPLATE (refused as `DESIGN_KIND_RETIRED`; a leftover row is
    no design and a save archives it). The allowlist file
    (`design-allowlist.test.ts`): a font or a cap changed in it changes what
    the validator and the cleaner accept, and a broken file stops the app.
  - **Starter designs** (`tests/invitation-starter/`): super admin only with
    every change audit-logged, Round 1's checks with the starter's own
    images, publish/delete/retire rules, the organisers' list (published
    only, no document, filters, order, every plan), and the copy on pick
    (new event files, the plan gate, 404s, nothing saved, the starter
    untouched, the 7-day sweep).
  - **Day venues** (`tests/event-day/`): a day without a venue is 422
    on create and update, stale coordinates cleared, cross-tenant day
    update 404, the event no longer taking a venue, `hostName` trimmed and
    blank refused, publish refusing a venue-less day, and the event
    carrying no venue columns. (The venue migration's data-copy test was
    retired with the columns it read.) Guest side (`tests/rsvp/rsvp-day-venue.test.ts`):
    per-day venues on `/rsvp/validate`, `/rsvp/program` and the sent emails.
  - **RSVP contact update** (`tests/rsvp/rsvp-contact-update.test.ts`)
    and its error codes (`tests/rsvp/rsvp-contact-codes.test.ts`); the
    per-invite submit limit, 20 an hour (`tests/rsvp/rsvp-submit-rate-limit.test.ts`).
  - **Guest contact rules** (`tests/guest/`): two guests on one event
    sharing a phone on organiser create, import and RSVP, with nothing
    mentioning the other guest; an email another guest has refused at RSVP
    with the neutral `CONTACT_EMAIL_UNAVAILABLE`, in any casing, and by
    an organiser edit with `GUEST_EMAIL_TAKEN`; a phone repeated within
    one import file flagged, one an existing guest has imported; update
    checking only what it changes (a guest with both contacts, and a
    phone-only guest with sms off, renamed and given plus-ones); the
    plus-ones allowance 0–20 on create, update and import. Allowed
    domains at RSVP (`tests/public-events/rsvp-email-domain.test.ts`):
    registration's refusal for a change outside them, an address held
    from before never blocking a reply. Forgot password's email limiter
    keyed per IP without an email (`tests/auth/forgot-password-email-limit.test.ts`).
  - **Required fields** (`tests/validation/`): 422 on blanks for program
    items, tickets, custom RSVP fields, guests, the wizard's materialize,
    and RSVP submit (attending, name, required custom questions). The
    frontend's form rules on the server (`frontend-rule-parity.test.ts`):
    whole-number durations, ticket quantities and tier limits, day end
    after start, an item's day on a multi-day event, SMS credits 1–5000,
    host name length, typed custom answers, and the phone number's
    message and code. PHONE answers read like a contact number
    (`tests/rsvp/phone-answers.test.ts`, RSVP and registration). The host name required on create, edit, the full
    update and materialize (`host-name-required.test.ts`), including an
    older event with none.
  - **Wizard draft conversion** (`tests/event-draft/`): `hostName`
    carried through (refused when absent or blank), a legacy
    `invitationTemplate` in an old draft ignored, and each program item's
    day (`dayIndex`) and the program's visibility set in one step.
  - **Client-supplied Cloudinary assets** (`tests/cloudinary/`): foreign
    publicIds and mismatched URLs refused with nothing destroyed, on
    Memory Hub uploads and event covers.
  - **The global error handler** (`tests/errors/`): no raw Prisma text
    in a response; a duplicate user email is 409 `USER_EMAIL_TAKEN`, not
    a 500.
  - **Tenant emails** (`tests/subscription/`): Paystack's
    `subscription.create` lookup finds a tenant whatever case and padding
    either side has, matches neither of two colliding tenants, and the
    tenant email migration skips collisions.
  - **Payments** (`tests/payments/`, payments release 1, against the fake
    Paystack with signed webhooks; `payments-followups.test.ts` for billing
    history's kind, product, event and pass and bundle rows, a reconcile
    recording a failed or abandoned payment, `latestPayment`, the 409's
    pending purchase, the event's purchase list and double payments): money conversion, commission and the
    gross-up; the client's timeouts, retries (reads only), failure kinds,
    neutral messages and key mode; Event Passes and SMS bundles (granted
    only by Paystack, wrong amount and currency, FAILED → PAID, duplicate
    deliveries, a bad signature, one pending checkout and concurrent
    requests, a pass only rising, a Paystack timeout and rejection, the
    browser closed after paying with the webhook arriving later, the stale
    sweep, reconcile scoping and its rate limit, refunds full, of an
    upgrade, partial, pending and failed, chargebacks opened, lost, won
    and unknown); subscriptions (both webhook orders, checkout reuse, a
    stale disable after a resubscribe and both orders of an upgrade's
    webhooks, a duplicate subscription, invoice failure and payment, the
    hard stop, renewals for the right and wrong amount, a period end
    fetched later by the sync, an uncertain plan change adopted by the sync,
    refunds of the latest and an earlier charge, a disable retried by the
    sync, a lost chargeback, the verify fallback); the webhook (unhandled
    and informational events, id-less deliveries, a database failure then
    a retry, concurrent deliveries); the reconciliation (every mismatch
    kind, the once-a-day claim and its alert); the super admin routes.
  - **Team members** (`tests/team/`): the assignment lock (an unlocked
    member sees every event; a locked one gets 404 on an unassigned event,
    its guests, invites, check-in, `/api/guests/:id` and RSVP responses,
    and a list of only their events; import still works through multer;
    create auto-assigns; the last assignment is 409 without
    `confirmWidening`; outside a request it fails closed), team roles (the
    last `TENANT_ADMIN` can't be demoted or suspended, including two
    demotions racing; no self-suspend; vendor role change 422 with
    vendors off; `PUT` ignores other fields; promotion clears
    assignments), invitations (lowercased email, only the hash stored, the
    raw token never logged, can't be accepted twice, after expiry, by
    another email or by an existing account; resend rotates; revoke), and
    email normalisation (case-insensitive `USER_EMAIL_TAKEN`, the
    database race as 409, and the lowercase migration's collision skips).
  - **Public events** (`tests/public-events/`): registration creates an
    accepted guest with their days and plus-ones and emails the link
    (never returned); allowed domains; the cap with plus-ones (and at
    RSVP), the plan's limit in guest words; the closing date and the RSVP
    deadline default; a cancelled event; the same email again answered
    byte for byte as a new registration (success, full, closed, a refused
    form, all invites archived), re-sent as "Here's your link again" and
    never duplicated; a phone another guest has saved, with an identical
    answer and the other guest untouched; the view's exact keys and no
    internal values; every form and settings error code; settings
    validation, scoping and the assignment lock; per-email and per-IP rate
    limits.
  - **Announcements** (`tests/announcements/`): every audience with and
    without a day, sent for real and checked against who got an email and
    who was listed unreachable (archived guests and invites, guests never
    invited and plus-ones never reached); the body escaped with its line
    breaks kept, From, Reply-To and the one button to the guest's own
    invitation; the history and its failure counts; the daily limit, also
    under racing sends; every validation code; a cancelled event 409;
    another tenant's event and a locked member's unassigned event 404; the
    flag. The cancellation email: who gets it, no button, the note
    escaped, recorded, failures reported while the cancel stands, a
    too-long note cancelling nothing, a second or racing cancel emailing
    nobody again, a completed event refused with `EVENT_ALREADY_HAPPENED`, never refused by the limit, a draft emailing nobody, and
    the flag off; when it can't be sent at all, the message (contact
    guests directly, never "send an announcement") and every guest not
    reached listed. The history's `dailyLimit` and `sentCount` counted
    from delivery rows (a crashed send). Guest email uniqueness (`tests/guest/guest-email-unique.test.ts`):
    RSVP's `PLUS_ONES_OVER_ALLOWANCE`, organiser add's `GUEST_EMAIL_TAKEN`,
    the unique index and each path's answer to a violation, and the
    migration refusing to run over duplicates.
  - **`FRONTEND_BASE_URL`** (`tests/config/`): a missing, blank or
    non-URL value refuses to load the app; share links are built by
    `frontendUrl`; no other file in `src/` reads the variable. Loading the
    rate limiters logs no express-rate-limit validation error
    (`ERR_ERL_KEY_GEN_IPV6`).
  - **Feature flags** (`tests/feature-flags/`): an unknown name fails
    startup, `/api/config/features` reflects the env, a switched-off
    feature's routes 404 for a tenant and work for a `SUPER_ADMIN`, the
    Paystack webhook and Event Pass purchase work with ticketing off,
    `/rsvp/validate` hides a saved design and offers no tickets, invite
    emails drop the design image, a paid or public event is 422 on create,
    update, publish and the wizard, an RSVP with a `ticketId` is refused,
    an older paid or public event stays editable, the import template is
    email-only with SMS off, an `EVENT_VENDOR` user is 422, an SMS-only guest is a reported failure
    on send, resend and reminder, and with SMS off a phone-only guest is
    422 on create, update and public registration, refused per row on
    import, and can't be left by an RSVP that removes the email. With
    `payments` off (`payments-off-routes.test.ts`,
    `payments-off-tier-wording.test.ts`): each payment route 404s, the
    read-only billing routes answer, a pass bought before the switch is
    confirmed by the webhook after it, and every tier refusal (events,
    public, paid ticketing on both sides, custom questions, guests, export,
    SMS three ways, Memory Hub three ways, vendors, the registration cap)
    keeps its status and code with no plan wording. With `memoryHubVideo`
    off (`tests/memory-hub/memory-hub-video-flag.test.ts`): video
    signatures 422 for guests and organisers, photos still sign, and
    guest-view's limits offer photos only.
  - **Error monitoring** (`tests/monitoring/`, `tests/system-health/`): one
    event carrying every forbidden value (body, cookies, Authorization,
    device/session/invite/share/team tokens, oobCode, OTP, password, emails
    and phones in every field) leaves the scrubber with none of them; a
    real Sentry client (sending nothing) captures no `HttpError` 4xx and
    does capture a 500 and an `HttpError` 503, with the user as id, role
    and tenant only; the 5xx safety net. System health: tenant and event
    admins 404, the 503 codes with health attached, both projects merged
    newest first, the filters, the 60-second cache, the token never in a
    response.
  - **Tier settings** (`tests/subscription/tier-capability-settings.test.ts`):
    public events, paid ticketing, custom RSVP questions and vendor priority
    placement each switched on for Free and shown to change access; no
    config row keeps the old rule; the super admin screen saves them and
    refuses a non-boolean. `/api/tenants/me`'s `planSettings`
    (`tests/tenant/tenant-me-plan-settings.test.ts`): a FREE setting
    changed shows in `/me`, no config row gives the enforcement fallback,
    and a switched-off feature's settings are left out.
  - **Safety limits** (`tests/safety-limits/`): venue capacity outside
    1–100,000 refused on create, update and materialize with nothing
    written; the guest ceiling on real 4,999-guest events (plus-ones
    counted) for add, restore, import, RSVP plus-ones and self-registration
    (view, FULL and PARTY_TOO_LARGE), after the plan's own limit; import
    refusing 2,001 rows before any row is checked, taking exactly 2,000, and
    the coded 413; the daily email limit on invitations, resends and
    reminders (nothing sent, no cooldown started), the rolling window, other
    events not counting, and two racing claims.
  - **Feedback and sharing permissions** (`tests/feedback/`): consent
    records append-only (a withdrawal is a new row, the repository has no
    update or delete, the database refuses an `UPDATE`) with the state
    following the latest record (seq breaking a same-millisecond tie);
    the wording stored per record and the history in order; a guest's
    opt-in off by default, recorded with its wording when true, videos
    refused, changed later through the token (their own photos only) and
    shown in guest-view; feedback only on completed events, the score and
    text rules, permissions recorded only on change, withdrawals; no photo
    selectable without the guest's opt-in (pending, rejected, archived,
    organiser, other-event photos refused too); another tenant's event and
    a locked member's unassigned event 404, a `SUPER_ADMIN` save 403; the
    logo's folder, URL and size; shareable = every condition, a guest's or
    organiser's withdrawal, a rejection or an archive each removing the
    photo; the list, the CSV (formula cells defused) and the download
    links; the super admin routes 404 for tenants; the request email's
    recipients and content, once per event even with two sweeps (or two
    requests) racing, never for cancelled, draft, future, too old,
    archived or answered events, nor with the flag off.
  - **The full event update** (`tests/event-full-update/full-update.test.ts`):
    a whole edit (event fields, days moved, added and removed, tickets,
    questions, program and items, the album's opening) lands at once, unchanged
    rows unwritten; removed rows archived, never deleted; two days swapping
    labels; a save with nothing changed writes nothing; each part's refusal
    (blank title, item off its day, a day moved without its item, a past
    day, no venue, capacity, the deadline, unknown ids, a duplicate label, a
    ticket price, an answer type, a missing item day, a malformed list,
    ticketing off, the custom-questions tier) leaves every row as it was; a
    database refusal mid-save rolls back what was written; another tenant
    and a locked member 404. The date rules on the per-part endpoints and
    materialize (`tests/validation/day-and-item-dates.test.ts`).
  - **Guest limits under concurrency** (`tests/guest/guest-limit-serialised.test.ts`):
    restore refused at the plan's limit (a plus-one allowed), and two adds
    or two imports racing for the last place: one lands, one is refused.
  - **Tier limits above 2 GB** (`tests/subscription/memory-hub-bytes-bigint.test.ts`):
    5 GB saved and returned as a number by the tier admin, its list and
    `/me`; an event holding 3 GB reported against it; the tier admin's
    422s for byte counts and guest export. `feedbackGiven` on the events
    list (`tests/feedback/events-list-feedback.test.ts`).
  - **Programs and invites under their URL** (`tests/tenant-scope/program-invite-url-scope.test.ts`):
    every `/program/:id` and `/invites/:id` route 404s, writing nothing, for
    the same tenant's other event's record, another tenant and a locked
    member's unassigned event; and works under the right URL. The wizard's
    draft question options held to the same rule (`tests/validation/bad-values-coded.test.ts`).
  - **Memory Hub routes under their URL** (`tests/memory-hub/memory-hub-url-scope.test.ts`):
    every `/:id` and `/:hubId` route 404s, writing nothing, for the same
    tenant's other event's hub, another hub's item and another tenant; and
    still works under the right URL. Coded 422s for bad question options,
    Memory Hub opening times and program visibility on every path
    (`tests/validation/bad-values-coded.test.ts`).
  - **Memory Hub download** (`tests/memory-hub/memory-hub-download.test.ts`):
    exactly the approved, live items by public id (never pending, rejected,
    archived or another folder), videos only with the flag on, the signed
    URL re-signed and its 30-minute expiry, safe zip names, 200 photos in
    three parts under the URL budget, the file-count and size budgets, the
    flag, other tenants and the assignment lock, and the per-event rate
    limit counting successes only.
  - **Memory Hub share-link gallery** (`tests/memory-hub/memory-hub-share-gallery.test.ts`):
    exactly the fields the page uses, with no uploader name (guest or
    organiser), host name or hub title/description anywhere; videos
    only with `memoryHubVideo` on; "This link isn't active." for an
    unknown token, and exactly the same 404 for a plan without Memory Hub
    (`findByTier` stubbed, so the shared tier rows are never touched). The
    600-per-IP limit itself is not tested. Guest-view's limits
    (`tests/memory-hub/memory-hub-guest-view-rate-limit.test.ts`): the
    hashed per-invite key, one invite refused past 60 while another on the
    same IP is not, and the IP refused after 100 failures; the same for
    the guest's Program tab (`tests/rsvp/rsvp-program-rate-limit.test.ts`).
    The public event view's 600 is not tested. Registration's limits
    (`tests/public-events/registration-rate-limit.test.ts`): a 300-person
    office's ~450 requests from one IP never refused, then refused past
    500; the ~180-request burst on one link never refused, then refused
    past 300; and the per-email limit.
  - **RSVP deadlines** (`tests/rsvp/rsvp-deadline-same-day.test.ts`): a
    deadline on a one-day event's own date (the day ending 14:00) accepted
    by update, the full update and materialize, the day after refused; a
    date-only deadline stored as the end of its day, and today's not "in
    the past" at create; a deadline of today stored as its midnight still
    open to RSVP submit and the guest page, yesterday's closed; reminders
    through the end of the deadline's day.
  - **Registration status codes**
    (`tests/public-events/registration-status-codes.test.ts`): each
    `registration.code` with its message (NOT_PUBLISHED through the
    organiser's settings), open with a deadline of today, and a closing date
    on the deadline's own day in either form.
  - **Questions at registration**
    (`tests/public-events/registration-answers.test.ts`): the view lists
    the live questions as RSVP does; answers stored on the registrant's
    invite and shown by the guest details and the export; a missing
    required answer (`RSVP_ANSWER_REQUIRED`, at RSVP too), an unknown or
    archived or other event's field (`RSVP_ANSWER_UNKNOWN_FIELD`), a wrong
    type (`RSVP_ANSWER_INVALID`) and a malformed list each refused, creating
    no one; a DROPDOWN answer outside its options (`RSVP_ANSWER_INVALID`)
    and the same question twice (`RSVP_ANSWER_DUPLICATE`, was a 500)
    refused at registration and at RSVP alike; a repeat registration stores
    no second answers; a CHECKBOX answer other than "true" or "false"
    refused at both, and a CHECKBOX answer not sent storing and returning
    nothing.
  - **Guest import, comments and unreadable files**
    (`tests/guest/guest-import-unreadable.test.ts`): a real Excel workbook
    with a note in the layout that crashed (`fixtures/guest-list-with-note.xlsx`,
    absolute comment Targets) imports every guest, as do comments in a
    subfolder and a renamed VML drawing, and Excel's own layout still does;
    a non-workbook, a damaged workbook, a zip with no sheets and a broken
    CSV are each 422 `GUEST_IMPORT_UNREADABLE_FILE` with nothing checked or
    written; a small upload unpacking just past either cap and inside the
    other (one part past 3 MB, or parts under it together past 4 MB) is the
    same 422 with nothing written, while a real 2,000-row list unpacks well
    under them and imports every guest; the template has no comments, its notes are on an Instructions
    sheet after Guests, and it imports as-is. Time and memory for 300 and
    2,000 rows: `tests/perf/import-timing.test.ts`, opt-in
    (`MEASURE_IMPORT_TIMING=1`).
  - **Archived-event media retention**
    (`tests/media-retention/media-retention.test.ts`, the worker's
    `destroyAsset` mocked since Round B): archiving records `archivedAt`; at 29 days
    nothing is deleted, past 30 every item's file goes (any status, each by
    its resource type), the rows are kept purged and archived, and the event
    and its cover stay; a restore before the purge cancels it, one after
    brings the event back without its media and a purged item can't be
    restored; two sweeps racing delete each file once, in one purge and one
    attempt, and two attempts at one purge at the same moment run once (the
    lease; the two-sweep test alone doesn't catch a broken lease, since the
    sweep skips a leased purge before taking it); a refused item, or a whole refused batch, is recorded and only
    it retried by the next sweep; the reminder once, through the layout,
    with its button, also with two sweeps racing, never for a restored event,
    one with nothing to download or one not yet due; the super admin purge
    recorded with who, the global 404 for a tenant admin, an event admin and
    another tenant, `EVENT_NOT_ARCHIVED` and `MEDIA_PURGE_ALREADY_STARTED`;
    the migration's backfill giving an old archived event the migration's
    time, so its first sweep purges and reminds nothing; restoring past the
    plan's event limit 403 `EVENT_LIMIT_REACHED` (free-trial wording with
    payments off), as creating is; the archived list, detail, Memory Hub
    and download readable with the dates, a write still 404, another tenant
    404; an archived event private to its guests at once (the share link
    byte for byte an unknown one's 404, guest-view `{ available: false }`,
    upload signature and save 404 in neutral words with a late upload's
    file removed, a file in another event's folder never touched, the
    organiser still reading it); `archiveMediaPurge` off: no reminder, no
    purge, no retry, the super admin 422 `ARCHIVE_MEDIA_PURGE_OFF`, no
    `mediaPurgeAt`, `archivedAt` still recorded, and back on, the work done;
    off past the 30 days and then on: the reminder first, giving a date a
    week on, which `mediaPurgeAt` reports, nothing deleted six days later,
    purged after seven; an event with nothing to download purged at 30 days
    with no reminder; the guest's invitation for an archived event 410 "This
    event is no longer available." with nothing of the event in it, an RSVP
    change refused with nothing written, the Program tab unavailable, and
    restoring opening it again. Each guarantee was shown to fail with its
    fix reverted (2026-10-26).
  - **Document fields** (`tests/guest-document/guest-documents.test.ts`,
    Cloudinary's private upload mocked, deletes through the worker to the
    fake Cloudinary since Round B, the signed link built for real): a PDF stored privately in the event's documents folder
    and every allowed type (PDF, JPG, PNG, XLSX) accepted by content; a
    renamed executable, a PNG called .pdf, a macro workbook as .xlsx or
    .xlsm, and a CSV (as .csv, with or without a BOM, or as .xlsx) refused
    with nothing stored; a question's type changed to or from DOCUMENT
    refused with 409 `RSVP_FIELD_TYPE_LOCKED` once it has answers, on both
    edit paths, and allowed while it has none (a blank answer is none);
    exactly 5 MB taken, one byte more 413; a required question
    without a file `DOCUMENT_REQUIRED` (a decline fine); another guest's,
    another event's, a deleted and an unknown document
    `DOCUMENT_REFERENCE_INVALID`; a replaced file deleted, at upload and at
    RSVP; registration's upload attached to the new registrant, a missing
    one and an invitation's refused; the guest details' `document` and the
    export's "Received"; the link private, 5 minutes, its expiry signed;
    another tenant, a locked member, a vendor, another event and an
    unsubmitted upload 404; storage counted (its own, since Round B);
    files kept on guest removal (Round B), deletion on event deletion and
    by the purge, a refused deletion retried by the storage worker; the 24-hour orphan sweep; file names out of logs and Sentry; the
    flag off (uploads and new questions refused, the question hidden, what
    was received kept, the link 404, an event without documents unchanged).
    Each guarantee was shown to fail with its fix reverted (2026-11-02).
  - **Online days** (`tests/event-day/online-days.test.ts`): an online day
    saved without an address (a venue, address and coordinates sent are
    dropped; the link optional); a non-https, javascript:, bare, credentialed,
    host-less or spaced link and a non-string refused with
    `EVENT_DAY_ONLINE_URL_INVALID`, an unknown type with
    `EVENT_DAY_LOCATION_TYPE_INVALID`, nothing saved; switching back to a
    venue needing one and dropping the link; the full update turning a day
    online and publishing accepting it; an invited guest seeing "Online"
    and the link on their invitation (and the compatibility keys) and the
    Program tab; the public page showing "Online" with the link nowhere in
    the response, and registering emailing it; invitation and reminder
    emails with "Online" and the link; a day saved before Online existed
    (its type null) reading and editing as the venue it was, and a new day
    without a type held to the venue rules. Each guarantee was shown to fail
    with its fix reverted (2026-11-02).
  - **Multi-select fields** (`tests/public-events/multi-select-answers.test.ts`):
    a MULTI_SELECT question saved by POST `.../rsvp-fields` and the full
    update, its options held to `RSVP_FIELD_OPTIONS_INVALID`; answers at
    RSVP and registration stored as a JSON list of trimmed choices,
    returned as a list by submit, `/rsvp/validate` and the guest details
    (both reads), exported joined with "; " (an option holding a comma
    intact), an edit replacing the list and `[]` storing no answer; a
    choice outside the options (part of a comma-holding one, or blank)
    `RSVP_ANSWER_UNKNOWN_OPTION`, a choice twice, text for the question or
    a list for a TEXT one `RSVP_ANSWER_INVALID`, a non-text choice the 400,
    nothing chosen on a required one `RSVP_ANSWER_NONE_CHOSEN` (a decline
    fine), nothing created on any refusal; the type locked to and from
    MULTI_SELECT once answered on both edit paths, free while none chosen.
    Each guarantee was shown to fail with its fix reverted (2026-11-04).
  - **Choice options** (`tests/validation/choice-options.test.ts`), for
    DROPDOWN and MULTI_SELECT alike: a blank or empty option
    `RSVP_FIELD_OPTION_BLANK`, a duplicate (trimmed, ignoring case)
    `RSVP_FIELD_OPTION_DUPLICATE`, one option or none
    `RSVP_FIELD_OPTIONS_TOO_FEW`, each with its message naming the question,
    on create, on changing a saved question's options, on making a text
    question a choice one, on the full update's new and changed questions
    and on the wizard's materialize, nothing written and no event created;
    two or more distinct options saved as sent on every path; a question
    saved before the rule (one option, a blank, a case duplicate, none) kept
    as it is and still saved when re-sent or edited elsewhere; other types
    not checked. Each guarantee was shown to fail with its fix reverted
    (2026-11-04).
  - **Storage rules, Round B** (`tests/storage-retention/storage-retention.test.ts`,
    the fake Cloudinary): a rejected photo deleted 7 days after, not 6,
    through the worker with `invalidate`; approving on day 6 keeping it
    and clearing `deletesAt`; a removed photo deleted at 7 days, one
    restored on day 6 kept, the removed list; approve and restore after the
    claim 409 `MEMORY_ITEM_DELETED`; approvals racing a sweep never both
    approved and deleted; the backfills deleting nothing; documents out of
    the Memory Hub's `usedBytes`; an upload over the allowance 403
    `DOCUMENT_STORAGE_FULL` in guest-safe words with nothing sent; two
    uploads racing for the last space (one stored, the other's file
    requested); the plan's size per document and the 20 MB ceiling;
    `maxDocumentBytes` for guests (null with `documentFields` off); the
    organiser's `documentStorage` and its 80% warning; the tier admin's
    validation and `/me`; the migration's per-tier figures; a guest
    archived and restored before the finish keeping their documents, an
    archived guest, invite and question losing them at the finish (not
    before, once) while live guests keep theirs; `documentCount`; a
    restore between the sweep's read and its claim keeping them; cancel
    recording `cancelledAt`; a cancelled event's documents surviving 29
    days and going on day 30 after the reminder, archived guests' included;
    the reminder's content; a finished event's surviving 89 days and going
    at 90 after its reminder; whichever deletion first; `storageRetention`
    off deleting, emailing and counting down nothing, and switched back on
    after a gap deleting nothing for 7 more days (the resume, its
    `deletesAt` and reminder dates), a regular sweep never resuming.
    Guest documents and the archived-media purge suites now observe the
    worker's single deletes. Each guarantee was shown to fail with its fix
    reverted (2026-11-06).

  Everything else has no backend test: event CRUD and lifecycle, guests
  and import, invite sending and reminders, check-in, tickets and
  payments, subscriptions and Event Pass, vendor spaces beyond
  membership, and tier enforcement. The frontend has Vitest
  unit/integration specs (`ng test`, jsdom, HTTP via
  `HttpTestingController`, Firebase stubbed): thorough on auth and
  session handling — the interceptor, trusted-device bootstrap and
  exchange, logout, the idle timeout and cross-tab activity, the auth
  modal, role and tier guards — plus tier gating, check-in, reminders,
  the control center's send/upgrade paths, the Event Pass panel,
  tenant navigation/routes and the vendor space list, and the event
  wizard's day venues, program item days and required fields, program
  visibility, guest-facing day venues, RSVP contact editing, the public
  registration page (each link and registration state, open days,
  plus-ones up to the allowance, refusals placed by code, never reading
  a token from the response), the organiser's registration settings panel
  (status at a glance, the cap against the plan's limit, the closing
  date, domains, open days, sending only what changed), registrants in
  the public control centre's guest list and its WhatsApp share, and
  plus-one allowances on Add Guest, guest details and the guest list. Most screens and
  services have no spec, and nothing runs in a real browser: the
  cross-tab, tab-freezing and Android behaviours in particular are
  verified only by a manual browser run.
- **Events have no timezone.** Every event is implicitly UTC: "23:59:59"
  on a deadline means 23:59:59 UTC for a guest anywhere, so for a UTC+2
  audience it passes at 01:59 the next morning, and for a UTC−8 audience
  mid-afternoon on the stated day. Guest-facing dates are correct (they are
  the calendar dates the organiser picked); only the *instant* a deadline
  passes is off. An `Event.timezone` would fix that and would not change how
  stored dates read back.
- **The venue compatibility keys are kept.** The Event venue columns are
  dropped (see "Venue"), but `/rsvp/validate`'s `event.location`/`address`
  and coordinates, filled from the first day's venue, are still sent. The current frontend reads
  none of them. Remove them once no deployed client does.
- **Check-in by QR is not built.** The check-in endpoint already accepts an
  `inviteToken` in place of a `guestId`, so a scanner is a second input, not a
  second feature — but nothing renders a code yet, and a plus-one's invite
  token is never given to anyone.
- **Storage, still open after Round B**: covers uploaded before their
  event exists stay in the tenant's cover folder rather than a reserved
  event id (decided); the frontend still posts its own fields rather than
  `params`, so the upload notification stays off; a deleted event's
  feedback logo is kept, and its saved Memory Hub media waits the 30 days
  (both decided). The document allowance is 500 MB / 5 MB on every tier
  until the owner sets per-tier figures.
- **Storage rules need their frontend half** (backend
  `feature/storage-rules`): the countdown (`deletesAt`) on rejected and
  removed Memory Hub items and a removed list (`?removed=true`) to
  restore from, `MEMORY_ITEM_DELETED` placed; the warning with
  `documentCount` before archiving a guest; the event's
  `documentStorage` (used, allowance, the 80% warning, `deletesAt`); the
  upload refusing a file over `maxDocumentBytes` before sending it and
  showing `DOCUMENT_STORAGE_FULL`; the two plan settings on the super
  admin's tier screen. Remove this entry once built.
- **Custom tiers need their frontend half** (backend
  `feature/custom-tiers`): the super admin's custom tier screens (list,
  create, edit, retire), assigning one on a tenant (with the end date and
  the subscription confirmation on 409 `CUSTOM_TIER_ACTIVE_SUBSCRIPTION`),
  the requests list and reply, templates and grants, and the per-tenant
  audit log; the tenant's request form; `customTier` on `/me` and
  `/api/subscriptions` shown as the plan (name, limits, end date, no
  payment) on the Subscriptions page and wherever a plan is named;
  `guestLimit.planName`; a granted event's badge (`eventGrantId`); an
  event's features shown and locked from its `plan.settings` (not `/me`'s);
  the audit log's next page sent with `beforeId`; a new template's cover
  through the ordinary uploader (no `eventId`). Remove this entry once
  built.
- **Grants to chosen tenants are delivered in the request**, one copy at a
  time (at most 200 tenants a request). Fine at pilot scale; a large list
  could outlast the hosting's request timeout (the copies already made
  stay, and choosing the rest again delivers only those).
- **Existing super admin writes through organiser routes are recorded as
  `API_WRITE`** (method, path, field names), not as named actions with
  before and after: a later change can give any of them its own entry.
- **A template's own share links work like any event's.** A super admin who
  makes a template public and copies its share link (or its Memory Hub's)
  can show it to anyone with that link; nothing lists it. Not refused, on
  purpose: previewing a template is the super admin's choice.
- **A template's date is fixed.** A grant to all whose first date has
  passed records FAILED for each later sign-up rather than moving the date;
  make a new grant with a later date.
- A deferred technical debt register tracks tenant-isolation and
  restore-path gaps in modules that have no UI yet. **Read the relevant
  section before building any feature that makes them reachable** —
  fixing them inside the feature build is far cheaper than retrofitting.
- **CANVAS designs (EG-64)** leave for later rounds: an image uploaded in
  the editor and not
  saved within 7 days is swept, so a design left longer must re-upload it
  (the save says `UPLOAD_NOT_FOUND`); and an image's pixel size isn't checked against the 1600px the browser shrinks
  to.
- **The design clean-up migration is pending** (branch
  `chore/design-cleanup-migration`, not merged): it deletes TEMPLATE rows,
  drops `templateId`, `templateVersion`, `overrides`, the TEMPLATE enum value
  and `dragDropBuilder`. It waits for `scripts/sql/design-cleanup-check.sql`
  on each environment. Until it is deployed the code tolerates TEMPLATE rows
  (see "Invitation designs").
- **Link previews need the share hosts set up** (DNS, Render custom domains,
  `SHARE_BASE_URL`; see "Link previews and share links"); until then every
  link previews as the site's default. The frontend still builds the Memory
  Hub's share link itself, and the personal `/rsvp?token=` link in emails
  stays on the frontend, so neither gets the event's preview. One IP's 600
  previews per 5 minutes is in-memory and per instance, and a preview tool
  fetching from few addresses at scale could reach it (it then shows the
  default, never an error).

---

## 9. Known decisions for later

Decided, not yet built. Do not build them early, and do not build
anything that contradicts them.

- **Drop `Ticket.price`** (the decimal), deprecated by ticket sales Round A:
  `priceCents` is the source of truth, and the old column is only written in
  step for the invitation purchase path. Drop it (and `isAvailable`, which
  follows `status`) once Round B has removed that path.

- **Cover photo vs invitation design:** superseded in EG-64 Round 6
  (2026-11): outside the event the design's rendered card comes first, in
  invite emails and link previews, and the cover image is the preview only
  when there is no card (see "Link previews and share links"). It once
  said the cover would be the image outside the event and the design the
  one inside; revisit it here if that is wanted again.
