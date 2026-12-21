// ═══════════════════════════════════════════════════════════
//  What prisma/release-ticket-14.ts does, as functions the script calls and
//  the tests call (Ticket 14, Rounds 9 and 9b). See the script for how to
//  run it.
//
//  For every organisation: its plan today, its custom tier, its active
//  Event Passes and its team; what it becomes under the new plans; and
//  whether anyone in it would be paused (the seat rule,
//  seat-lockout.service.ts, pauses every member but the creator once an
//  organisation is over its plan's seats, and cancels its invitations).
//
//  What becomes of each (releaseActionOf), decided by Levy on 21 Dec:
//  - the internal organisation: nothing, ever.
//  - an organisation on a current custom tier: nothing, ever. Not ended by
//    --end-now (even when named), not moved to Free, never paused.
//  - every other organisation is treated the same (no special cases):
//    - a subscription (live, or a paid period or grace still running after
//      a cancel) chosen by --end-now: ended at once on our side, with no
//      refund and no Paystack call (end-subscription-now.ts, the refund's
//      own end-now path), then settled on Free (settleOnFree).
//    - a subscription not chosen: stays, until it ends by itself.
//    - a tier other than Free with no paid subscription behind it (set by
//      hand, or left from before the plans changed): moves to Free, its
//      billing state cleared as the hourly sweep clears a lapsed one
//      (settleOnFree).
//    - a Free organisation with billing leftovers the sweep would clear
//      (needsSettlingOnFree): cleared the same way, so it moves too.
//    - otherwise (already Free): nothing.
//  A current once-off stays on top of whatever the standard tier becomes:
//  the plan the organisation has is computed after the change, as the app
//  computes it.
//
//  --end-now takes organisation ids (comma-separated) or "all-subscribed"
//  (every organisation with a subscription, but the two exclusions above).
//  A named id that is excluded, or has no subscription to end, is reported
//  as skipped with the reason, never an error; an id no organisation has is
//  refused before anything changes (a typo). Our records showing a
//  subscription still active at Paystack (hasLiveSubscription: Paystack has
//  not told us it was disabled) print a warning to disable it in the
//  Paystack dashboard first; the script never calls Paystack.
//
//  --apply: refuses, changing nothing, while any organisation would have
//  members paused, unless --allow-pause is given. Each change is one
//  transaction with its audit entry, by the super admin named with --actor:
//  RELEASE_SUBSCRIPTION_ENDED or RELEASE_MOVED_TO_FREE, with the billing
//  state before. With --allow-pause, the seat rule is then applied to each
//  organisation changed or over its seats (never the two exclusions), each
//  pause audited as TEAM_LOCKED_SEAT_DROP.
// ═══════════════════════════════════════════════════════════

import { type SubscriptionTier, type Tenant } from '@prisma/client';
import prisma from '../src/shared/prisma/prisma.client.js';
import { subscriptionRepository } from '../src/modules/subscription/subscription.repository.js';
import { endSubscriptionNowWithinTransaction } from '../src/modules/subscription/end-subscription-now.js';
import { hasLiveSubscription, needsSettlingOnFree } from '../src/modules/subscription/subscription-state.util.js';
import { resolveEffectiveTier } from '../src/modules/subscription/effective-tier.util.js';
import { currentOnceOffOf } from '../src/modules/subscription/once-off-state.util.js';
import { isCustomTierCurrent, resolveTenantPlan } from '../src/modules/subscription-tier-config/effective-plan.util.js';
import {
  countSeats,
  resolveCreatorUserId,
  SEAT_ROLES,
} from '../src/modules/subscription-tier-config/seat-tier-enforcement.util.js';
import { isEventPassActive } from '../src/modules/event-pass/event-entitlement.util.js';
import { seatLockoutService } from '../src/modules/user/seat-lockout.service.js';
import { adminAuditService } from '../src/modules/admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../src/modules/admin-audit/admin-audit.types.js';

export class ReleaseRefused extends Error {}

// ── --end-now ──

