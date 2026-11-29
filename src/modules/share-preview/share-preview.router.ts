import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { sharePreviewFailureLimiter, sharePreviewLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import {
  PUBLIC_EVENT_LINK_PATH,
  SHORT_LINK_PATH,
  frontendPublicEventTarget,
  frontendShortLinkTarget,
  shareBaseUrl,
} from '../../shared/utils/share-url.util.js';
import { renderSharePreview } from './share-preview.html.js';
import { sharePreviewService } from './share-preview.service.js';
import { type SharePreview } from './share-preview.types.js';

// ─────────────────────────────────────────
//  SHARE LINKS ON THE SHARE HOST (STEERING "Link previews")
//
//  GET /r/:code         a text's short link
//  GET /e/:shareToken   a public event's link
//
//  Mounted at the app's root, not under /api: these ARE the links people
//  paste, on SHARE_BASE_URL's host (share-url.util.ts). Public, no session.
//  Always a 200 HTML page (429 when rate-limited) with the event's preview
//  tags that sends the person on to the frontend, never an error page: a
//  lookup that fails is the default preview, reported without the code or
//  token. Cached a few minutes (public: the page holds nothing about a
//  guest); the rate-limited answer is never cached.
// ─────────────────────────────────────────

const router = Router();

export const SHARE_PREVIEW_CACHE_SECONDS = 300;

const send = (res: Response, preview: SharePreview, status = 200): void => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': status === 200 ? `public, max-age=${SHARE_PREVIEW_CACHE_SECONDS}` : 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    })
    .send(renderSharePreview(preview, nonce));
};

const fallbackFor = (url: string, redirectTo: string) => sharePreviewService.fallback(url, redirectTo);

const handle =
  (path: string, lookup: (value: string) => Promise<SharePreview>, target: (value: string) => string) =>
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
      send(res, preview);
    } catch (err) {
      // Never the error itself: a database error's message can quote the
      // query's arguments, the code or token among them.
      const name = err instanceof Error ? err.name : 'unknown';
      console.error(`[share-preview] lookup failed (${name}); sent the default preview`);
      reportError(new Error(`share preview lookup failed (${name})`));
      send(res, fallbackFor(url, redirectTo));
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

export default router;
