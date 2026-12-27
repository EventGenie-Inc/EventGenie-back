import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { publicApiGuard } from './api-key.middleware.js';
import { discoverVendor, discoverVendors } from '../vendor/vendor-discovery.js';
import { vendorCategoryList } from '../vendor/vendor-categories.js';
import { guideService } from '../guide/guide.service.js';
import { websiteIdOf } from '../public-website/event-ref.util.js';
import { findPublicEvent, listPublicEvents } from '../public-website/public-events.service.js';
import { parsePublicEventQuery, parsePublicProfileLocation, parsePublicVendorQuery } from '../public-website/public-query.util.js';
import { placesGuard, suggestPublicPlaces } from '../public-website/public-places.service.js';
import { cachedPublicAnswer, publicCacheKey, setPublicCacheHeaders } from '../public-website/public-cache.util.js';
import { recordAction, recordAppearances } from '../analytics/analytics-recorder.js';
import { trackGuard } from '../analytics/analytics-track.middleware.js';
import { parseTrack, resolvePublicSubject } from '../analytics/analytics-track.service.js';
import { publicPageBody, vendorPageService, VENDOR_PAGE_ERROR_CODES, VENDOR_PAGE_UNAVAILABLE_MESSAGE } from '../vendor-page/vendor-page.service.js';

// ─────────────────────────────────────────
//  THE PUBLIC API, /public/v1 (Ticket 18; publicWebsite)
//
//  What e-velope's public website reads, with a publishable key (the
//  X-Api-Key header) and never a sign-in. Off (publicWebsite): 404 for
//  every caller, before any key is looked at. Every route is behind the
//  key gate (api-key.middleware.ts) and only reads, but /track, which has
//  its own (analytics-track.middleware.ts). /places/suggest has the same
//  gate with its own limit per visitor (public-places.service.ts). The full description, for
//  integrators: docs/public-api.md.
//
//  GET /public/v1/ping           proves a key works from where it's called
//  GET /public/v1/guide          the Get Started Guide (Ticket 19; publicWebsite off too)
//  GET /public/v1/events         upcoming events (publicEvents)
//  GET /public/v1/events/:ref    one event's page (publicEvents; Ticket 19)
//  GET /public/v1/vendors        vendors (vendors)
//  GET /public/v1/vendors/:id    one vendor's public profile (vendors)
//  GET /public/v1/categories     the vendor service categories (vendors)
//  GET /public/v1/vendor-pages/:slug   a vendor's public page (vendors; Ticket 21)
//  GET /public/v1/places/suggest places in South Africa, with coordinates (Round 4b)
//  POST /public/v1/track         a view or a click, counted (Round 5)
//
//  /events and /vendors count an appearance for each item they send, an
//  answer from the cache included (analytics-recorder.ts).
//
//  Each answer is public data through an explicit allowlist (STEERING
//  "Guest-facing responses"): the events by public-events.service.ts, the
//  vendors by the in-app discovery engine unchanged, with the WEBSITE
//  audience (vendor-discovery.ts: the organisation's plan has
//  publicVendorListing; never a platform-level vendor), each with pageSlug
//  on top: its public page's name while the page is live, by the same rule
//  as /vendor-pages/:slug (livePageSlug), else null. Successful answers
//  are cached for at most 60 seconds on the server and say
//  Cache-Control: public, max-age=60 (public-cache.util.ts).
// ─────────────────────────────────────────

const router = Router();

// The Get Started Guide (guide.service.ts), with the same key, origin and
// limits as every read. Before the publicWebsite check: the guide is live
// before the rest of the website is (Levy, 27 Dec).
router.get('/guide', ...publicApiGuard, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const folders = await cachedPublicAnswer(publicCacheKey('guide', {}), () => guideService.publicGuide());
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: folders });
  } catch (err) { next(err); }
});

router.use(requireFeature('publicWebsite'));

// { subjectType, subjectId, metric, source }: what a browser saw and the
// server didn't (analytics-track.service.ts). 204 whether it was counted or
// left out (a bot, a repeat), so the answer says nothing about the visitor.
router.post('/track', ...trackGuard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = parseTrack(req.body);
    recordAction(req, await resolvePublicSubject(input), input.metric, input.source);
    res.set('Cache-Control', 'no-store').status(204).end();
  } catch (err) { next(err); }
});

