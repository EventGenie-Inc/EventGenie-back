import { frontendUrl } from './frontend-url.util.js';

// ─────────────────────────────────────────
//  SHARE LINKS — the links people paste into WhatsApp, iMessage and social
//  media, built here and nowhere else.
//
//  A link preview shows what the link's own host returns, and the frontend's
//  host (Firebase Hosting) serves one single-page app for every invitation.
//  So with SHARE_BASE_URL set (a short host served by THIS server, e.g.
//  https://go.e-velope.co.za), share links point at it and get the event's
//  own preview (share-preview module) before sending the person on to the
//  frontend. Unset or blank: today's frontend links, unchanged.
//
//    the SMS short link     <SHARE_BASE_URL>/r/<code>     else <FRONTEND_BASE_URL>/r/<code>
//    a public event's link  <SHARE_BASE_URL>/e/<token>    else <FRONTEND_BASE_URL>/register?token=<token>
//    a vendor's page        <SHARE_BASE_URL>/v/<name>     else <FRONTEND_BASE_URL>/v/<name>   (Ticket 21)
//
//  Set but not an absolute http(s) URL, or with a path, query or fragment,
//  stops the app at load (assertShareUrlConfigValid, app.ts): a text can't
//  be recalled. process.env.SHARE_BASE_URL is read nowhere else.
// ─────────────────────────────────────────

export const SHARE_BASE_URL_ENV = 'SHARE_BASE_URL';

export const SHORT_LINK_PATH = '/r';
export const PUBLIC_EVENT_LINK_PATH = '/e';
export const VENDOR_PAGE_LINK_PATH = '/v';

// The configured share origin without a trailing slash, or null when unset.
export const shareBaseUrl = (): string | null => {
  const raw = (process.env[SHARE_BASE_URL_ENV] ?? '').trim();
  if (!raw) return null;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  const ok =
    !!url &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    (url.pathname === '/' || url.pathname === '') &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password;
  if (!ok) {
    throw new Error(
      `${SHARE_BASE_URL_ENV} must be blank, or the share host's absolute URL with no path (e.g. https://go.e-velope.co.za); it is '${raw}'.`
    );
  }
  return url!.origin;
};

export const assertShareUrlConfigValid = (): void => {
  shareBaseUrl();
};

// A guest's text-message link.
export const shortLinkFor = (code: string): string => {
  const base = shareBaseUrl();
  return base ? `${base}${SHORT_LINK_PATH}/${code}` : frontendUrl(`/r/${code}`);
};

// A public event's registration link.
export const publicEventLinkFor = (shareToken: string): string => {
  const base = shareBaseUrl();
  return base ? `${base}${PUBLIC_EVENT_LINK_PATH}/${shareToken}` : frontendUrl(`/register?token=${shareToken}`);
};

// Where a share link sends a person on the frontend: exactly where the
// frontend link would have taken them (the frontend's /r/:code page swaps
// the code for the token; /register?token= opens the public event).
export const frontendShortLinkTarget = (code: string): string => frontendUrl(`/r/${encodeURIComponent(code)}`);
export const frontendPublicEventTarget = (shareToken: string): string =>
  frontendUrl(`/register?token=${encodeURIComponent(shareToken)}`);

// A vendor's public page (Ticket 21): the link to share and copy, on the
// share host when one is set; and the app's own page, where a person lands
// (<FRONTEND_BASE_URL>/v/<name>, www.e-velope.co.za/v/<name> on production).
export const vendorPageLinkFor = (slug: string): string => {
  const base = shareBaseUrl();
  return base ? `${base}${VENDOR_PAGE_LINK_PATH}/${encodeURIComponent(slug)}` : frontendVendorPageTarget(slug);
};
export const frontendVendorPageTarget = (slug: string): string => frontendUrl(`/v/${encodeURIComponent(slug)}`);
