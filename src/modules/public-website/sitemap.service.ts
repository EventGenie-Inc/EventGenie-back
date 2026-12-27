import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { frontendVendorPageTarget } from '../../shared/utils/share-url.util.js';
import { escapeHtml } from '../../shared/utils/html.util.js';
import { listLiveVendorPages } from '../vendor/vendor-discovery.js';
import { listWebsiteEventPages } from './public-events.service.js';
import { WEBSITE_PAGES } from './website-pages.js';

// ─────────────────────────────────────────
//  THE WEBSITE'S SITEMAP (Ticket 19, Round 1)
//
//  Every address search engines should know, on the website's own host
//  (FRONTEND_BASE_URL): its own pages (website-pages.ts), every live vendor
//  page and every event on the website, the last two by the very rules the
//  website reads them by (vendor-discovery.ts, public-events.service.ts), so
//  while publicWebsite is off there are none. lastmod where it is known.
//
//  Kept an hour in memory on this instance; requests meanwhile share one
//  build. A file holds at most 50,000 addresses (sitemaps.org): past that,
//  website.xml is an index of website-1.xml, website-2.xml, …
// ─────────────────────────────────────────

export const SITEMAP_MAX_URLS = 50_000;
export const SITEMAP_TTL_SECONDS = 60 * 60;

export interface SitemapUrl {
  loc: string;
  lastModified?: Date;
}

const XMLNS = 'http://www.sitemaps.org/schemas/sitemap/0.9';

const document = (root: 'urlset' | 'sitemapindex', item: 'url' | 'sitemap', urls: SitemapUrl[]): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<${root} xmlns="${XMLNS}">`,
    ...urls.map(
      (u) => `  <${item}><loc>${escapeHtml(u.loc)}</loc>${u.lastModified ? `<lastmod>${u.lastModified.toISOString()}</lastmod>` : ''}</${item}>`
    ),
    `</${root}>`,
    '',
  ].join('\n');

// `part` null: website.xml. A number: website-<part>.xml, null when there is
// no such part. `base`: where the parts are served.
export const renderSitemap = (urls: SitemapUrl[], part: number | null, base: string, maxUrls: number = SITEMAP_MAX_URLS): string | null => {
  const parts = Math.ceil(urls.length / maxUrls);
  if (part === null) {
    if (parts <= 1) return document('urlset', 'url', urls);
    return document('sitemapindex', 'sitemap', Array.from({ length: parts }, (_, i) => ({ loc: `${base}/sitemaps/website-${i + 1}.xml` })));
  }
  if (parts <= 1 || part < 1 || part > parts) return null;
  return document('urlset', 'url', urls.slice((part - 1) * maxUrls, part * maxUrls));
};

const collect = async (): Promise<SitemapUrl[]> => {
  const [vendors, events] = await Promise.all([listLiveVendorPages(), listWebsiteEventPages()]);
  return [
    ...WEBSITE_PAGES.filter((page) => (page.needs ?? []).every(isFeatureEnabled)).map((page) => ({ loc: frontendUrl(page.path) })),
    ...vendors.map((v) => ({ loc: frontendVendorPageTarget(v.slug), lastModified: v.lastModified })),
    ...events.map((e) => ({ loc: frontendUrl(e.websitePath), lastModified: e.lastModified })),
  ];
};

let kept: { expiresAt: number; urls: SitemapUrl[] } | null = null;
let building: Promise<SitemapUrl[]> | null = null;

// For tests.
export const clearSitemapCache = (): void => {
  kept = null;
};

export const websiteSitemapUrls = async (): Promise<SitemapUrl[]> => {
  if (kept && kept.expiresAt > Date.now()) return kept.urls;
  building ??= collect()
    .then((urls) => {
      kept = { expiresAt: Date.now() + SITEMAP_TTL_SECONDS * 1000, urls };
      return urls;
    })
    .finally(() => {
      building = null;
    });
  return building;
};