export const ALL_SUBSCRIBED = 'all-subscribed';
// Which subscriptions --end-now ends: every one, or those of these
// organisation ids. Left out: none.
export type EndNowSelection = typeof ALL_SUBSCRIBED | readonly string[];

// The --end-now value as given on the command line (undefined: the flag
// wasn't given; null: given with no value).
export const parseEndNow = (value: string | null | undefined): EndNowSelection | undefined => {
  if (value === undefined) return undefined;
  const text = (value ?? '').trim();
  if (!text || text.startsWith('--')) {
    throw new ReleaseRefused(`--end-now needs organisation ids (comma-separated) or "${ALL_SUBSCRIBED}".`);
  }
  if (text === ALL_SUBSCRIBED) return ALL_SUBSCRIBED;
  const ids = [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) throw new ReleaseRefused(`--end-now needs organisation ids (comma-separated) or "${ALL_SUBSCRIBED}".`);
  return ids;
};

const endNowChooses = (selection: EndNowSelection | undefined, tenantId: string): boolean =>
  selection === ALL_SUBSCRIBED || (Array.isArray(selection) && selection.includes(tenantId));

// ── What becomes of each organisation ──

export type ReleaseAction =
  | 'INTERNAL'
  | 'CUSTOM_TIER'
  | 'END_SUBSCRIPTION_NOW'
  | 'KEEPS_SUBSCRIPTION'
  | 'KEEPS_PAID_PERIOD'
  | 'MOVE_TO_FREE'
  | 'ALREADY_FREE';

// A subscription the organisation still has: live, or a paid period (or
// grace) still running after a cancel. Null: none.
const subscriptionOf = (tenant: Tenant, now: Date): 'KEEPS_SUBSCRIPTION' | 'KEEPS_PAID_PERIOD' | null => {
  if (hasLiveSubscription(tenant)) return 'KEEPS_SUBSCRIPTION';
  const paidBilling = tenant.paystackSubscriptionCode !== null || tenant.subscriptionCurrentPeriodEnd !== null;
  if (tenant.subscriptionTier !== 'FREE' && paidBilling && resolveEffectiveTier(tenant, now) !== 'FREE') return 'KEEPS_PAID_PERIOD';
  return null;
};

// What the script does with one organisation (nothing read but the tenant
// row).
export const releaseActionOf = (tenant: Tenant, now: Date = new Date(), endNow?: EndNowSelection): ReleaseAction => {
  if (tenant.isInternal) return 'INTERNAL';
  if (isCustomTierCurrent(tenant, now)) return 'CUSTOM_TIER';
  const subscription = subscriptionOf(tenant, now);
  if (subscription) return endNowChooses(endNow, tenant.id) ? 'END_SUBSCRIPTION_NOW' : subscription;
  if (tenant.subscriptionTier !== 'FREE' || needsSettlingOnFree(tenant, now)) return 'MOVE_TO_FREE';
  return 'ALREADY_FREE';
};

// Why a named --end-now id ends nothing.
const endNowSkipReason = (action: ReleaseAction): string | null => {
  switch (action) {
    case 'END_SUBSCRIPTION_NOW':
      return null;
    case 'INTERNAL':
      return 'internal organisation, unchanged';
    case 'CUSTOM_TIER':
      return 'custom tier, unchanged';
    case 'MOVE_TO_FREE':
      return 'no subscription to end (it moves to Free anyway)';
    default:
      return 'no subscription to end';
  }
};

// The tenant as the release leaves it: settleOnFree's fields (after
// endSubscriptionNow, for an ended subscription).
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
  subscriptionNeedsSync: false,
});

