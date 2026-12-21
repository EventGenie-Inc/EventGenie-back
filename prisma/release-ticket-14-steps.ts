// ═══════════════════════════════════════════════════════════
//  What prisma/release-ticket-14.ts does, as functions the script calls and
//  the tests call (Ticket 14, Round 9). See the script for how to run it.
//
//  For every organisation: its plan today, its custom tier, its active
//  Event Passes and its team; what it becomes under the new plans; and
//  whether anyone in it would be paused (the seat rule,
//  seat-lockout.service.ts, pauses every member but the creator once an
//  organisation is over its plan's seats, and cancels its invitations).
//
//  What becomes of each (planOrganisation):
//  - the internal organisation: nothing, ever.
//  - Ndofire Silent Moves: nothing. Levy gives it a custom tier matching
//    Spark, with an end date as its notice period, on the super admin
//    screen; the script only reports where it stands, and what Spark's
//    seats would mean for it.
//  - a live paid subscription, or a paid period (or grace) still running
//    after a cancel: stays. Nobody pays yet; if somebody has, that stands.
//  - any other organisation on a tier other than Free (set by hand, or left
//    from before the plans changed): moves to Free, its billing state
//    cleared as the hourly sweep clears a lapsed one (settleOnFree).
//  - a Free organisation with billing leftovers the sweep would clear
//    (needsSettlingOnFree): cleared the same way, so it moves too.
//  - otherwise (already Free): nothing.
//  A current custom tier or once-off stays on top of whatever the
//  standard tier becomes: the plan the organisation has is computed after
//  the move, as the app computes it.
//
//  --apply: refuses, changing nothing, while any organisation would have
//  members paused, unless --allow-pause is given. Each move is one
//  transaction with its audit entry (RELEASE_MOVED_TO_FREE, by the super
//  admin named with --actor); with --allow-pause, the seat rule is then
//  applied to each organisation that is over its seats (but Ndofire, which
//  the script never changes), each pause audited as TEAM_LOCKED_SEAT_DROP.
// ═══════════════════════════════════════════════════════════

import { type SubscriptionTier, type Tenant } from '@prisma/client';
import prisma from '../src/shared/prisma/prisma.client.js';
import { subscriptionRepository } from '../src/modules/subscription/subscription.repository.js';
import { hasLiveSubscription, needsSettlingOnFree } from '../src/modules/subscription/subscription-state.util.js';
import { resolveEffectiveTier } from '../src/modules/subscription/effective-tier.util.js';
import { currentOnceOffOf } from '../src/modules/subscription/once-off-state.util.js';
import {
  isCustomTierCurrent,
  resolveStandardPlan,
  resolveTenantPlan,
} from '../src/modules/subscription-tier-config/effective-plan.util.js';
import {
  countSeats,
  resolveCreatorUserId,
  SEAT_ROLES,
} from '../src/modules/subscription-tier-config/seat-tier-enforcement.util.js';
import { isEventPassActive } from '../src/modules/event-pass/event-entitlement.util.js';
import { seatLockoutService } from '../src/modules/user/seat-lockout.service.js';
import { adminAuditService } from '../src/modules/admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../src/modules/admin-audit/admin-audit.types.js';

// Matched without regard to case or surrounding spaces.
export const NDOFIRE_NAME = 'Ndofire Silent Moves';
export const isNdofire = (name: string): boolean => name.trim().toLowerCase() === NDOFIRE_NAME.toLowerCase();

export type ReleaseAction =
  | 'INTERNAL'
  | 'REPORT_ONLY'
  | 'KEEPS_SUBSCRIPTION'
  | 'KEEPS_PAID_PERIOD'
  | 'MOVE_TO_FREE'
  | 'ALREADY_FREE';

