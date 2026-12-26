import { randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import { type AnalyticsMetric, type AnalyticsSource, type AnalyticsSubjectType } from '@prisma/client';
import app from '../../src/app.js';
import { clearWaitingCounts, waitingCounts } from '../../src/modules/analytics/analytics-buffer.js';
import { clearTrackAnswers } from '../../src/modules/analytics/analytics-track.service.js';
import { clearRepeats } from '../../src/modules/analytics/analytics-visitor.util.js';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { prisma } from '../helpers/team.js';
import { WWW, inDays } from '../public-api/helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 5's fixtures. The buffer never flushes by itself in a
//  test (only server.ts starts its timer), so a test reads what is waiting
//  (counted) or flushes and reads the table (saved).
// ─────────────────────────────────────────

export const ANALYTICS_TIER = {
  vendorMarketplace: true,
  publicVendorListing: true,
  vendorPublicPage: true,
  publicEventsEnabled: true,
  publicEventsOnWebsite: true,
} as const;

export const resetAnalytics = (): void => {
  clearWaitingCounts();
  clearRepeats();
  clearTrackAnswers();
  clearPublicCache();
};

export const publicEvent = async (tenantId: string, userId: string, o: Record<string, unknown> = {}) => {
  const event = await prisma.event.create({
    data: {
      tenantId,
      createdByUserId: userId,
      name: `Event ${randomUUID().slice(0, 8)}`,
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      showOnWebsite: true,
      shareToken: randomBytes(32).toString('hex'),
      createdBy: userId,
      updatedBy: userId,
      ...o,
    },
  });
  await prisma.eventDay.create({ data: { eventId: event.id, label: 'Day 1', date: inDays(5), location: 'Hall', createdBy: userId, updatedBy: userId } });
  return event;
};

let ip = 0;
export const freshAddress = (): string => {
  ip += 1;
  return `172.16.${(ip >> 8) & 255}.${ip & 255}`;
};

export interface BeaconOptions {
  key?: string | null;
  origin?: string | null;
  address?: string;
  agent?: string;
}

export const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

export const beacon = (body: unknown, { key = null, origin = WWW, address = freshAddress(), agent = CHROME }: BeaconOptions = {}) => {
  const req = request(app).post('/public/v1/track').set('X-Forwarded-For', address).set('User-Agent', agent);
  if (key !== null) req.set('X-Api-Key', key);
  if (origin !== null) req.set('Origin', origin);
  return req.send(body as object);
};

export const counted = (subjectId: string, metric: AnalyticsMetric, source?: AnalyticsSource): number =>
  waitingCounts()
    .filter((r) => r.subjectId === subjectId && r.metric === metric && (!source || r.source === source))
    .reduce((sum, r) => sum + r.count, 0);

export const saved = (subjectId: string) => prisma.analyticsDailyCount.findMany({ where: { subjectId } });

export const row = (
  tenantId: string | null,
  subjectType: AnalyticsSubjectType,
  subjectId: string,
  day: string,
  metric: AnalyticsMetric,
  source: AnalyticsSource,
  count: number
) => prisma.analyticsDailyCount.create({ data: { tenantId, subjectType, subjectId, date: new Date(`${day}T00:00:00Z`), metric, source, count } });

export const deleteCounts = (tenantIds: string[]) => prisma.analyticsDailyCount.deleteMany({ where: { tenantId: { in: tenantIds } } });
