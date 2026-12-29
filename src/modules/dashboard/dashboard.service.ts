import { type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { sastDay } from '../../shared/utils/sast-date.util.js';
import { visibleActivitiesWhere, type ActivityScope } from '../activity/activity-access.util.js';
import { activityRepository } from '../activity/activity.repository.js';
import { activityTodoRepository } from '../activity/activity-todo.repository.js';
import { moneyService } from '../activity/money.service.js';
import { resolveCalendarScope } from '../event-calendar/event-calendar-access.util.js';
import { dateOnly } from '../event-calendar/event-calendar.service.js';
import { endOfDayUtc } from '../event/event-status.util.js';
import { messageCreditService } from '../message-credit/message-credit.service.js';
import { type ChannelBalance } from '../message-credit/message-credit.types.js';
import { resolveTenantPlan, type ResolvedPlan } from '../subscription-tier-config/effective-plan.util.js';
import { countSeats } from '../subscription-tier-config/seat-tier-enforcement.util.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { countLiveVendorPages } from '../vendor/vendor-discovery.js';
import { vendorAdminSpaceWhere } from '../vendor/vendor.repository.js';
import { cachedForUser } from './dashboard-cache.util.js';
import { dashboardRepository, type DashboardEventScope } from './dashboard.repository.js';
import {
  type DashboardActivities,
  type DashboardActor,
  type DashboardCredit,
  type DashboardCredits,
  type DashboardEvents,
  type DashboardFinances,
  type DashboardGuests,
  type DashboardSummary,
  type DashboardTeam,
  type DashboardVendors,
} from './dashboard.types.js';

// ─────────────────────────────────────────
//  THE ORGANISATION DASHBOARD'S NUMBERS (EG-87;
//  docs/changelog/2026-12-29-1010-eg-87-dashboard-summary.md)
//
//  WHO SEES WHAT is never decided here, only asked, on every request:
//  resolveCalendarScope for whose events, vendors and activities, and
//  moneyService for whether there is money to see.
//   - tenant admins: everything, organisation-wide;
//   - event admins: events and guests of the events they may open (the
//     assignment lock), their activities;
//   - vendor admins: their own vendors, and their activities;
//   - finances: whoever sees any activity's money;
//   - someone with nothing of their own (a vendor admin linked to no vendor):
//     the activities they created or were added to, and their to-dos.
//  Activities and finances also need the Calendar on the plan; vendors and
//  team, their features on.
//
//  The numbers are then kept for a minute (dashboard-cache.util.ts).
// ─────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;
const NEXT_EVENTS = 3;

type Tenant = NonNullable<Awaited<ReturnType<typeof tenantRepository.findById>>>;

interface Access {
  events: DashboardEventScope | null;
  // The caller's vendors, archived ones included.
  vendors: Prisma.VendorSpaceWhereInput | null;
  // Which vendors those are now, for a vendor admin: only told apart by the
  // cache.
  vendorSpaceIds: string[] | null;
  team: boolean;
  credits: { sms: boolean; announcements: boolean } | null;
  activities: ActivityScope | null;
  finances: ActivityScope | null;
}

const resolveAccess = async (actor: DashboardActor, tenantId: string, plan: ResolvedPlan): Promise<Access> => {
  const { events, activities } = await resolveCalendarScope(actor.role, tenantId, actor.userId);
  const isTenantAdmin = actor.role === 'TENANT_ADMIN';
  const vendorSpaceIds = activities.admin.kind === 'VENDORS' ? activities.admin.vendorSpaceIds : null;
  const calendar = isFeatureEnabled('eventCalendar') && plan.values.eventCalendarEnabled;
  return {
    events: events.kind === 'EVENTS' ? { tenantId, eventIds: events.eventIds } : null,
    vendors: !isFeatureEnabled('vendors')
      ? null
      : isTenantAdmin
        ? { tenantId }
        : vendorSpaceIds?.length
          ? vendorAdminSpaceWhere({ id: actor.userId, tenantId }, true)
          : null,
    vendorSpaceIds,
    team: isTenantAdmin && isFeatureEnabled('teamMembers'),
    credits: isTenantAdmin ? { sms: isFeatureEnabled('sms'), announcements: isFeatureEnabled('announcements') } : null,
    activities: calendar ? activities : null,
    finances: calendar && (await moneyService.canSeeAny(activities)) ? activities : null,
  };
};

// ── Days, as organisers pick them: dates at UTC midnight, "today" South
// Africa's ──

const today = (now: Date): Date => new Date(`${sastDay(now)}T00:00:00.000Z`);
const plusDays = (day: Date, days: number): Date => new Date(day.getTime() + days * DAY_MS);

// Monday to Sunday.
const weekOf = (day: Date): { from: Date; to: Date } => {
  const from = plusDays(day, -((day.getUTCDay() + 6) % 7));
  return { from, to: plusDays(from, 6) };
};

const monthOf = (day: Date): { from: Date; to: Date } => ({
  from: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1)),
  to: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)),
});

// ── The sections ──