// What the script does with one organisation's billing state (nothing read
// but the tenant row).
export const releaseActionOf = (tenant: Tenant, now: Date = new Date()): ReleaseAction => {
  if (tenant.isInternal) return 'INTERNAL';
  if (isNdofire(tenant.name)) return 'REPORT_ONLY';
  if (hasLiveSubscription(tenant)) return 'KEEPS_SUBSCRIPTION';
  // A paid period still running (cancelled, or in grace): it ends by itself.
  const paidBilling = tenant.paystackSubscriptionCode !== null || tenant.subscriptionCurrentPeriodEnd !== null;
  if (tenant.subscriptionTier !== 'FREE' && paidBilling && resolveEffectiveTier(tenant, now) !== 'FREE') return 'KEEPS_PAID_PERIOD';
  if (tenant.subscriptionTier !== 'FREE' || needsSettlingOnFree(tenant, now)) return 'MOVE_TO_FREE';
  return 'ALREADY_FREE';
};

// The tenant as settleOnFree leaves it.
const settledOnFree = (tenant: Tenant): Tenant => ({
  ...tenant,
  subscriptionTier: 'FREE',
  subscriptionPeriod: null,
  subscriptionCurrentPeriodEnd: null,
  subscriptionCancelAtPeriodEnd: false,
  subscriptionPendingTierAfterPeriodEnd: null,
  subscriptionGraceStartedAt: null,
  paystackSubscriptionCode: null,
  paystackSubscriptionEmailToken: null,
});

export interface OrganisationReport {
  tenantId: string;
  name: string;
  action: ReleaseAction;
  storedTier: SubscriptionTier;
  liveSubscription: boolean;
  // The plan's name today and after (a standard tier, or the custom tier's
  // own name), as the app resolves it.
  planNow: string;
  planAfter: string;
  customTier: { name: string; endsAt: Date | null; current: boolean } | null;
  onceOff: { tier: SubscriptionTier; endsAt: Date; inForce: boolean } | null;
  activeEventPasses: number;
  // Active, unlocked people in a seat role, the creator included.
  teamSize: number;
  // Seats in use as the seat rule counts them (members but the creator,
  // and open invitations).
  seatsInUse: number;
  seatLimitAfter: number | null;
  // Would the seat rule pause this organisation's members after the
  // release, and how many people / invitations.
  wouldPause: boolean;
  membersPaused: number;
  invitationsCancelled: number;
  // Ndofire only: Spark's seat limit, and whether its seats fit it.
  spark?: { seatLimit: number | null; fits: boolean };
}

const pauseCounts = async (tenantId: string): Promise<{ members: number; invitations: number }> => {
  const creatorId = await resolveCreatorUserId(tenantId);
  const members = await prisma.user.count({
    where: {
      tenantId,
      role: { in: [...SEAT_ROLES] },
      isActive: true,
      isArchived: false,
      lockedAt: null,
      ...(creatorId && { id: { not: creatorId } }),
    },
  });
  const invitations = await prisma.teamInvite.count({ where: { tenantId, acceptedAt: null, revokedAt: null } });
  return { members, invitations };
};

export const planOrganisation = async (tenant: Tenant, now: Date = new Date()): Promise<OrganisationReport> => {
  const action = releaseActionOf(tenant, now);
  const after = action === 'MOVE_TO_FREE' ? settledOnFree(tenant) : tenant;
  const [planNow, planAfter] = [await resolveTenantPlan(tenant, now), await resolveTenantPlan(after, now)];

  const customTier = tenant.customTierId
    ? await prisma.customTier.findUnique({ where: { id: tenant.customTierId }, select: { name: true } })
    : null;
  const onceOff = currentOnceOffOf(tenant, now);
  const events = await prisma.event.findMany({
    where: { tenantId: tenant.id, eventPass: { isNot: null } },
    select: { tenantId: true, eventPass: { select: { passTier: true } }, eventDays: true, grantedTier: true, grantedCustomTierId: true, grantedInvitationDesigns: true },
  });
  const teamSize = await prisma.user.count({
    where: { tenantId: tenant.id, role: { in: [...SEAT_ROLES] }, isActive: true, isArchived: false, lockedAt: null },
  });
  const seatsInUse = await countSeats(tenant.id, prisma, now);
  const limit = planAfter.values.maxSeats;
  const over = !tenant.isInternal && limit !== null && seatsInUse > limit;
  const counts = over ? await pauseCounts(tenant.id) : { members: 0, invitations: 0 };

  const report: OrganisationReport = {
    tenantId: tenant.id,
    name: tenant.name,
    action,
    storedTier: tenant.subscriptionTier,
    liveSubscription: hasLiveSubscription(tenant),
    planNow: planNow.name,
    planAfter: planAfter.name,
    customTier: customTier
      ? { name: customTier.name, endsAt: tenant.customTierEndsAt, current: isCustomTierCurrent(tenant, now) }
      : null,
    onceOff: onceOff ? { tier: onceOff.tier, endsAt: onceOff.endsAt, inForce: onceOff.inForce } : null,
    activeEventPasses: events.filter((e) => isEventPassActive(e, now)).length,
    teamSize,
    seatsInUse,
    seatLimitAfter: limit,
    wouldPause: over,
    membersPaused: counts.members,
    invitationsCancelled: counts.invitations,
  };
  if (action === 'REPORT_ONLY') {
    const sparkLimit = (await resolveStandardPlan('SPARK')).values.maxSeats;
    report.spark = { seatLimit: sparkLimit, fits: sparkLimit === null || seatsInUse <= sparkLimit };
  }
  return report;
};

