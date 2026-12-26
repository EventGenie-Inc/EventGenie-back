import { AnalyticsSource, AnalyticsSubjectType, type PlatformRole } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { resolveTenantScope } from '../../shared/utils/tenant-scope.util.js';
import { one, parseId, parsePaging } from '../admin-console/admin-console.service.js';
import { eventService, resolveEventScope } from '../event/event.service.js';
import { vendorRepository } from '../vendor/vendor.repository.js';
import { analyticsRepository, type CountsFilter } from './analytics.repository.js';
import { dateToDay, daysOf, parseDayRange } from './analytics-range.util.js';
import {
  ANALYTICS_ERROR_CODES as CODES,
  METRICS,
  emptyCounts,
  emptySourceCounts,
  type AdminAnalytics,
  type AnalyticsSubject,
  type AnalyticsSummary,
  type MetricCounts,
  type SubjectAnalytics,
  type TopSubject,
} from './analytics.types.js';

// ─────────────────────────────────────────
//  WHO READS WHICH NUMBERS (Ticket 18, Round 5)
//
//  - a tenant admin: their organisation's events and vendors;
//  - an event admin: the events they may open (resolveEventScope, the one
//    rule: the assigned ones once any are assigned, else the
//    organisation's), no vendors;
//  - a vendor admin: the vendors they are linked to (the vendor admin
//    rule), no events;
//  - a super admin: any one event or vendor, and /api/admin/analytics.
//  The wrong role for a route is a 403 (analytics.router.ts); an event or
//  vendor that isn't theirs is the 404 of one that doesn't exist, as
//  everywhere. An archived event or vendor keeps its numbers (a vendor admin
//  can't reach an archived vendor, as elsewhere).
// ─────────────────────────────────────────

export interface AnalyticsReader {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

type Query = Record<string, unknown>;

const DEFAULT_TOP = 5;
const MAX_TOP = 20;

const parseTop = (query: Query): number => {
  const raw = one(query, 'top');
  if (raw === undefined || raw === '') return DEFAULT_TOP;
  const top = Number(raw);
  if (!Number.isInteger(top) || top < 1 || top > MAX_TOP) throw new HttpError(400, `top must be a whole number from 1 to ${MAX_TOP}.`);
  return top;
};

const addTo = (counts: MetricCounts, more: MetricCounts): void => {
  for (const metric of METRICS) counts[metric] += more[metric];
};

const countsOf = (row: MetricCounts): MetricCounts => Object.fromEntries(METRICS.map((m) => [m, row[m]])) as MetricCounts;

const readSubject = async (subject: AnalyticsSubject, name: string, query: Query): Promise<SubjectAnalytics> => {
  const range = parseDayRange(query);
  const totals = emptyCounts();
  const bySource = emptySourceCounts();
  const days = daysOf(range).map((date): SubjectAnalytics['days'][number] => ({ date, totals: emptyCounts(), bySource: {} }));
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const row of await analyticsRepository.findDays(subject, range)) {
    const day = byDate.get(dateToDay(row.date))!;
    totals[row.metric] += row.count;
    bySource[row.source][row.metric] += row.count;
    day.totals[row.metric] += row.count;
    (day.bySource[row.source] ??= emptyCounts())[row.metric] += row.count;
  }
  return { subject: { type: subject.subjectType, id: subject.subjectId, name }, ...range, totals, bySource, days };
};

// What a caller may see of each kind: null for none of it.
interface SummaryScope {
  events: CountsFilter | null;
  vendors: CountsFilter | null;
}

const resolveSummaryScope = async (reader: AnalyticsReader, tenantId: string, range: CountsFilter['range']): Promise<SummaryScope> => {
  const all = { range, tenantId };
  switch (reader.role) {
    case 'SUPER_ADMIN':
    case 'TENANT_ADMIN':
      return { events: all, vendors: all };
    case 'EVENT_ADMIN': {
      const { eventIds } = await resolveEventScope(reader.role, tenantId);
      return { events: { ...all, ...(eventIds && { subjectIds: eventIds }) }, vendors: null };
    }
    case 'EVENT_VENDOR': {
      const spaces = await vendorRepository.findSpacesForUser({ id: reader.id, tenantId });
      return { events: null, vendors: { ...all, subjectIds: spaces.map((s) => s.id) } };
    }
    default: {
      // Fails closed, and to compile, for a role this file doesn't know.
      const unknown: never = reader.role;
      void unknown;
      return { events: null, vendors: null };
    }
  }
};

const readTotals = async (filter: CountsFilter | null, subjectType: AnalyticsSubjectType) => {
  const totals = emptyCounts();
  const bySource = emptySourceCounts();
  for (const row of filter ? await analyticsRepository.sumBySource({ ...filter, subjectType }) : []) {
    bySource[row.source] = countsOf(row);
    addTo(totals, row);
  }
  return { totals, bySource };
};

