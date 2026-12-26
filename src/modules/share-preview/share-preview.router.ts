import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { sharePreviewFailureLimiter, sharePreviewLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import {
  PUBLIC_EVENT_LINK_PATH,
  SHORT_LINK_PATH,
  VENDOR_PAGE_LINK_PATH,
  frontendPublicEventTarget,
  frontendShortLinkTarget,
  frontendVendorPageTarget,
  shareBaseUrl,
} from '../../shared/utils/share-url.util.js';
import { recordAction } from '../analytics/analytics-recorder.js';
import { renderSharePreview } from './share-preview.html.js';
import { sharePreviewService } from './share-preview.service.js';
import { type SharePreview } from './share-preview.types.js';

// ─────────────────────────────────────────
//  SHARE LINKS ON THE SHARE HOST (STEERING "Link previews")
//
//  GET /r/:code         a text's short link
//  GET /e/:shareToken   a public event's link
//  GET /v/:name         a vendor's public page (Ticket 21)
//
//  Mounted at the app's root, not under /api: these ARE the links people
//  paste, on SHARE_BASE_URL's host (share-url.util.ts). Public, no session.
//  Always a 200 HTML page (429 when rate-limited) with the event's preview
//  tags that sends the person on to the frontend, never an error page: a
//  lookup that fails is the default preview, reported without the code or
//  token. Cached a few minutes (public: the page holds nothing about a
//  guest); the rate-limited answer is never cached. A vendor page, a
//  minute (VENDOR_PAGE_PREVIEW_CACHE_SECONDS), as the public API's reads,
//  so a page switched off or a lapsed plan leaves previews as quickly.
//
//  A person opening an event's or a vendor's link is counted as a view
//  (analytics-recorder.ts; Ticket 18, Round 5); the apps fetching its
//  preview are known bots, and aren't.
// ─────────────────────────────────────────

const router = Router();

export const SHARE_PREVIEW_CACHE_SECONDS = 300;
export const VENDOR_PAGE_PREVIEW_CACHE_SECONDS = 60;

const send = (res: Response, preview: SharePreview, status = 200, maxAge = SHARE_PREVIEW_CACHE_SECONDS): void => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': status === 200 ? `public, max-age=${maxAge}` : 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    })
    .send(renderSharePreview(preview, nonce));
};

const fallbackFor = (url: string, redirectTo: string) => sharePreviewService.fallback(url, redirectTo);

const handle =
  (path: string, lookup: (value: string) => Promise<SharePreview>, target: (value: string) => string, maxAge = SHARE_PREVIEW_CACHE_SECONDS) =>
  async (req: Request, res: Response): Promise<void> => {
    const value = req.params['value'] as string;
    const redirectTo = target(value);
    const base = shareBaseUrl();
    const url = base ? `${base}${path}/${encodeURIComponent(value)}` : redirectTo;
    if (res.locals['sharePreviewLimited'] === true) {
      send(res, fallbackFor(url, redirectTo), 429);
      return;
    }
    try {
      const preview = await lookup(value);
      res.locals['sharePreviewFound'] = preview.found;
      if (preview.counts) recordAction(req, preview.counts, 'VIEW', 'SHARE_LINK');
      send(res, preview, 200, maxAge);
    } catch (err) {
      // Never the error itself: a database error's message can quote the
      // query's arguments, the code or token among them.
      const name = err instanceof Error ? err.name : 'unknown';
      console.error(`[share-preview] lookup failed (${name}); sent the default preview`);
      reportError(new Error(`share preview lookup failed (${name})`));
      send(res, fallbackFor(url, redirectTo), 200, maxAge);
    }
  };

router.get(
  `${SHORT_LINK_PATH}/:value`,
  sharePreviewLimiter,
  sharePreviewFailureLimiter,
  handle(SHORT_LINK_PATH, sharePreviewService.forShortCode, frontendShortLinkTarget)
);

router.get(
  `${PUBLIC_EVENT_LINK_PATH}/:value`,
  sharePreviewLimiter,
  sharePreviewFailureLimiter,
  handle(PUBLIC_EVENT_LINK_PATH, sharePreviewService.forPublicEvent, frontendPublicEventTarget)
);

router.get(
  `${VENDOR_PAGE_LINK_PATH}/:value`,
  sharePreviewLimiter,
  sharePreviewFailureLimiter,
  handle(VENDOR_PAGE_LINK_PATH, sharePreviewService.forVendorPage, frontendVendorPageTarget, VENDOR_PAGE_PREVIEW_CACHE_SECONDS)
);

export default router;
