# e-velope public API (v1)

The public API gives read access to e-velope's public data: upcoming
events that organisers have chosen to show on e-velope's website, and the
vendors listed there, and the videos of the Get Started Guide. It is what
e-velope's own website uses. Every route
answers with public data only. One route, [`POST /track`](#post-track), counts
a view or a click.

Base URLs:

| Environment | Base URL |
|---|---|
| Production | `https://prod.api.e-velope.co.za/public/v1` |
| Staging | `https://e-velope-staging.onrender.com/public/v1` |
| Development | `https://dev.api.e-velope.co.za/public/v1` |

## Keys

Every request carries an API key in the `X-Api-Key` header. Keys are made by
an e-velope super admin, who sees the full key once, when it is made; e-velope
stores only a hash of it.

There are two kinds of key:

- **Publishable** (`evl_pk_…`), available now. For use in a browser, on a
  website. It reads public data only, so it is not a secret: it may sit in a
  website's code. It works only from the websites (origins) it names.
- **Secret** (`evl_sk_…`), reserved for server-to-server integrations. Not
  available yet.

### Origins

A publishable key names the exact origins it may be used from, such as
`https://www.e-velope.co.za` (scheme, host and port; no path, no trailing
slash). The request's `Origin` header must be one of them exactly. A request
without an `Origin` header is refused, because a publishable key is meant for
browsers. Only e-velope's own websites can be named today: the API's
cross-origin (CORS) rules allow no other origin.

### Rate limits

Two limits apply to every key, per minute, and both must hold:

- **Per visitor:** 60 requests a minute from one IP address on one key, so
  that one visitor can't use up a website's budget.
- **Per key:** the key's own limit, across all its visitors: 10,000
  requests a minute by default, set per key by e-velope.

[`/places/suggest`](#get-placessuggest) has a tighter limit per visitor of its
own, 30 a minute, apart from those 60.

Requests refused for a missing or wrong key or origin don't count. Over a
limit, the answer is a `429` with the code `API_KEY_RATE_LIMITED`. The
`RateLimit-*` headers (IETF draft) give the per-visitor limit and what is
left of it.

## Requests and answers

Every route is a `GET`, but [`POST /track`](#post-track). Parameters go in the
query string. Answers are JSON:

```json
{ "status": "ok", "data": … }
```

Lists also carry a `page` beside `data`:

```json
{ "status": "ok", "data": [ … ], "page": { "page": 1, "pageSize": 25, "total": 73 } }
```

Lists are always paged: `page` counts from 1 (default 1), and `pageSize` is
1 to 100 (default 25). A page past the end is an empty `data` with the
`total`.

Dates and times are ISO 8601 strings in UTC. A day's `date` is midnight UTC
of that calendar day. Its `startTime` and `endTime` are the times the
organiser entered, stored as UTC ("19:00" is `…T19:00:00.000Z`): show them
as they are, without converting them to a time zone.

### Errors

```json
{ "status": "error", "message": "…", "code": "…" }
```

| Status | Code | When |
|---|---|---|
| 400 | (none) | A parameter can't be read. The message says which. |
| 401 | `API_KEY_REQUIRED` | No `X-Api-Key` header. |
| 401 | `API_KEY_INVALID` | The key is wrong, revoked, or not a publishable key. |
| 403 | `API_KEY_ORIGIN_NOT_ALLOWED` | No `Origin` header, or not one of the key's origins. |
| 403 | (none) | A browser `Origin` the API's CORS rules don't allow. |
| 404 | (none), message `Route not found` | The route doesn't exist, or the feature is switched off on this environment. |
| 404 | `PUBLIC_EVENT_NOT_FOUND` | No event on the website has that `ref`, for any reason. |
| 404 | `PUBLIC_VENDOR_NOT_FOUND` | The vendor doesn't exist or isn't shown on the website. |
| 404 | `VENDOR_PAGE_UNAVAILABLE`, message `This site is currently unavailable.` | No vendor page is available under that name, for any reason. |
| 400 | `TRACK_INVALID` | A beacon's body can't be read. The message says which field. |
| 404 | `TRACK_SUBJECT_NOT_FOUND` | A beacon names an event or vendor that isn't public there. |
| 429 | `API_KEY_RATE_LIMITED` | A rate limit was reached. Try again in a minute. |
| 503 | `PLACES_UNAVAILABLE` | The place search isn't available right now. Everything else still works. |

### Caching and how fresh answers are

Successful answers carry `Cache-Control: public, max-age=60` and
`Vary: X-Api-Key`. The server also keeps each answer for up to 60 seconds
(place suggestions for up to a day).
So a change (an event taken off the website, a vendor hidden, a plan
changed) can take **up to about 2 minutes** to show: up to 60 seconds on the
server, then up to 60 in a browser or shared cache. Every rule is checked
afresh on each search the server runs.

Coordinates in a request are rounded to 2 decimal places (about 1 km)
before the search, so nearby points share answers.

## Routes

### `GET /ping`

Checks that a key works from where it is called. Reads nothing.

```json
{ "status": "ok", "data": { "ok": true } }
```

Not cached (`Cache-Control: no-store`).

### `GET /guide`

The Get Started Guide: short videos that show how e-velope works, in
folders. No parameters, and not paged. Folders and their videos come in the
order to show them. A folder may have no videos yet (`videos` is empty).

```json
{
  "status": "ok",
  "data": [
    {
      "id": "cmz1…",
      "name": "Getting started",
      "description": "Set up your first event.",
      "videos": [
        {
          "id": "cmz2…",
          "title": "Create an event",
          "description": null,
          "durationSeconds": 61,
          "width": 1080,
          "height": 1920,
          "posterUrl": "https://res.cloudinary.com/….jpg",
          "posterSrcSet": "https://res.cloudinary.com/….jpg 320w, https://res.cloudinary.com/….jpg 640w, https://res.cloudinary.com/….jpg 960w",
          "playbackUrl": "https://res.cloudinary.com/….mp4",
          "fallbackUrl": "https://res.cloudinary.com/….mp4"
        }
      ]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `description` | Plain text, may have line breaks, or `null`. |
| `durationSeconds` | Whole seconds, or `null` when it isn't known. |
| `width`, `height` | The original's size in pixels, for its shape (many are upright), or `null`. |
| `posterUrl` | A still picture to show before it plays, at most 640 pixels wide, in the best format the browser takes (AVIF, WebP or JPG). |
| `posterSrcSet` | The same picture 320, 640 and 960 pixels wide, ready for an `<img srcset>`: give the `<img>` a `sizes` and use `posterUrl` as its `src`. Never wider than the video, so a narrow video has fewer or smaller sizes. Upright videos keep their shape. |
| `playbackUrl` | The video, in the best format the browser asking for it plays. Use it first. |
| `fallbackUrl` | The same video as an H.264 MP4, which every browser plays. |

Use these addresses exactly as they are: any other size or format
in them may be refused.

This route works even while the events and vendor routes are switched off.

### `GET /events`

Upcoming events shown on e-velope's website. An event is listed only while
all of these hold:

- the organiser made it public and switched "Show on e-velope's website" on;
- it is published, not cancelled, and at least one of its days hasn't
  ended yet (a multi-day event stays listed until its last day ends);
- its organisation is active and its plan includes showing events on
  e-velope's website.

Parameters, all optional:

| Parameter | Meaning |
|---|---|
| `q` | Text. Each word must match the event's name, description, or one of its days' venue name or area. Case and accents don't matter. Up to 10 words. |
| `latitude`, `longitude` | Together: the visitor's location, in degrees. Adds the distance to each event and, without `q`, orders by it. |
| `region` | Text matched against the days' areas (each word must match). Not with `latitude` and `longitude`. |
| `page`, `pageSize` | Paging, as above. |

The order:

- **With a location and no `q`:** nearest first, by the nearest of the
  event's days that haven't ended, in rings of 10, 30, 50 and 100 km and
  then everything further. Within a ring, the soonest first. Events with no
  distance (online only, or no venue location) come after all the others,
  soonest first.
- **With `q`:** soonest first. A search replaces the distance order; the
  distance is still given when a location is sent.
- **Without a location** (or with `region`): soonest first.

"Soonest" is the start of the event's next day that hasn't ended.

Each event:

```json
{
  "id": "cmy0…",
  "name": "Jazz on the Lawn",
  "cardImageUrl": "https://res.cloudinary.com/…/cover.jpg",
  "url": "https://www.e-velope.co.za/register?token=…",
  "websitePath": "/upcoming-events/jazz-on-the-lawn-k7f2q",
  "format": "IN_PERSON",
  "admission": "REGISTRATION",
  "days": [
    {
      "label": "Day 1",
      "date": "2027-02-14T00:00:00.000Z",
      "startTime": "2027-02-14T18:00:00.000Z",
      "endTime": null,
      "locationType": "VENUE",
      "venueName": "Kirstenbosch",
      "area": "Newlands, Cape Town",
      "ended": false
    }
  ],
  "distanceKm": 8,
  "ringKm": 10
}
```

| Field | Meaning |
|---|---|
| `id` | The event's id. |
| `name` | Its name. |
| `cardImageUrl` | Its card picture (its cover, else its invitation design's card), or `null` (show a default). |
| `url` | Its public page, where people register or buy tickets. Link to it as it is. |
| `websitePath` | The path of its own page on e-velope's website. What follows `/upcoming-events/` is its `ref`, for [`GET /events/:ref`](#get-eventsref). |
| `format` | `IN_PERSON`, `ONLINE`, or `MIXED` (some days of each). |
| `admission` | `TICKETS` (a paid event), `REGISTRATION` (free; a day not yet ended takes registrations), or `FREE`. The page shows whether registration or sales are open right now. |
| `days` | Every day of the event, earliest first, including days that have `ended`. `locationType` is `VENUE` or `ONLINE`. `venueName` and `area` ("Suburb, City") are `null` for an online day, and either may be `null` for a venue day. |
| `distanceKm` | Whole kilometres to the nearest day that hasn't ended. Only with a location, and only when the event has one. |
| `ringKm` | The ring that distance is in: 10, 30, 50, 100, or `null` beyond 100 km. Only with `distanceKm`. |

Never included: street addresses, exact coordinates, online meeting links,
the organisation, or any other id.

### `GET /events/:ref`

One event, for its own page. `ref` is the end of the event's `websitePath`,
for example `jazz-on-the-lawn-k7f2q`: the event's name, then a short id. The
short id alone finds the event, and never changes.

`data` is the event exactly as in [`GET /events`](#get-events) (without a
distance), and:

| Field | Meaning |
|---|---|
| `ref` | Its current `ref`. |
| `hostName` | Who hosts it, or `null`. |
| `description` | Its description, plain text, or `null`. |

`url` is where people register or buy tickets.

**When the `ref` isn't the current one** (the event was renamed, or the
letter case differs) but its short id is right, the answer is a `200` with
only the current one:

```json
{ "status": "ok", "data": { "redirectTo": "jazz-in-the-park-k7f2q" } }
```

Send the visitor to `/upcoming-events/<redirectTo>`.

An event has a page only while `GET /events` lists it. Otherwise, whatever
the reason, the answer is a `404 PUBLIC_EVENT_NOT_FOUND`.

### `GET /vendors`

Vendors shown on e-velope's website, found by the same search the e-velope
app uses. A vendor is listed only while it is listed by its owner and not
archived, its organisation is active, and its organisation's plan includes
both the vendor marketplace and listing on e-velope's website.

Parameters, all optional:

| Parameter | Meaning |
|---|---|
| `q` | Text. Each word must match the vendor's name, description, or the name of one of its services. Case and accents don't matter. |
| `category` | One or more service categories (see `/categories`), repeated or comma-separated. A vendor matches when one of its services is in any of them. |
| `latitude`, `longitude` | Together: nearest first, with each vendor's distance. |
| `region` | Text matched against the vendor's area. Not with `latitude` and `longitude`. |
| `radius` | Kilometres, a hard limit (at most 200). Only with `latitude` and `longitude`. |
| `page`, `pageSize` | Paging, as above. |

The order: with a location, nearest first (the same rings as events, with
`distanceKm` and `ringKm`); otherwise by name. `q`, `category` and `region`
only filter.

Each vendor:

```json
{
  "id": "cmx9…",
  "name": "Bloom & Co",
  "description": "Wedding and event flowers.",
  "area": "Claremont, Cape Town",
  "latitude": -33.98,
  "longitude": 18.46,
  "isVerified": true,
  "imageUrl": "https://res.cloudinary.com/…/space.jpg",
  "email": "hello@example.co.za",
  "phoneNumber": "+27…",
  "website": "https://example.co.za",
  "pageSlug": "bloom-and-co",
  "vendorServices": [
    {
      "id": "…",
      "name": "Bridal bouquets",
      "category": "FLORISTRY",
      "description": "…",
      "operatingSchedule": [{ "day": "MONDAY", "open": "08:00", "close": "17:00" }],
      "products": [
        {
          "id": "…",
          "name": "Classic bouquet",
          "description": "…",
          "price": 850,
          "currency": "ZAR",
          "isAvailable": true,
          "images": [
            { "url": "https://res.cloudinary.com/…/bouquet-front.jpg", "position": 0 },
            { "url": "https://res.cloudinary.com/…/bouquet-side.jpg", "position": 1 }
          ],
          "coverImageUrl": "https://res.cloudinary.com/…/bouquet-front.jpg"
        }
      ]
    }
  ],
  "distanceKm": 4,
  "ringKm": 10
}
```

`pageSlug` is the current name of the vendor's own public page while that
page is live, to link to as `/v/<pageSlug>`; `null` otherwise (no page, one
switched off, or a plan that doesn't include it). It is always there, and
follows exactly the rule of [`/vendor-pages/:slug`](#get-vendor-pagesslug): a
name given here is a page available there. After a rename it is the new
name. Like every read it may be up to about 2 minutes old (see Caching), so
a link can briefly lead to a page that has just become unavailable.

`imageUrl` is the vendor's own picture, or `null`. A service has no
picture. Each product has `images`, its pictures in the vendor's order
(`position` 0, 1, 2 …, at most 20; `[]` when it has none), and
`coverImageUrl`, the first picture's `url` or `null` (show a default).
`operatingSchedule` is the service's hours: a list of `{ day, open, close }`
(`MONDAY` to `SUNDAY`, `HH:MM`); a day not listed is closed, `[]` is
closed every day, and `null` means the vendor hasn't set hours.

`latitude` and `longitude` are rounded to 2 decimal places (about 1 km).
`email`, `phoneNumber` and `website` are there only when the vendor chose to
show them. `distanceKm` and `ringKm` only with a location. Never the street
address or the organisation.

### `GET /vendors/:id`

One vendor's public profile: the same fields as in `/vendors` (`pageSlug`
included), under the same rules. Optional `latitude` and `longitude` add `distanceKm` and `ringKm`. A
vendor that doesn't exist or isn't shown on the website is a `404` with the
code `PUBLIC_VENDOR_NOT_FOUND`.

### `GET /categories`

The vendor service categories, with labels, for a filter:

```json
{ "status": "ok", "data": [ { "value": "CATERING", "label": "Catering" }, … ] }
```

### `GET /vendor-pages/:slug`

A vendor's public page, a small website of its own, by its name (the
`<name>` in `go.e-velope.co.za/v/<name>`): lowercase letters, numbers and
hyphens, 3 to 60 characters. A page is a premium plan setting, switched on
by the vendor's organisation.

Every rule is checked each time the server reads the page:

- the vendor has switched its page on;
- the vendor's organisation's plan includes a vendor public page;
- the vendor is listed and not archived, its organisation is active and not
  suspended, and its plan includes the vendor marketplace (the app's own
  rules for finding a vendor).

**Available:**

```json
{
  "status": "ok",
  "data": {
    "slug": "platinum-visuals",
    "url": "https://go.e-velope.co.za/v/platinum-visuals",
    "vendor": {
      "id": "…", "name": "Platinum Visuals", "description": "…",
      "area": "Claremont, Cape Town", "isVerified": false, "imageUrl": "…",
      "email": "…", "phoneNumber": "…", "website": "…",
      "vendorServices": [
        {
          "id": "…", "name": "Wedding photography", "category": "PHOTOGRAPHY", "description": null,
          "operatingSchedule": [ { "day": "MONDAY", "open": "08:00", "close": "17:00" } ],
          "products": [
            {
              "id": "…", "name": "Full day", "description": null, "price": 15000, "currency": "ZAR",
              "isAvailable": true, "coverImageUrl": "…",
              "images": [ { "url": "…", "position": 0 } ]
            }
          ]
        }
      ]
    }
  }
}
```

`vendor` is the same profile as `/vendors/:id`, but with the area only: no
`latitude`, `longitude`, `distanceKm`, `ringKm` or `pageSlug` (the page's
name is `slug`). `email`, `phoneNumber`
and `website` are there only when the vendor chose to show them.
`operatingSchedule` is null for a service without hours. `url` is the link
to share.

**An earlier name.** A vendor that renamed its page keeps its old names, and
no other vendor can take them. An old name (or the name in other letter
case) answers with the current one, to redirect to:

```json
{ "status": "ok", "data": { "redirectTo": "platinum-visuals" } }
```

**Unavailable.** An unknown name, a page switched off, a plan that doesn't
include it (one that lapsed after the page was on included), a hidden or
archived vendor, or a suspended organisation all give exactly the same
answer, with nothing about the vendor:

```json
{ "status": "error", "message": "This site is currently unavailable.", "code": "VENDOR_PAGE_UNAVAILABLE" }
```

Show that message as it is. Nothing is deleted when a page becomes
unavailable: it comes back as it was once the vendor's plan or switch
allows it again. Like every read, an answer may be up to about 2 minutes
old (see Caching).

### `POST /track`

Counts one view or click, so organisers and vendors can see what their
listing brings them. Send it from the visitor's browser when the page opens
or the link is clicked. e-velope keeps daily totals only: nothing about the
visitor is stored, no cookie is set, and no visitor id is sent or made.

```json
{ "subjectType": "VENDOR", "subjectId": "cmx9…", "metric": "CLICK_WEBSITE", "source": "WEBSITE" }
```

| Field | For an event | For a vendor |
|---|---|---|
| `subjectType` | `EVENT` | `VENDOR` |
| `subjectId` | Its `id`, or the token in its page's address | Its `id` |
| `metric` | `VIEW`, `CLICK_REGISTER`, `CLICK_TICKETS` | `VIEW`, `CLICK_WEBSITE` |
| `source`, where it happened | `WEBSITE`, `EVENT_PAGE` | `WEBSITE` (its profile there), `VENDOR_PAGE` (its `/v/` page), `APP_DISCOVERY` |

The answer is `204` with no body, also when nothing was counted: known bots
and repeats are left out quietly. A repeat is the same visitor address
doing the same thing to the same event or vendor within 10 minutes, whatever
the source.

**Don't report** an event or vendor appearing in a list, or a share link
(`/e/…`, `/v/…` on the share host) being opened: the server counts those
itself.

**Who may send it.** With an `X-Api-Key`, the same rules as every other
route. e-velope's own sites may leave the key out; their `Origin` is
checked instead. The limit is 120 a minute from one IP address, apart from
the 60 for reads; with a key, beacons count towards the key's own limit.

**Refused:** `400 TRACK_INVALID` for a field or a combination not in the
table; `404 TRACK_SUBJECT_NOT_FOUND` when the event or vendor doesn't exist
or isn't public at that `source` (not listed on the website, its page not
live), whatever the reason. The answer to that may be up to a minute old.

Use `fetch` with `keepalive`, so a click that leaves the page is still sent,
and ignore the result:

```js
fetch(`${base}/track`, {
  method: 'POST',
  keepalive: true,
  headers: { 'Content-Type': 'application/json', 'X-Api-Key': key },
  body: JSON.stringify({ subjectType, subjectId, metric, source }),
}).catch(() => {});
```

(`navigator.sendBeacon` can't send the key.)

### `GET /places/suggest`

Places in South Africa matching what a visitor has typed (a suburb, town,
street, address or landmark), with their coordinates, to search events and
vendors from.

| Parameter | Meaning |
|---|---|
| `q` | Required. The text typed so far, at least 2 characters (else a `400`). Case and extra spaces don't matter. |

At most 8, the best match first; `[]` when nothing matches:

```json
{
  "status": "ok",
  "data": [
    { "id": "here:cm:namedplace:…", "label": "Claremont, Cape Town, Western Cape, South Africa", "lat": -33.98056, "lng": 18.46528 }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | The place's id, to tell items apart. No route takes it. |
| `label` | Its full name, to show as it is. |
| `lat`, `lng` | Its coordinates, in degrees. |

To search from a place, send its `lat` as `latitude` and its `lng` as
`longitude` to [`/events`](#get-events) or [`/vendors`](#get-vendors): those
routes don't read `lat` and `lng`.

The limit is 30 a minute from one IP address, apart from the 60 for other
reads; it counts towards the key's own limit too. Wait for a pause in the
typing (about 300 ms) before asking. The server keeps each answer for up to
a day.

**When it isn't available** the answer is a `503` within about 3 seconds:

```json
{ "status": "error", "message": "Place search isn't available right now. Please try again in a moment.", "code": "PLACES_UNAVAILABLE" }
```

## The website's sitemap

Not part of this API, and needs no key: `GET /sitemaps/website.xml` on the
share host (production: `https://go.e-velope.co.za/sitemaps/website.xml`)
lists the website's own pages (each feature's page included), every live vendor page and every event on the
website, for search engines. It is rebuilt at most once an hour.

## Availability

The events routes and the vendor routes (vendor pages included) can each be
switched off on an environment. While they are off they answer `404 Route not found`, whatever
the key. `GET /guide` is always on.
