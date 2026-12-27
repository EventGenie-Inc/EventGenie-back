import { type FeatureName } from '../../shared/features/feature-flags.js';
import { EVENT_PAGE_PATH } from './event-ref.util.js';

// ─────────────────────────────────────────
//  THE WEBSITE'S OWN PAGES, for its sitemap (sitemap.service.ts): the one
//  list. A page added to the website that search engines should find gets a
//  line here. `needs`: only while these features are on (the page has
//  nothing to show, and says noindex, while they are off).
// ─────────────────────────────────────────

export interface WebsitePage {
  path: string;
  needs?: readonly FeatureName[];
}

export const WEBSITE_PAGES: readonly WebsitePage[] = [
  { path: '/' },
  { path: '/features' },
  { path: '/pricing' },
  { path: '/contact-us' },
  { path: '/get-started-guide' },
  { path: '/mashware' },
  { path: '/terms' },
  { path: '/privacy-policy' },
  { path: EVENT_PAGE_PATH, needs: ['publicWebsite', 'publicEvents'] },
  { path: '/vendors', needs: ['publicWebsite', 'vendors'] },
];
