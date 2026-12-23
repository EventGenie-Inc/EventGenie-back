import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { publicApiGuard } from './api-key.middleware.js';
import { discoverVendor, discoverVendors } from '../vendor/vendor-discovery.js';
import { vendorCategoryList } from '../vendor/vendor-categories.js';
import { listPublicEvents } from '../public-website/public-events.service.js';
import { parsePublicEventQuery, parsePublicProfileLocation, parsePublicVendorQuery } from '../public-website/public-query.util.js';
import { cachedPublicAnswer, publicCacheKey, setPublicCacheHeaders } from '../public-website/public-cache.util.js';

// ─────────────────────────────────────────
//  THE PUBLIC API, /public/v1 (Ticket 18; publicWebsite)
//
//  What e-velope's public website reads, with a publishable key (the
//  X-Api-Key header) and never a sign-in. Off (publicWebsite): 404 for
//  every caller, before any key is looked at. Every route is behind the
//  key gate (api-key.middleware.ts) and only reads. The full description,
//  for integrators: docs/public-api.md.
//
//  GET /public/v1/ping           proves a key works from where it's called
//  GET /public/v1/events         upcoming events (publicEvents)
//  GET /public/v1/vendors        vendors (vendors)
//  GET /public/v1/vendors/:id    one vendor's public profile (vendors)
//  GET /public/v1/categories     the vendor service categories (vendors)
//
//  Each answer is public data through an explicit allowlist (STEERING
//  "Guest-facing responses"): the events by public-events.service.ts, the
//  vendors by the in-app discovery engine unchanged, with the WEBSITE
//  audience (vendor-discovery.ts: the organisation's plan has
//  publicVendorListing; never a platform-level vendor). Successful answers
//  are cached for at most 60 seconds on the server and say
//  Cache-Control: public, max-age=60 (public-cache.util.ts).
// ─────────────────────────────────────────

const router = Router();
router.use(requireFeature('publicWebsite'), ...publicApiGuard);

router.get('/ping', (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok', data: { ok: true } });
});

router.get('/events', requireFeature('publicEvents'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = parsePublicEventQuery(req.query);
    const result = await cachedPublicAnswer(publicCacheKey('events', query), () => listPublicEvents(query));
    setPublicCacheHeaders(res);
    res.status(200).json({ status: 'ok', data: result.items, page: result.page });
  } catch (err) { next(err); }
});

router.get('/vendors', requireFeature('vendors'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = parsePublicVendorQuery(req.query);
    const result = await cachedPublicAnswer(publicCacheKey('vendors', query), () => discoverVendors(query, { audience: 'WEBSITE' }));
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

export default router;