export interface OrganisationReport {
  tenantId: string;
  name: string;
  action: ReleaseAction;
  storedTier: SubscriptionTier;
  liveSubscription: boolean;
  // Ended now while our records show it still active at Paystack: disable
  // it in the Paystack dashboard first.
  paystackStillActive: boolean;
  // Named in --end-now but not ended, and why.
  endNowSkipped: string | null;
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
  // Over its seats after the release. The script pauses (with
  // --allow-pause) only where wouldPause; an organisation it never touches
  // (a custom tier) is reported as over, and left alone.
  overSeats: boolean;
  wouldPause: boolean;
  membersPaused: number;
  invitationsCancelled: number;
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

const isUntouchable = (action: ReleaseAction): boolean => action === 'INTERNAL' || action === 'CUSTOM_TIER';

export const planOrganisation = async (
  tenant: Tenant,
  now: Date = new Date(),
  endNow?: EndNowSelection
): Promise<OrganisationReport> => {
  const action = releaseActionOf(tenant, now, endNow);
  const after = action === 'MOVE_TO_FREE' || action === 'END_SUBSCRIPTION_NOW' ? settledOnFree(tenant) : tenant;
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
  const overSeats = !tenant.isInternal && limit !== null && seatsInUse > limit;
  const wouldPause = overSeats && !isUntouchable(action);
  const counts = wouldPause ? await pauseCounts(tenant.id) : { members: 0, invitations: 0 };
  const named = Array.isArray(endNow) && endNow.includes(tenant.id);

  return {
    tenantId: tenant.id,
    name: tenant.name,
    action,
    storedTier: tenant.subscriptionTier,
    liveSubscription: hasLiveSubscription(tenant),
    paystackStillActive: action === 'END_SUBSCRIPTION_NOW' && hasLiveSubscription(tenant),
    endNowSkipped: named ? endNowSkipReason(action) : null,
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
    overSeats,
    wouldPause,
    membersPaused: counts.members,
    invitationsCancelled: counts.invitations,
  };
};

// tenantIds: only these (the tests); left out, every organisation. An
// --end-now id that isn't among them is refused, so a typo changes nothing.
export const planRelease = async (now: Date = new Date(), tenantIds?: string[], endNow?: EndNowSelection): Promise<OrganisationReport[]> => {
  const tenants = await prisma.tenant.findMany({ ...(tenantIds && { where: { id: { in: tenantIds } } }), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (Array.isArray(endNow)) {
    const known = new Set(tenants.map((t) => t.id));
    const unknown = endNow.filter((id) => !known.has(id));
    if (unknown.length) throw new ReleaseRefused(`--end-now: no organisation has the id ${unknown.join(', ')}. Nothing was changed.`);
  }
  const reports: OrganisationReport[] = [];
  for (const tenant of tenants) reports.push(await planOrganisation(tenant, now, endNow));
  return reports;
};

// ── The report ──

const ACTION_TEXT: Record<ReleaseAction, string> = {
  INTERNAL: 'internal organisation, unchanged',
  CUSTOM_TIER: 'custom tier, unchanged',
  END_SUBSCRIPTION_NOW: 'subscription ended now (no refund, no Paystack call), then on Free',
  KEEPS_SUBSCRIPTION: 'keeps its paid subscription (not in --end-now)',
  KEEPS_PAID_PERIOD: 'keeps its paid period until it ends (not in --end-now)',
  MOVE_TO_FREE: 'moves to Free',
  ALREADY_FREE: 'already on Free, unchanged',
};

const PAYSTACK_WARNING = 'our records show its Paystack subscription still active: disable it in the Paystack dashboard first';

const day = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : 'no end date');
const seats = (n: number | null): string => (n === null ? 'unlimited' : String(n));

const describeEndNow = (endNow: EndNowSelection | undefined): string =>
  endNow === undefined
    ? '--end-now not given: running subscriptions are left until they end.'
    : endNow === ALL_SUBSCRIBED
      ? `--end-now ${ALL_SUBSCRIBED}: every subscription is ended now, but the internal organisation's and custom tiers'.`
      : `--end-now: ${endNow.join(', ')}.`;

export const formatReport = (reports: OrganisationReport[], endNow?: EndNowSelection): string[] => {
  const lines: string[] = [describeEndNow(endNow), ''];
  for (const r of reports) {
    lines.push(`• ${r.name} (${r.tenantId})`);
    lines.push(
      `    now:      ${r.planNow} (stored tier ${r.storedTier}${r.liveSubscription ? ', live subscription' : ''})` +
        (r.customTier ? `; custom tier "${r.customTier.name}", ${r.customTier.current ? `until ${day(r.customTier.endsAt)}` : `ended ${day(r.customTier.endsAt)}`}` : '; no custom tier') +
        (r.onceOff ? `; once-off ${r.onceOff.tier} until ${day(r.onceOff.endsAt)}${r.onceOff.inForce ? '' : ' (not in force)'}` : '')
    );
    lines.push(`    passes:   ${r.activeEventPasses} active Event Pass(es); team ${r.teamSize}, seats in use ${r.seatsInUse}`);
    lines.push(`    becomes:  ${r.planAfter}: ${ACTION_TEXT[r.action]}; seat limit ${seats(r.seatLimitAfter)}`);
    if (r.endNowSkipped) lines.push(`    end-now:  skipped: ${r.endNowSkipped}`);
    if (r.paystackStillActive) lines.push(`    WARNING:  ${PAYSTACK_WARNING}`);
    if (r.wouldPause) {
      lines.push(`    PAUSED:   yes: ${r.membersPaused} member(s) paused, ${r.invitationsCancelled} invitation(s) cancelled`);
    } else if (r.overSeats) {
      lines.push('    paused:   no (over its seats, but this script leaves it alone)');
    } else {
      lines.push('    paused:   no');
    }
  }
  const count = (action: ReleaseAction) => reports.filter((r) => r.action === action).length;
  const pausing = reports.filter((r) => r.wouldPause);
  const warned = reports.filter((r) => r.paystackStillActive);
  const skipped = reports.filter((r) => r.endNowSkipped);
  lines.push('');
  lines.push(
    `${reports.length} organisation(s); ${count('END_SUBSCRIPTION_NOW')} subscription(s) ended now; ${count('MOVE_TO_FREE')} move(s) to Free; ` +
      `${count('CUSTOM_TIER')} on a custom tier, unchanged; ${pausing.length} would have members paused.`
  );
  for (const r of skipped) lines.push(`  end-now skipped: ${r.name} (${r.endNowSkipped})`);
  for (const r of pausing) lines.push(`  would pause: ${r.name} (${r.membersPaused} member(s))`);
  for (const r of warned) lines.push(`  WARNING: ${r.name}: ${PAYSTACK_WARNING}.`);
  return lines;
};

// ── Running it ──

export interface RunOptions {
  apply: boolean;
  allowPause: boolean;
  // The super admin the audit entries are by (--actor); needed with apply.
  actorEmail?: string;
  // --end-now, parsed (parseEndNow).
  endNow?: EndNowSelection;
  log: (line: string) => void;
  now?: Date;
  // Only these organisations (the tests); the script never passes it.
  tenantIds?: string[];
}

export interface RunResult {
  reports: OrganisationReport[];
  ended: string[];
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

// The billing state an audit entry records; never a Paystack code or token.
const billingStateOf = (tenant: Tenant) => ({
  subscriptionTier: tenant.subscriptionTier,
  subscriptionPeriod: tenant.subscriptionPeriod,
  subscriptionCurrentPeriodEnd: tenant.subscriptionCurrentPeriodEnd,
  subscriptionCancelAtPeriodEnd: tenant.subscriptionCancelAtPeriodEnd,
  subscriptionPendingTierAfterPeriodEnd: tenant.subscriptionPendingTierAfterPeriodEnd,
  subscriptionGraceStartedAt: tenant.subscriptionGraceStartedAt,
  hadPaystackSubscription: tenant.paystackSubscriptionCode !== null,
});

// One organisation's change, in one transaction with its audit entry. The
// row is locked and read again first: one changed since the report (a
// checkout just completed, a custom tier just assigned) is left alone.
const applyChange = async (
  report: OrganisationReport,
  action: 'END_SUBSCRIPTION_NOW' | 'MOVE_TO_FREE',
  actorUserId: string,
  now: Date,
  endNow: EndNowSelection | undefined
): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    await subscriptionRepository.lockTenant(report.tenantId, tx);
    const tenant = await tx.tenant.findUnique({ where: { id: report.tenantId } });
    if (!tenant || releaseActionOf(tenant, now, endNow) !== action) return false;
    if (action === 'END_SUBSCRIPTION_NOW') {
      // The refund's end-now path, with no refund and no Paystack call...
      await endSubscriptionNowWithinTransaction(tx, tenant, 'RELEASE_ENDED');
      // ...then settled on Free. endSubscriptionNow flags the tenant for the
      // sync to disable it at Paystack; with its codes cleared there is
      // nothing for the sync to do (Levy disables it in the dashboard).
      await subscriptionRepository.settleOnFree(tenant.id, tx);
      await tx.tenant.update({ where: { id: tenant.id }, data: { subscriptionNeedsSync: false } });
    } else {
      await subscriptionRepository.settleOnFree(tenant.id, tx);
    }
    await adminAuditService.record(
      {
        actorUserId,
        tenantId: tenant.id,
        action: action === 'END_SUBSCRIPTION_NOW' ? ADMIN_AUDIT_ACTIONS.RELEASE_SUBSCRIPTION_ENDED : ADMIN_AUDIT_ACTIONS.RELEASE_MOVED_TO_FREE,
        details: {
          release: 'ticket-14',
          before: billingStateOf(tenant),
          after: { subscriptionTier: 'FREE' },
          planBefore: report.planNow,
          planAfter: report.planAfter,
          ...(action === 'END_SUBSCRIPTION_NOW' && { refunded: false, paystackCalled: false, paystackStillActive: hasLiveSubscription(tenant) }),
        },
      },
      tx
    );
    return true;
  });

export const runRelease = async (opts: RunOptions): Promise<RunResult> => {
  const now = opts.now ?? new Date();
  // Checked before anything is read, so a mistyped actor stops a run early.
  const actorUserId = opts.apply ? await resolveActor(opts.actorEmail) : null;

  const reports = await planRelease(now, opts.tenantIds, opts.endNow);
  for (const line of formatReport(reports, opts.endNow)) opts.log(line);
  if (!opts.apply || !actorUserId) {
    opts.log('');
    opts.log('Dry run: nothing changed. Run with --apply --actor <super admin email> to apply.');
    return { reports, ended: [], moved: [], paused: [] };
  }

  const pausing = reports.filter((r) => r.wouldPause);
  if (pausing.length && !opts.allowPause) {
    throw new ReleaseRefused(
      `Refused: ${pausing.length} organisation(s) would have members paused (${pausing.map((r) => r.name).join(', ')}). ` +
        'Nothing was changed. Resolve them first, or run again with --allow-pause.'
    );
  }

  const ended: string[] = [];
  const moved: string[] = [];
  for (const report of reports) {
    if (report.action !== 'END_SUBSCRIPTION_NOW' && report.action !== 'MOVE_TO_FREE') continue;
    const done = await applyChange(report, report.action, actorUserId, now, opts.endNow);
    if (!done) {
      opts.log(`– ${report.name}: changed since it was read; left as it is.`);
    } else if (report.action === 'END_SUBSCRIPTION_NOW') {
      ended.push(report.tenantId);
      opts.log(`✔ ${report.name}: subscription ended now; on Free.`);
    } else {
      moved.push(report.tenantId);
      opts.log(`✔ ${report.name}: moved to Free.`);
    }
  }

  // The seat rule, only with --allow-pause (without it, the gate above saw
  // nobody to pause; anything changed since is left to the hourly job).
  const paused: string[] = [];
  if (opts.allowPause) {
    const changed = new Set([...ended, ...moved]);
    for (const report of reports.filter((r) => !isUntouchable(r.action) && (r.wouldPause || changed.has(r.tenantId)))) {
      const result = await seatLockoutService.applySeatDrop(report.tenantId, { actorUserId, now });
      if (result.dropped) {
        paused.push(report.tenantId);
        opts.log(`✔ ${report.name}: ${result.lockedUserIds.length} member(s) paused, ${result.invitationsCancelled} invitation(s) cancelled.`);
      }
    }
  }
  opts.log('');
  opts.log(`Applied: ${ended.length} subscription(s) ended now; ${moved.length} moved to Free; ${paused.length} organisation(s) had members paused.`);
  return { reports, ended, moved, paused };
};
