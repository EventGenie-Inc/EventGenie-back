import { tenantRepository } from '../tenant/tenant.repository.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isPaidTier } from '../subscription/subscription-plans.config.js';
import { resolvePlanIdentity, type TenantPlanState } from './effective-plan.util.js';

// ─────────────────────────────────────────
//  THE CREDIT PERIOD (Ticket 14, decision 9; Round 1: read-only, nothing
//  sends against it yet)
//
//  An organisation's plan credits (email credits, its SMS share, reminder
//  rounds, announcements) refill once a period. A period is one month long,
//  annual plans included, and turns on the day of the month, and the time,
//  of the organisation's anchor:
//
//  - a paid plan: Tenant.creditPeriodAnchorAt, its billing date (set when a
//    subscription starts a paid plan; an upgrade between paid plans keeps
//    it);
//  - a custom tier while current: Tenant.creditPeriodAnchorAt, its
//    assignment date (set by a new assignment);
//  - otherwise (Free): the sign-up date, createdAt, whatever the anchor
//    column says, so a paid plan or custom tier that has ended needs no
//    write for the periods to count from sign-up again.
//  A missing anchor (a tenant made outside sign-up) is the sign-up date.
//
//  Months are counted in South African time (UTC+2 all year, no daylight
//  saving), the organisers' calendar, so a sign-up at 01:00 on the 1st
//  (23:00 UTC on the last day of the month before) turns on the 1st. A day
//  a month doesn't have is that month's last day: an anchor on the 31st
//  turns on 28 or 29 February, 30 April and 31 May, always counted from the
//  anchor itself, never from the month before.
//
//  `end` is exclusive: the next period starts at exactly `end`.
// ─────────────────────────────────────────

export interface CreditPeriod {
  start: Date;
  end: Date;
  // The date the periods count from (see above).
  anchor: Date;
}

export interface CreditPeriodTenant extends TenantPlanState {
  createdAt: Date;
  creditPeriodAnchorAt: Date | null;
}

const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;

// The anchor moved `months` calendar months (negative: back), in South
// African time, its day kept or, past the month's end, the month's last day.
export const addCalendarMonths = (anchor: Date, months: number): Date => {
  const local = new Date(anchor.getTime() + SAST_OFFSET_MS);
  const day = local.getUTCDate();
  const firstOfMonth = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth() + months,
    1,
    local.getUTCHours(),
    local.getUTCMinutes(),
    local.getUTCSeconds(),
    local.getUTCMilliseconds()
  );
  const first = new Date(firstOfMonth);
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, daysInMonth));
  return new Date(first.getTime() - SAST_OFFSET_MS);
};

// The period containing `at`, counted from `anchor` (in either direction: an
// anchor in the future, a paid plan's next billing date, works the same).
export const creditPeriodFrom = (anchor: Date, at: Date): CreditPeriod => {
  const a = new Date(anchor.getTime() + SAST_OFFSET_MS);
  const n = new Date(at.getTime() + SAST_OFFSET_MS);
  // The start in `at`'s own month (South African): never after the period
  // `at` is in, since the next start falls in the month after. If it is
  // after `at` (an earlier day, or the same day before the anchor's time),
  // the period began the month before.
  let k = (n.getUTCFullYear() - a.getUTCFullYear()) * 12 + (n.getUTCMonth() - a.getUTCMonth());
  if (addCalendarMonths(anchor, k).getTime() > at.getTime()) k--;
  return { start: addCalendarMonths(anchor, k), end: addCalendarMonths(anchor, k + 1), anchor };
};

// Which date the tenant's periods count from now (see the header).
export const resolveCreditPeriodAnchor = (tenant: CreditPeriodTenant, now: Date = new Date()): Date => {
  const identity = resolvePlanIdentity(tenant, now);
  const onPaidPlanOrCustomTier = identity.kind === 'CUSTOM' || isPaidTier(identity.tier);
  return onPaidPlanOrCustomTier ? tenant.creditPeriodAnchorAt ?? tenant.createdAt : tenant.createdAt;
};

// Pure: the tenant's current credit period.
export const resolveCreditPeriod = (tenant: CreditPeriodTenant, now: Date = new Date()): CreditPeriod =>
  creditPeriodFrom(resolveCreditPeriodAnchor(tenant, now), now);

// The organisation's current credit period, read from the database.
export const getCreditPeriodForTenant = async (tenantId: string, now: Date = new Date()): Promise<CreditPeriod> => {
  const tenant = await tenantRepository.findById(tenantId, true);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  return resolveCreditPeriod(tenant, now);
};
