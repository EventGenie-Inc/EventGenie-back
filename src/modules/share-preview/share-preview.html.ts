import { escapeHtml } from '../../shared/utils/html.util.js';
import { type SharePreview } from './share-preview.types.js';

// ─────────────────────────────────────────
//  THE PREVIEW PAGE — a few tags for preview tools, then the person is sent
//  straight on to the frontend (a meta refresh, and a script for browsers
//  that wait on it). Preview tools read the tags and don't follow either.
//
//  Every value is escaped (attribute-safe escapeHtml), the organiser's event
//  name and host included: an event named "<script>…" is text here. The
//  redirect's URL reaches the script as JSON with "<" escaped, so it can't
//  close the script element; the script runs only with this response's
//  nonce (share-preview.router.ts's Content-Security-Policy).
// ─────────────────────────────────────────

const meta = (attr: 'property' | 'name', key: string, value: string): string =>
  `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;

const scriptString = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

export const renderSharePreview = (preview: SharePreview, nonce: string): string => {
  const { title, description, image, url, redirectTo, canonicalUrl } = preview;
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    '<meta name="robots" content="noindex">',
    ...(canonicalUrl ? [`<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`] : []),
    meta('name', 'description', description),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', 'e-velope'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', image.url),
    meta('property', 'og:image:secure_url', image.url),
    meta('property', 'og:image:type', image.type),
    meta('property', 'og:image:width', String(image.width)),
    meta('property', 'og:image:height', String(image.height)),
    meta('property', 'og:image:alt', image.alt),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', image.url),
    meta('name', 'twitter:image:alt', image.alt),
    `<meta http-equiv="refresh" content="0;url=${escapeHtml(redirectTo)}">`,
    '</head>',
    '<body>',
    `<p><a href="${escapeHtml(redirectTo)}">Continue</a></p>`,
    `<script nonce="${escapeHtml(nonce)}">window.location.replace(${scriptString(redirectTo)});</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
};
