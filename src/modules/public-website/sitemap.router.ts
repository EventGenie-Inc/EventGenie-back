import { Router, type NextFunction, type Request, type Response } from 'express';
import { ROUTE_NOT_FOUND_BODY } from '../../shared/middleware/feature.middleware.js';
import { shareBaseUrl } from '../../shared/utils/share-url.util.js';
import { SITEMAP_TTL_SECONDS, renderSitemap, websiteSitemapUrls } from './sitemap.service.js';

// ─────────────────────────────────────────
//  GET /sitemaps/website.xml — the public website's sitemap, for search
//  engines: public, no key. On production
//  https://go.e-velope.co.za/sitemaps/website.xml, which the website's own
//  robots.txt names (that line is what lets a sitemap on one host list
//  another's addresses). /sitemaps/website-<n>.xml: its parts, only once it
//  is over 50,000 addresses.
// ─────────────────────────────────────────

const router = Router();

const send = (partOf: (req: Request) => number | null) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const base = shareBaseUrl() ?? `${req.protocol}://${req.get('host')}`;
    const xml = renderSitemap(await websiteSitemapUrls(), partOf(req), base);
    if (xml === null) {
      res.status(404).json(ROUTE_NOT_FOUND_BODY);
      return;
    }
    res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': `public, max-age=${SITEMAP_TTL_SECONDS}` }).send(xml);
  } catch (err) { next(err); }
};

router.get('/website.xml', send(() => null));
router.get(/^\/website-(\d{1,5})\.xml$/, send((req) => Number(req.params[0])));

export default router;
