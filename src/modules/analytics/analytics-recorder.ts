import { type Request } from 'express';
import { type AnalyticsMetric, type AnalyticsSource, type AnalyticsSubjectType } from '@prisma/client';
import { isFeatureEnabled, type FeatureName } from '../../shared/features/feature-flags.js';
import { countOne } from './analytics-buffer.js';
import { isKnownBot, isRepeat } from './analytics-visitor.util.js';
import { type AnalyticsSubject } from './analytics.types.js';

// ─────────────────────────────────────────
//  COUNTING, for the routes (Ticket 18, Round 5). Synchronous and in memory
//  (analytics-buffer.ts): call it as the answer is sent, cached or not. A
//  request is read here for its address and user agent, and neither goes
//  any further. Nothing is counted while the source's feature is off, for a
//  known bot, or for a HEAD (Express answers one through the GET route).
// ─────────────────────────────────────────

// The feature each source follows (Levy, 26 Dec): the app's own vendor
// discovery counts while the public website is off. The beacon's route is
// behind publicWebsite whatever source it names (public-api.router.ts).
const FEATURE_OF: Record<AnalyticsSource, FeatureName> = {
  WEBSITE: 'publicWebsite',
  EVENT_PAGE: 'publicWebsite',
  VENDOR_PAGE: 'publicWebsite',
  SHARE_LINK: 'publicWebsite',
  APP_DISCOVERY: 'vendors',
};

const isCounted = (req: Request, source: AnalyticsSource): boolean =>
  req.method !== 'HEAD' && isFeatureEnabled(FEATURE_OF[source]) && !isKnownBot(req.get('User-Agent'));

// Each item of the page of results being sent, once each time it is sent.
export const recordAppearances = (req: Request, subjectType: AnalyticsSubjectType, items: { id: string }[], source: AnalyticsSource): void => {
  if (!isCounted(req, source)) return;
  const now = new Date();
  for (const { id } of items) countOne({ subjectType, subjectId: id }, 'APPEARANCE', source, now);
};

// A view or a click, unless this address just did the same.
export const recordAction = (req: Request, subject: AnalyticsSubject, metric: Exclude<AnalyticsMetric, 'APPEARANCE'>, source: AnalyticsSource): void => {
  if (!isCounted(req, source) || isRepeat(req.ip, subject, metric)) return;
  countOne(subject, metric, source);
};