const eventsSection = async (scope: DashboardEventScope, now: Date): Promise<DashboardEvents> => {
  const [byStatus, { count, next }] = await Promise.all([
    dashboardRepository.countEventsByStatus(scope, now),
    dashboardRepository.findUpcoming(scope, now, plusDays(today(now), WINDOW_DAYS), NEXT_EVENTS),
  ]);
  return {
    byStatus,
    upcoming: {
      count,
      next: next.map(({ id, name, eventDays }) => {
        const first = eventDays[0]!;
        const nextDay = eventDays.find((day) => (day.endTime ?? endOfDayUtc(day.date)) >= now) ?? first;
        const isOnline = first.locationType === 'ONLINE';
        return { id, name, firstDate: dateOnly(first.date), nextDate: dateOnly(nextDay.date), venue: isOnline ? null : first.location, isOnline };
      }),
    },
  };
};

const guestsSection = async (scope: DashboardEventScope, now: Date): Promise<DashboardGuests> => {
  const [answers, registered, ticketHolders, checkIns] = await Promise.all([
    dashboardRepository.countInvitesByAnswer(scope, now),
    dashboardRepository.countRegistered(scope, now),
    dashboardRepository.countTicketHolders(scope, now),
    dashboardRepository.countCheckIns(scope, plusDays(today(now), -WINDOW_DAYS), plusDays(today(now), WINDOW_DAYS)),
  ]);
  const { ACCEPTED: yes, DECLINED: no, PENDING: waiting } = answers;
  const invited = yes + no + waiting;
  return { invited, registered, ticketHolders, total: invited + registered + ticketHolders, rsvps: { yes, no, waiting }, checkIns };
};

const vendorsSection = async (tenantId: string, spaces: Prisma.VendorSpaceWhereInput, now: Date): Promise<DashboardVendors> => {
  const [{ services, products, ...byStatus }, livePages] = await Promise.all([
    dashboardRepository.countVendors(spaces),
    countLiveVendorPages(tenantId, spaces, now),
  ]);
  return { byStatus, services, products, livePages };
};

const teamSection = async (tenantId: string, plan: ResolvedPlan): Promise<DashboardTeam> => {
  const [team, used] = await Promise.all([dashboardRepository.countTeam(tenantId), countSeats(tenantId)]);
  return { ...team, seats: { used, limit: plan.values.maxSeats } };
};

const creditView = (balance: ChannelBalance): DashboardCredit => ({
  left: balance.available,
  unlimited: balance.unlimited,
  monthlyAllowance: balance.planAllowance,
});

const creditsSection = async (tenant: Tenant, plan: ResolvedPlan, show: { sms: boolean; announcements: boolean }, now: Date): Promise<DashboardCredits> => {
  const { email, sms, reminderRounds, announcements } = await messageCreditService.getTypeBalances(tenant, plan, now);
  return {
    email: creditView(email),
    ...(show.sms && { sms: { ...creditView(sms), processing: sms.processing ?? 0 } }),
    reminderRounds: creditView(reminderRounds),
    ...(show.announcements && { announcements: creditView(announcements) }),
  };
};

const activitiesSection = async (scope: ActivityScope, now: Date): Promise<DashboardActivities> => {
  const visible = visibleActivitiesWhere(scope);
  const week = weekOf(today(now));
  const [thisWeek, todos] = await Promise.all([
    activityRepository.countInRange(visible, week.from, week.to),
    activityTodoRepository.countOpenOf(scope.userId, visible, week.to, now),
  ]);
  return { week: { from: dateOnly(week.from), to: dateOnly(week.to) }, thisWeek, todos };
};

const financesSection = async (scope: ActivityScope, now: Date): Promise<DashboardFinances> => {
  const { from, to } = monthOf(today(now));
  return { from: dateOnly(from), to: dateOnly(to), currency: 'ZAR', totals: await moneyService.getTotals(scope, from, to) };
};

const buildSummary = async (tenant: Tenant, plan: ResolvedPlan, access: Access): Promise<DashboardSummary> => {
  const now = new Date();
  const [events, guests, vendors, team, credits, activities, finances] = await Promise.all([
    access.events && eventsSection(access.events, now),
    access.events && guestsSection(access.events, now),
    access.vendors && vendorsSection(tenant.id, access.vendors, now),
    access.team && teamSection(tenant.id, plan),
    access.credits && creditsSection(tenant, plan, access.credits, now),
    access.activities && activitiesSection(access.activities, now),
    access.finances && financesSection(access.finances, now),
  ]);
  return {
    ...(events && { events }),
    ...(guests && { guests }),
    ...(vendors && { vendors }),
    ...(team && { team }),
    ...(credits && { credits }),
    ...(activities && { activities }),
    ...(finances && { finances }),
  };
};

export const dashboardService = {
  // GET /api/dashboard/summary
  getSummary: async (actor: DashboardActor): Promise<DashboardSummary> => {
    if (!actor.tenantId) throw new HttpError(400, 'User has no associated tenant');
    const tenant = await tenantRepository.findById(actor.tenantId);
    if (!tenant) throw new HttpError(404, 'Organisation not found');
    const plan = await resolveTenantPlan(tenant);
    const access = await resolveAccess(actor, tenant.id, plan);
    // The plan's own numbers are part of the answer, so of the key.
    return cachedForUser(actor.userId, JSON.stringify([tenant.id, access, plan.values]), () => buildSummary(tenant, plan, access));
  },
};