// ?q= (2 characters or more): up to 8 { id, label, lat, lng }, from HERE, to
// search /events and /vendors from. Nothing here is counted. Before the
// shared guard: it has its own limit per visitor.
router.get('/places/suggest', ...placesGuard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const places = await suggestPublicPlaces(req.query);
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: places });
  } catch (err) { next(err); }
});

router.use(...publicApiGuard);

router.get('/ping', (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok', data: { ok: true } });
});

router.get('/events', requireFeature('publicEvents'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = parsePublicEventQuery(req.query);
    const result = await cachedPublicAnswer(publicCacheKey('events', query), () => listPublicEvents(query));
    recordAppearances(req, 'EVENT', result.items, 'WEBSITE');
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: result.items, page: result.page });
  } catch (err) { next(err); }
});

// One event, by the ref its websitePath ends with: the id at the end finds
// it, only while it is on the website. A ref that isn't its current one (an
// earlier name, other letter case) answers { redirectTo: <current ref> }, as
// a renamed vendor page does. Anything else, whatever the reason, the same 404.
router.get('/events/:ref', requireFeature('publicEvents'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ref = req.params['ref'] as string;
    const websiteId = websiteIdOf(ref);
    const event = websiteId ? await cachedPublicAnswer(publicCacheKey('event', { websiteId }), () => findPublicEvent(websiteId)) : null;
    if (!event) throw new HttpError(404, 'Event not found', 'PUBLIC_EVENT_NOT_FOUND');
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: event.ref === ref ? event : { redirectTo: event.ref } });
  } catch (err) { next(err); }
});

router.get('/vendors', requireFeature('vendors'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = parsePublicVendorQuery(req.query);
    const result = await cachedPublicAnswer(publicCacheKey('vendors', query), () => discoverVendors(query, { audience: 'WEBSITE' }));
    recordAppearances(req, 'VENDOR', result.items, 'WEBSITE');
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: result.items, page: result.page });
  } catch (err) { next(err); }
});

router.get('/vendors/:id', requireFeature('vendors'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params['id'] as string;
    const location = parsePublicProfileLocation(req.query);
    const vendor = await cachedPublicAnswer(publicCacheKey('vendor', { id, location: location ?? null }), () =>
      discoverVendor(id, location, { audience: 'WEBSITE' })
    );
    if (!vendor) throw new HttpError(404, 'Vendor not found', 'PUBLIC_VENDOR_NOT_FOUND');
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: vendor });
  } catch (err) { next(err); }
});

router.get('/categories', requireFeature('vendors'), (_req: Request, res: Response) => {
  setPublicCacheHeaders(res);
  res.status(200).json({ status: 'ok', data: vendorCategoryList() });
});

// A vendor's public page (Ticket 21; vendor-page.service.ts). Every rule is
// checked on each read the server runs: the page switched on, the
// organisation's own plan with vendorPublicPage, the discovery rules (the
// PAGE audience). Available: { slug, url, vendor } (the public profile, its
// area and no coordinates). An earlier name of an available page:
// { redirectTo: <current name> }. Anything else, whatever the reason, the
// same 404 VENDOR_PAGE_UNAVAILABLE with nothing about the vendor. Cached
// like the other reads (at most 60 seconds on the server, max-age=60).
router.get('/vendor-pages/:slug', requireFeature('vendors'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = req.params['slug'] as string;
    const outcome = await cachedPublicAnswer(publicCacheKey('vendor-page', { slug }), () => vendorPageService.resolvePublicPage(slug));
    if (outcome.kind === 'UNAVAILABLE') throw new HttpError(404, VENDOR_PAGE_UNAVAILABLE_MESSAGE, VENDOR_PAGE_ERROR_CODES.UNAVAILABLE);
    setPublicCacheHeaders(res);
    if (outcome.kind === 'MOVED') {
      res.status(200).json({ status: 'ok', data: { redirectTo: outcome.slug } });
      return;
    }
    res.status(200).json({ status: 'ok', data: publicPageBody(outcome) });
  } catch (err) { next(err); }
});

export default router;