// tenantIds: only these (the tests); left out, every organisation.
export const planRelease = async (now: Date = new Date(), tenantIds?: string[]): Promise<OrganisationReport[]> => {
  const tenants = await prisma.tenant.findMany({ ...(tenantIds && { where: { id: { in: tenantIds } } }), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const reports: OrganisationReport[] = [];
  for (const tenant of tenants) reports.push(await planOrganisation(tenant, now));
  return reports;
};

const ACTION_TEXT: Record<ReleaseAction, string> = {
  INTERNAL: 'internal organisation: unchanged',
  REPORT_ONLY: 'not moved by this script (Levy: a custom tier matching Spark, with an end date as its notice)',
  KEEPS_SUBSCRIPTION: 'keeps its paid subscription',
  KEEPS_PAID_PERIOD: 'keeps its paid period until it ends',
  MOVE_TO_FREE: 'moves to Free',
  ALREADY_FREE: 'already on Free: unchanged',
};

const day = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : 'no end date');
const seats = (n: number | null): string => (n === null ? 'unlimited' : String(n));

export const formatReport = (reports: OrganisationReport[]): string[] => {
  const lines: string[] = [];
  for (const r of reports) {
    lines.push(`• ${r.name} (${r.tenantId})`);
    lines.push(
      `    now:      ${r.planNow} (stored tier ${r.storedTier}${r.liveSubscription ? ', live subscription' : ''})` +
        (r.customTier ? `; custom tier "${r.customTier.name}", ${r.customTier.current ? `until ${day(r.customTier.endsAt)}` : `ended ${day(r.customTier.endsAt)}`}` : '; no custom tier') +
        (r.onceOff ? `; once-off ${r.onceOff.tier} until ${day(r.onceOff.endsAt)}${r.onceOff.inForce ? '' : ' (not in force)'}` : '')
    );
    lines.push(`    passes:   ${r.activeEventPasses} active Event Pass(es); team ${r.teamSize}, seats in use ${r.seatsInUse}`);
    lines.push(`    becomes:  ${r.planAfter}: ${ACTION_TEXT[r.action]}; seat limit ${seats(r.seatLimitAfter)}`);
    lines.push(
      r.wouldPause
        ? `    PAUSED:   yes: ${r.membersPaused} member(s) paused, ${r.invitationsCancelled} invitation(s) cancelled`
        : '    paused:   no'
    );
    if (r.spark) {
      lines.push(`    on Spark: seat limit ${seats(r.spark.seatLimit)}: ${r.spark.fits ? 'its team fits' : 'its team would NOT fit'}`);
    }
  }
  const moving = reports.filter((r) => r.action === 'MOVE_TO_FREE').length;
  const pausing = reports.filter((r) => r.wouldPause);
  lines.push('');
  lines.push(`${reports.length} organisation(s); ${moving} move(s) to Free; ${pausing.length} would have members paused.`);
  for (const r of pausing) lines.push(`  would pause: ${r.name} (${r.membersPaused} member(s))`);
  return lines;
};

export class ReleaseRefused extends Error {}

export interface RunOptions {
  apply: boolean;
  allowPause: boolean;
  // The super admin the audit entries are by (--actor); needed with apply.
  actorEmail?: string;
  log: (line: string) => void;
  now?: Date;
  // Only these organisations (the tests); the script never passes it.
  tenantIds?: string[];
}

export interface RunResult {
  reports: OrganisationReport[];
  moved: string[];
  paused: string[];
}

// The super admin --actor names, or a refusal.
const resolveActor = async (email: string | undefined): Promise<string> => {
  if (!email) throw new ReleaseRefused('--apply needs --actor <the email of the super admin applying it>, for the audit log.');
  const user = await prisma.user.findFirst({
    where: { email: { equals: email.trim(), mode: 'insensitive' }, role: 'SUPER_ADMIN', isActive: true },
    select: { id: true },
  });
  if (!user) throw new ReleaseRefused(`No active super admin has the email ${email}.`);
  return user.id;
};

export const runRelease = async (opts: RunOptions): Promise<RunResult> => {
  const now = opts.now ?? new Date();
  // Checked before anything is read, so a mistyped actor stops a run early.
  const actorUserId = opts.apply ? await resolveActor(opts.actorEmail) : null;

  const reports = await planRelease(now, opts.tenantIds);
  for (const line of formatReport(reports)) opts.log(line);
  if (!opts.apply || !actorUserId) {
    opts.log('');
    opts.log('Dry run: nothing changed. Run with --apply --actor <super admin email> to apply.');
    return { reports, moved: [], paused: [] };
  }

  const pausing = reports.filter((r) => r.wouldPause);
  if (pausing.length && !opts.allowPause) {
    throw new ReleaseRefused(
      `Refused: ${pausing.length} organisation(s) would have members paused (${pausing.map((r) => r.name).join(', ')}). ` +
        'Nothing was changed. Resolve them first, or run again with --allow-pause.'
    );
  }

  const moved: string[] = [];
  for (const report of reports.filter((r) => r.action === 'MOVE_TO_FREE')) {
    const done = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: report.tenantId } });
      // Changed since it was read (a checkout just completed): left alone.
      if (!tenant || releaseActionOf(tenant, now) !== 'MOVE_TO_FREE') return false;
      await subscriptionRepository.settleOnFree(tenant.id, tx);
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: tenant.id,
          action: ADMIN_AUDIT_ACTIONS.RELEASE_MOVED_TO_FREE,
          details: {
            release: 'ticket-14',
            before: {
              subscriptionTier: tenant.subscriptionTier,
              subscriptionPeriod: tenant.subscriptionPeriod,
              subscriptionCurrentPeriodEnd: tenant.subscriptionCurrentPeriodEnd,
              subscriptionCancelAtPeriodEnd: tenant.subscriptionCancelAtPeriodEnd,
              subscriptionPendingTierAfterPeriodEnd: tenant.subscriptionPendingTierAfterPeriodEnd,
              subscriptionGraceStartedAt: tenant.subscriptionGraceStartedAt,
              hadPaystackSubscription: tenant.paystackSubscriptionCode !== null,
            },
            after: { subscriptionTier: 'FREE' },
            planBefore: report.planNow,
            planAfter: report.planAfter,
          },
        },
        tx
      );
      return true;
    });
    if (done) {
      moved.push(report.tenantId);
      opts.log(`✔ ${report.name}: moved to Free.`);
    } else {
      opts.log(`– ${report.name}: changed since it was read; left as it is.`);
    }
  }

  const paused: string[] = [];
  for (const report of pausing.filter((r) => r.action !== 'REPORT_ONLY')) {
    const result = await seatLockoutService.applySeatDrop(report.tenantId, { actorUserId, now });
    if (result.dropped) {
      paused.push(report.tenantId);
      opts.log(`✔ ${report.name}: ${result.lockedUserIds.length} member(s) paused, ${result.invitationsCancelled} invitation(s) cancelled.`);
    }
  }
  opts.log('');
  opts.log(`Applied: ${moved.length} moved to Free; ${paused.length} organisation(s) had members paused.`);
  return { reports, moved, paused };
};
