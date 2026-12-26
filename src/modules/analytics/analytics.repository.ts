import { Prisma, type AnalyticsSource, type AnalyticsSubjectType } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { dayToDate } from './analytics-range.util.js';
import { type AnalyticsSubject, type DayRange, type MetricCounts } from './analytics.types.js';

// ─────────────────────────────────────────
//  READING THE COUNTS. Every query is held to a range of days and to what
//  the caller may see (CountsFilter), decided by analytics-read.service.ts.
// ─────────────────────────────────────────

export interface CountsFilter {
  range: DayRange;
  // One organisation's; left out: every organisation's (the super admin).
  tenantId?: string;
  subjectType?: AnalyticsSubjectType;
  // Only these events or vendors ([]: none).
  subjectIds?: string[];
  source?: AnalyticsSource;
}

const matching = (f: CountsFilter): Prisma.Sql =>
  Prisma.join(
    [
      Prisma.sql`"date" BETWEEN ${f.range.from}::date AND ${f.range.to}::date`,
      ...(f.tenantId !== undefined ? [Prisma.sql`"tenantId" = ${f.tenantId}`] : []),
      ...(f.subjectType ? [Prisma.sql`"subjectType" = ${f.subjectType}::"AnalyticsSubjectType"`] : []),
      ...(f.subjectIds ? [Prisma.sql`"subjectId" = ANY(${f.subjectIds}::text[])`] : []),
      ...(f.source ? [Prisma.sql`"source" = ${f.source}::"AnalyticsSource"`] : []),
    ],
    ' AND '
  );

const metricSums = Prisma.sql`
  coalesce(sum("count") FILTER (WHERE "metric" = 'APPEARANCE'), 0)::float8 AS "APPEARANCE",
  coalesce(sum("count") FILTER (WHERE "metric" = 'VIEW'), 0)::float8 AS "VIEW",
  coalesce(sum("count") FILTER (WHERE "metric" = 'CLICK_WEBSITE'), 0)::float8 AS "CLICK_WEBSITE",
  coalesce(sum("count") FILTER (WHERE "metric" = 'CLICK_REGISTER'), 0)::float8 AS "CLICK_REGISTER",
  coalesce(sum("count") FILTER (WHERE "metric" = 'CLICK_TICKETS'), 0)::float8 AS "CLICK_TICKETS"`;

// Most views first, then clicks, then appearances.
const busiestFirst = Prisma.sql`
  coalesce(sum("count") FILTER (WHERE "metric" = 'VIEW'), 0) DESC,
  coalesce(sum("count") FILTER (WHERE "metric" IN ('CLICK_WEBSITE', 'CLICK_REGISTER', 'CLICK_TICKETS')), 0) DESC,
  coalesce(sum("count") FILTER (WHERE "metric" = 'APPEARANCE'), 0) DESC`;

export const analyticsRepository = {
  // One subject's rows, a year of them at most.
  findDays: (subject: AnalyticsSubject, { from, to }: DayRange) =>
    prisma.analyticsDailyCount.findMany({
      where: { ...subject, date: { gte: dayToDate(from), lte: dayToDate(to) } },
      select: { date: true, metric: true, source: true, count: true },
    }),

  sumBySource: (filter: CountsFilter) =>
    prisma.$queryRaw<({ subjectType: AnalyticsSubjectType; source: AnalyticsSource } & MetricCounts)[]>`
      SELECT "subjectType"::text AS "subjectType", "source"::text AS "source", ${metricSums}
      FROM "AnalyticsDailyCount" WHERE ${matching(filter)}
      GROUP BY "AnalyticsDailyCount"."subjectType", "AnalyticsDailyCount"."source"`,

  findTop: (filter: CountsFilter & { subjectType: AnalyticsSubjectType }, limit: number) =>
    prisma.$queryRaw<({ subjectId: string } & MetricCounts)[]>`
      SELECT "subjectId", ${metricSums}
      FROM "AnalyticsDailyCount" WHERE ${matching(filter)}
      GROUP BY "subjectId" ORDER BY ${busiestFirst}, "subjectId" LIMIT ${limit}`,

  // A page of organisations, and how many there are in all.
  sumByOrganisation: async (filter: CountsFilter, page: { skip: number; pageSize: number }) => {
    const organisations = await prisma.$queryRaw<{ tenantId: string | null; total: number }[]>`
      SELECT "tenantId", (count(*) OVER ())::int AS "total"
      FROM "AnalyticsDailyCount" WHERE ${matching(filter)}
      GROUP BY "tenantId" ORDER BY ${busiestFirst}, "tenantId" NULLS LAST
      LIMIT ${page.pageSize} OFFSET ${page.skip}`;
    if (organisations.length === 0) {
      const [{ total }] = await prisma.$queryRaw<[{ total: number }]>`
        SELECT count(*)::int AS "total" FROM (SELECT 1 FROM "AnalyticsDailyCount" WHERE ${matching(filter)} GROUP BY "tenantId") o`;
      return { total, tenantIds: [], sums: [] };
    }
    const tenantIds = organisations.map((o) => o.tenantId);
    const sums = await prisma.$queryRaw<({ tenantId: string | null; subjectType: AnalyticsSubjectType } & MetricCounts)[]>`
      SELECT "tenantId", "subjectType"::text AS "subjectType", ${metricSums}
      FROM "AnalyticsDailyCount"
      WHERE ${matching(filter)} AND ("tenantId" = ANY(${tenantIds.filter((id) => id !== null)}::text[]) OR (${tenantIds.includes(null)} AND "tenantId" IS NULL))
      GROUP BY "tenantId", "AnalyticsDailyCount"."subjectType"`;
    return { total: organisations[0]!.total, tenantIds, sums };
  },

  // Names, and whose they are; archived ones too: they were counted.
  findNames: (subjectType: AnalyticsSubjectType, ids: string[]) => {
    const args = { where: { id: { in: ids } }, select: { id: true, name: true, tenant: { select: { id: true, name: true } } } } as const;
    return subjectType === 'EVENT' ? prisma.event.findMany(args) : prisma.vendorSpace.findMany(args);
  },

  findOrganisationNames: (ids: string[]) => prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),

  findVendor: (id: string, tenantId: string | undefined) =>
    prisma.vendorSpace.findFirst({ where: { id, ...(tenantId !== undefined && { tenantId }) }, select: { id: true, name: true } }),
};
