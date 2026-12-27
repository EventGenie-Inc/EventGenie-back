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

// One page per feature, at /features/<slug>: a copy of the frontend's list
// (src/app/core/seo/feature-pages.ts), slug and page title, in its order.
// Change the two together.
export const FEATURE_PAGES: readonly { slug: string; title: string }[] = [
  { slug: 'event-calendar', title: 'Shared event calendar | e-velope' },
  { slug: 'online-invitations', title: 'Online invitations by email and SMS | e-velope' },
  { slug: 'rsvp-tracking', title: 'RSVP tracking for events | e-velope' },
  { slug: 'guest-list', title: 'Guest list management | e-velope' },
  { slug: 'event-programme', title: 'Event programme for guests | e-velope' },
  { slug: 'qr-check-in', title: 'QR code check-in for events | e-velope' },
  { slug: 'event-photos', title: 'Event photo sharing in one album | e-velope' },
  { slug: 'reminders', title: 'SMS and email reminders for guests | e-velope' },
  { slug: 'vendor-discovery', title: 'Discover event vendors near you | e-velope' },
  { slug: 'vendor-websites', title: 'Vendor websites for event businesses | e-velope' },
  { slug: 'upcoming-events-listing', title: 'List your upcoming event | e-velope' },
];

export const WEBSITE_PAGES: readonly WebsitePage[] = [
  { path: '/' },
  { path: '/features' },
  ...FEATURE_PAGES.map(({ slug }) => ({ path: `/features/${slug}` })),
  { path: '/pricing' },
  { path: '/contact-us' },
  { path: '/get-started-guide' },
  { path: '/mashware' },
  { path: '/terms' },
  { path: '/privacy-policy' },
  { path: EVENT_PAGE_PATH, needs: ['publicWebsite', 'publicEvents'] },
  { path: '/vendors', needs: ['publicWebsite', 'vendors'] },
];