const readTop = async (filter: CountsFilter | null, subjectType: AnalyticsSubjectType, top: number) => {
  if (!filter) return [];
  const rows = await analyticsRepository.findTop({ ...filter, subjectType }, top);
  const named = new Map((await analyticsRepository.findNames(subjectType, rows.map((r) => r.subjectId))).map((n) => [n.id, n]));
  return rows.flatMap((row) => {
    const subject = named.get(row.subjectId);
    return subject ? [{ id: subject.id, name: subject.name, organisation: subject.tenant, totals: countsOf(row) }] : [];
  });
};

const readOverview = async (scope: SummaryScope, top: number) => {
  const [events, vendors, topEvents, topVendors] = await Promise.all([
    readTotals(scope.events, 'EVENT'),
    readTotals(scope.vendors, 'VENDOR'),
    readTop(scope.events, 'EVENT', top),
    readTop(scope.vendors, 'VENDOR', top),
  ]);
  return {
    totals: { events: events.totals, vendors: vendors.totals },
    bySource: { events: events.bySource, vendors: vendors.bySource },
    topEvents,
    topVendors,
  };
};

const parseOneOf = <T extends string>(query: Query, key: string, allowed: readonly T[]): T | undefined => {
  const raw = one(query, key)?.trim().toUpperCase();
  if (!raw) return undefined;
  if (!(allowed as readonly string[]).includes(raw)) throw new HttpError(400, `${key} must be one of ${allowed.join(', ')}.`);
  return raw as T;
};

export const analyticsReadService = {
  // GET /api/analytics/events/:id
  getEvent: async (id: string, reader: AnalyticsReader, query: Query): Promise<SubjectAnalytics> => {
    const event = await eventService.getScoped(id, reader.role, reader.tenantId, true);
    return readSubject({ subjectType: 'EVENT', subjectId: event.id }, event.name, query);
  },

  // GET /api/analytics/vendors/:id
  getVendor: async (id: string, reader: AnalyticsReader, query: Query): Promise<SubjectAnalytics> => {
    const tenantId = resolveTenantScope(reader.role, reader.tenantId, 'Vendor space not found');
    const linked = reader.role !== 'EVENT_VENDOR' || (await vendorRepository.findSpaceForVendorAdmin(id, reader)) !== null;
    const vendor = linked ? await analyticsRepository.findVendor(id, tenantId) : null;
    if (!vendor) throw new HttpError(404, 'Vendor space not found');
    return readSubject({ subjectType: 'VENDOR', subjectId: vendor.id }, vendor.name, query);
  },

  // GET /api/analytics/summary: the caller's own organisation.
  getSummary: async (reader: AnalyticsReader, query: Query): Promise<AnalyticsSummary> => {
    if (!reader.tenantId) {
      throw new HttpError(403, "The summary shows one organisation's numbers. Sign in as one of its members.", CODES.NO_ORGANISATION);
    }
    const range = parseDayRange(query);
    const top = parseTop(query);
    const overview = await readOverview(await resolveSummaryScope(reader, reader.tenantId, range), top);
    const withoutOrganisation = ({ id, name, totals }: TopSubject): TopSubject => ({ id, name, totals });
    return { ...range, ...overview, topEvents: overview.topEvents.map(withoutOrganisation), topVendors: overview.topVendors.map(withoutOrganisation) };
  },

  // GET /api/admin/analytics?from&to&tenantId&subjectType&source&top&page&pageSize
  getAdmin: async (query: Query): Promise<AdminAnalytics> => {
    const range = parseDayRange(query);
    const top = parseTop(query);
    const { page, pageSize, skip } = parsePaging(query);
    const tenantId = parseId(query, 'tenantId');
    const subjectType = parseOneOf(query, 'subjectType', Object.values(AnalyticsSubjectType));
    const source = parseOneOf(query, 'source', Object.values(AnalyticsSource));

    const filter: CountsFilter = { range, ...(tenantId && { tenantId }), ...(subjectType && { subjectType }), ...(source && { source }) };
    const [overview, organisations] = await Promise.all([
      readOverview({ events: subjectType === 'VENDOR' ? null : filter, vendors: subjectType === 'EVENT' ? null : filter }, top),
      analyticsRepository.sumByOrganisation(filter, { skip, pageSize }),
    ]);
    const names = new Map((await analyticsRepository.findOrganisationNames(organisations.tenantIds.filter((id) => id !== null))).map((t) => [t.id, t]));
    const countsFor = (id: string | null, type: AnalyticsSubjectType): MetricCounts => {
      const row = organisations.sums.find((s) => s.tenantId === id && s.subjectType === type);
      return row ? countsOf(row) : emptyCounts();
    };
    return {
      ...range,
      ...overview,
      organisations: {
        items: organisations.tenantIds.map((id) => ({
          organisation: id === null ? null : (names.get(id) ?? { id, name: '' }),
          totals: { events: countsFor(id, 'EVENT'), vendors: countsFor(id, 'VENDOR') },
        })),
        page,
        pageSize,
        total: organisations.total,
      },
    };
  },
};
