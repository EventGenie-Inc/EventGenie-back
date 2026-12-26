import { type AnalyticsSubject } from '../analytics/analytics.types.js';

export interface SharePreviewImage {
  url: string;
  type: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  alt: string;
}

// One shared link's preview page (share-preview.html.ts).
export interface SharePreview {
  title: string;
  description: string;
  image: SharePreviewImage;
  // og:url: the link as it was shared (a vendor page: its current link).
  url: string;
  // A <link rel="canonical"> as well (a vendor page, Ticket 21). Left out,
  // the page has none, as the /r/ and /e/ pages.
  canonicalUrl?: string;
  // Where the person is sent on: the frontend page the link stands for.
  redirectTo: string;
  // Whether the link named a live event (false: the default preview). Read
  // by the failed-lookup rate limiter only; never shown.
  found: boolean;
  // The public event or vendor the link opens, counted as a view (Ticket 18,
  // Round 5); never shown. None on the default preview, nor on a text's
  // short link: a personal invitation isn't a public listing.
  counts?: AnalyticsSubject;
}
