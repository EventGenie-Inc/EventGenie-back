import { AnalyticsMetric, AnalyticsSource, type AnalyticsSubjectType } from '@prisma/client';

export const METRICS = Object.values(AnalyticsMetric);
export const SOURCES = Object.values(AnalyticsSource);

export const ANALYTICS_ERROR_CODES = {
  TRACK_INVALID: 'TRACK_INVALID',
  TRACK_SUBJECT_NOT_FOUND: 'TRACK_SUBJECT_NOT_FOUND',
  RANGE_INVALID: 'ANALYTICS_RANGE_INVALID',
  RANGE_TOO_LONG: 'ANALYTICS_RANGE_TOO_LONG',
  NO_ORGANISATION: 'ANALYTICS_NO_ORGANISATION',
} as const;

export interface AnalyticsSubject {
  subjectType: AnalyticsSubjectType;
  subjectId: string;
}

// Every metric, 0 when nothing was counted.
export type MetricCounts = Record<AnalyticsMetric, number>;

export const emptyCounts = (): MetricCounts => Object.fromEntries(METRICS.map((m) => [m, 0])) as MetricCounts;

export type SourceCounts = Record<AnalyticsSource, MetricCounts>;

export const emptySourceCounts = (): SourceCounts => Object.fromEntries(SOURCES.map((s) => [s, emptyCounts()])) as SourceCounts;

// Inclusive South African days, 'YYYY-MM-DD'.
export interface DayRange {
  from: string;
  to: string;
}

export interface SubjectAnalytics extends DayRange {
  subject: { type: AnalyticsSubjectType; id: string; name: string };
  totals: MetricCounts;
  bySource: SourceCounts;
  // Every day of the range, earliest first, empty ones too. A day's bySource
  // has only the sources that counted something that day.
  days: { date: string; totals: MetricCounts; bySource: Partial<SourceCounts> }[];
}

export interface TopSubject {
  id: string;
  name: string;
  totals: MetricCounts;
}

export interface AnalyticsSummary extends DayRange {
  totals: { events: MetricCounts; vendors: MetricCounts };
  bySource: { events: SourceCounts; vendors: SourceCounts };
  topEvents: TopSubject[];
  topVendors: TopSubject[];
}

// null: a vendor space with no organisation.
export type AnalyticsOrganisation = { id: string; name: string } | null;

export interface AdminAnalytics extends DayRange {
  totals: AnalyticsSummary['totals'];
  bySource: AnalyticsSummary['bySource'];
  topEvents: (TopSubject & { organisation: AnalyticsOrganisation })[];
  topVendors: (TopSubject & { organisation: AnalyticsOrganisation })[];
  organisations: {
    items: { organisation: AnalyticsOrganisation; totals: AnalyticsSummary['totals'] }[];
    page: number;
    pageSize: number;
    total: number;
  };
}
