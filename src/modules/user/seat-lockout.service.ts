import { type SubscriptionTier, type Tenant } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { revokeFirebaseSessions } from '../../shared/firebase/firebase-account-status.util.js';
import { revokeAllDeviceTokensForUser, REVOKE_REASON } from '../auth/device-token.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { customPlanBillingStage, resolvePlanIdentity, resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { SEAT_ROLES, countSeats, resolveCreatorUserId } from '../subscription-tier-config/seat-tier-enforcement.util.js';
import { userRepository } from './user.repository.js';
import { sendEmail } from '../../shared/messaging/email.engine.js';
import { buildSeatDropEmail } from './seat-drop-email.util.js';

// ─────────────────────────────────────────
//  LOCKOUT ON A SEAT DROP (Ticket 14, Round 4, Part B; decisions 4 to 7)
//
//  A drop is any time an organisation's seat limit (its plan's maxSeats) is
//  below its current seat count (countSeats), whatever the cause: the plan
//  lowered (a refund, a paid plan ending, a downgrade), a custom tier
//  assigned, changed or ended, a once-off ending (Round 8 calls the same
//  code), or the super admin lowering a tier's maxSeats.
//
//  On a drop, in one transaction under the team lock:
//  - every active team member (tenant, event and vendor admins, not
//    suspended) except the account's creator is locked: User.lockedAt and
//    lockedReason set. Not removed, not suspended, assignments and vendor
//    space links kept. A locked member takes no seat and can't sign in
//    (SEAT_LOCKED, seat-locked.util.ts).
//  - every open team invitation (not accepted, not revoked) is cancelled
//    (revokedAt).
//  Then, after the commit, each locked member's sessions end: Firebase
//  refresh tokens revoked (the account stays enabled) and trusted devices
//  revoked, the same revocation suspension uses.
//
//  No drop (no limit, or the team still fits): nothing at all happens.
//  Running it twice is harmless: once locked and cancelled, the seat count
//  is 0, so the second run finds no drop.
//
//  Members come back one at a time through reinstatement
//  (userService.reinstate), each through withinSeatLimit.
//
//  Called wherever a plan or custom tier changes (subscription webhooks,
//  refunds, custom tier assign / unassign / edit, the standard tier edit)
//  and by the hourly maintenance job as a safety net for changes nobody
//  triggered (a period or a custom tier ending, a grace period lapsing).
//
//  Round 8: when nobody triggered it (notifyCreator: a once-off ending, a
//  paid period ending or settling, a custom tier expiring, the hourly
//  safety net) and anyone was paused, the account's creator is emailed
//  once, after the commit: the plan they are now on, how many were paused,
//  and a link to Team > Users (seat-drop-email.util.ts). Once per drop: a
//  second run finds no drop. Never thrown: a failed send is logged.
//
//  With the teamMembers feature off nothing is locked: no one could
//  reinstate anyone (the team routes are behind it), and seats are only
//  checked through those routes. The hourly job applies the rule once it
//  is back on.
// ─────────────────────────────────────────

// User.lockedReason.
export const LOCK_REASON = {
  SEAT_LIMIT_DROP: 'SEAT_LIMIT_DROP',
  // Ticket 22, Round 3 (Levy, 25 Dec): locked while the organisation's
  // billed custom plan had fallen back to the plan underneath, unpaid past
  // its grace. Stored as "CUSTOM_PLAN_FALLBACK:<grace end ISO>", naming the
  // fallback, so a payment reinstates exactly these members and no one
  // locked for any other reason.
  CUSTOM_PLAN_FALLBACK: 'CUSTOM_PLAN_FALLBACK',
} as const;

// The lock reason for a drop applied now: the fallback's when the
// organisation is on the plan underneath of its billed custom plan (by the
// billing sweep, the hourly safety net or any other path), else the plain
// seat-drop reason.
export const lockReasonFor = (
  tenant: Pick<Tenant, 'customTierId' | 'customTierEndsAt' | 'customTierGraceEndsAt'>,
  now: Date
): string =>
  customPlanBillingStage(tenant, now) === 'ENDED'
    ? `${LOCK_REASON.CUSTOM_PLAN_FALLBACK}:${tenant.customTierGraceEndsAt!.toISOString()}`
    : LOCK_REASON.SEAT_LIMIT_DROP;

export const isCustomPlanFallbackLock = (reason: string | null | undefined): boolean =>
  !!reason && reason.startsWith(`${LOCK_REASON.CUSTOM_PLAN_FALLBACK}:`);

export interface FallbackReinstateResult {
  limit: number | null;
  reinstatedUserIds: string[];
  stillLockedUserIds: string[];
}

// The seat limit a preview asks about (?maxSeats=): empty, "null" or left
// out = unlimited (null); otherwise a whole number from 0 to the database's
// integer range, else 422.
export const parsePreviewMaxSeats = (raw: unknown): number | null => {
  if (raw === undefined || raw === null || raw === '' || raw === 'null') return null;
  const value = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isSafeInteger(value) || value > 2_147_483_647) {
    throw new HttpError(422, 'maxSeats must be a whole number of 0 or more, or empty for no limit.');
  }
  return value;
};

export interface SeatDropResult {
  dropped: boolean;
  limit: number | null;
  seatsBefore: number;
  lockedUserIds: string[];
  invitationsCancelled: number;
}

const noDrop = (limit: number | null, seatsBefore = 0): SeatDropResult => ({
  dropped: false,
  limit,
  seatsBefore,
  lockedUserIds: [],
  invitationsCancelled: 0,
});

// The tenant's seat limit now (null = unlimited).
const seatLimitOf = async (tenant: Tenant, now: Date): Promise<number | null> =>
  (await resolveTenantPlan(tenant, now)).values.maxSeats;

export interface SeatDropOptions {
  // The super admin whose change caused it (audited).
  actorUserId?: string;
  // Nobody triggered it: email the creator when anyone was paused (Round 8).
  notifyCreator?: boolean;
}

interface SeatDropNotice {
  to: string;
  organisationName: string;
  planName: string;
  paused: number;
  seatLimit: number;
}

const emailCreator = async (notice: SeatDropNotice, tenantId: string): Promise<void> => {
  try {
    const result = await sendEmail(buildSeatDropEmail(notice));
    if (!result.ok) console.error(`[seats] the team-paused email to tenant ${tenantId}'s creator failed: ${result.reason}`);
  } catch (err) {
    console.error(`[seats] the team-paused email to tenant ${tenantId}'s creator failed:`, err);
    reportError(err);
  }
};

export const seatLockoutService = {
  // THE DROP RULE for one organisation (see above). actorUserId: the super
  // admin whose change caused it, for the audit log (TEAM_LOCKED_SEAT_DROP).
  applySeatDrop: async (tenantId: string, opts: SeatDropOptions & { now?: Date } = {}): Promise<SeatDropResult> => {
    if (!isFeatureEnabled('teamMembers')) return noDrop(null);
    const now = opts.now ?? new Date();

    const result = await userRepository.withTenantTeamLock(tenantId, async (tx) => {
      // The plan is read once the lock is held, so a change committed just
      // before is seen.
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      const none = { firebaseUids: [] as string[], notice: null as SeatDropNotice | null };
      if (!tenant || tenant.isInternal) return { result: noDrop(null), ...none };
      const plan = await resolveTenantPlan(tenant, now);
      const limit = plan.values.maxSeats;
      if (limit == null) return { result: noDrop(null), ...none };

      const seatsBefore = await countSeats(tenantId, tx, now);
      if (seatsBefore <= limit) return { result: noDrop(limit, seatsBefore), ...none };

      const creatorId = await resolveCreatorUserId(tenantId, tx);
      const members = await tx.user.findMany({
        where: {
          tenantId,
          role: { in: [...SEAT_ROLES] },
          isActive: true,
          isArchived: false,
          lockedAt: null,
          ...(creatorId && { id: { not: creatorId } }),
        },
        select: { id: true, firebaseUid: true },
      });
      const lockedReason = lockReasonFor(tenant, now);
      await tx.user.updateMany({
        where: { id: { in: members.map((m) => m.id) }, lockedAt: null },
        data: { lockedAt: now, lockedReason },
      });
      // Which members this fallback locked, for the audit log (the members'
      // lockedReason holds it too).
      if (isCustomPlanFallbackLock(lockedReason) && members.length) {
        await adminAuditService.record(
          {
            actorUserId: opts.actorUserId ?? 'system',
            tenantId,
            action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_FALLBACK_SEATS_LOCKED,
            details: {
              customTierId: tenant.customTierId,
              graceEndsAt: tenant.customTierGraceEndsAt,
              lockedReason,
              limit,
              seatsBefore,
              lockedUserIds: members.map((m) => m.id),
            },
          },
          tx
        );
      }
      const cancelled = await tx.teamInvite.updateMany({
        where: { tenantId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });

      const dropResult: SeatDropResult = {
        dropped: true,
        limit,
        seatsBefore,
        lockedUserIds: members.map((m) => m.id),
        invitationsCancelled: cancelled.count,
      };
      if (opts.actorUserId) {
        await adminAuditService.record(
          {
            actorUserId: opts.actorUserId,
            tenantId,
            action: ADMIN_AUDIT_ACTIONS.TEAM_LOCKED_SEAT_DROP,
            details: { limit, seatsBefore, lockedUserIds: dropResult.lockedUserIds, invitationsCancelled: cancelled.count },
          },
          tx
        );
      }
      // Round 8: the creator's address, read under the same lock.
      const creator =
        opts.notifyCreator && !opts.actorUserId && creatorId && members.length
          ? await tx.user.findUnique({ where: { id: creatorId }, select: { email: true } })
          : null;
      const notice: SeatDropNotice | null = creator?.email
        ? { to: creator.email, organisationName: tenant.name, planName: plan.name, paused: members.length, seatLimit: limit }
        : null;
      return { result: dropResult, firebaseUids: members.map((m) => m.firebaseUid), notice };
    });

    // After the commit: their sessions end. The API already refuses them on
    // the next request (auth.middleware.ts reads lockedAt); this makes them
    // sign in again, which also says why.
    for (const [i, userId] of result.result.lockedUserIds.entries()) {
      await revokeFirebaseSessions(result.firebaseUids[i] as string);
      await revokeAllDeviceTokensForUser(userId, REVOKE_REASON.SEAT_LOCKED);
    }
    if (result.notice) await emailCreator(result.notice, tenantId);
    return result.result;
  },

  // For the paths that change a plan as part of something else (a webhook, a
  // refund, a custom tier change): the plan change has already committed and
  // must stand, so a failure here is logged and reported, never thrown. The
  // hourly job applies the rule again.
  applySeatDropSafely: async (tenantId: string, opts: SeatDropOptions = {}): Promise<SeatDropResult | null> => {
    try {
      return await seatLockoutService.applySeatDrop(tenantId, opts);
    } catch (err) {
      console.error(`[seats] could not apply the seat drop rule to tenant ${tenantId}; the hourly job retries:`, err);
      reportError(err);
      return null;
    }
  },

  // Ticket 22, Round 3 (Levy, 25 Dec): an invoice paid (in grace or after
  // falling back) reinstates the members a custom plan fallback locked
  // (lockedReason CUSTOM_PLAN_FALLBACK:…), oldest member first, up to the
  // restored plan's seat limit; never anyone locked for another reason. A
  // suspended one takes no seat, so is always reinstated; an archived one is
  // left. Under the team lock, audited CUSTOM_PLAN_SEATS_REINSTATED.
  reinstateFallbackLocked: async (
    tenantId: string,
    opts: { actorUserId?: string | null; invoiceId: string; invoiceNumber: string; now?: Date }
  ): Promise<FallbackReinstateResult> => {
    const none: FallbackReinstateResult = { limit: null, reinstatedUserIds: [], stillLockedUserIds: [] };
    if (!isFeatureEnabled('teamMembers')) return none;
    const now = opts.now ?? new Date();
    return userRepository.withTenantTeamLock(tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
      if (!tenant) return none;
      const candidates = await tx.user.findMany({
        where: { tenantId, lockedAt: { not: null }, lockedReason: { startsWith: `${LOCK_REASON.CUSTOM_PLAN_FALLBACK}:` } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, isActive: true, isArchived: true, lockedReason: true },
      });
      if (candidates.length === 0) return none;
      const limit = (await resolveTenantPlan(tenant, now)).values.maxSeats;
      const reinstatedUserIds: string[] = [];
      const stillLockedUserIds: string[] = [];
      for (const member of candidates) {
        const fits = !member.isArchived && (!member.isActive || limit == null || (await countSeats(tenantId, tx, now)) < limit);
        if (!fits) {
          stillLockedUserIds.push(member.id);
          continue;
        }
        await userRepository.reinstate(member.id, tx);
        reinstatedUserIds.push(member.id);
      }
      await adminAuditService.record(
        {
          actorUserId: opts.actorUserId ?? 'system',
          tenantId,
          action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_SEATS_REINSTATED,
          details: {
            invoiceId: opts.invoiceId,
            invoiceNumber: opts.invoiceNumber,
            limit,
            reinstatedUserIds,
            stillLockedUserIds,
            lockedReasons: [...new Set(candidates.map((c) => c.lockedReason))],
          },
        },
        tx
      );
      return { limit, reinstatedUserIds, stillLockedUserIds };
    });
  },

  // As above, after a payment has committed: logged and reported, never thrown.
  reinstateFallbackLockedSafely: async (
    tenantId: string,
    opts: { actorUserId?: string | null; invoiceId: string; invoiceNumber: string }
  ): Promise<FallbackReinstateResult | null> => {
    try {
      return await seatLockoutService.reinstateFallbackLocked(tenantId, opts);
    } catch (err) {
      console.error(`[seats] could not reinstate tenant ${tenantId}'s members after invoice ${opts.invoiceNumber}; reinstate them one at a time:`, err);
      reportError(err);
      return null;
    }
  },

  // The organisations on a plan right now: a standard tier (no current
  // custom tier, and that effective tier) or a custom tier (current).
  // Never the internal organisation.
  tenantsOnPlan: async (plan: { tier: SubscriptionTier } | { customTierId: string }, now: Date = new Date()): Promise<Tenant[]> => {
    const tenants = await prisma.tenant.findMany({
      where: { isInternal: false, ...('customTierId' in plan && { customTierId: plan.customTierId }) },
    });
    return tenants.filter((tenant) => {
      const identity = resolvePlanIdentity(tenant, now);
      return 'customTierId' in plan
        ? identity.kind === 'CUSTOM' && identity.customTierId === plan.customTierId
        : identity.kind === 'STANDARD' && identity.tier === plan.tier;
    });
  },

  // The super admin's warning before lowering a tier's maxSeats: how many
  // organisations on it would be over `maxSeats` (null = unlimited: none).
  // Counts as the drop rule does (countSeats).
  previewSeatDrop: async (
    plan: { tier: SubscriptionTier } | { customTierId: string },
    maxSeats: number | null,
    now: Date = new Date()
  ): Promise<{ organisationsOverLimit: number; organisationsOnPlan: number }> => {
    const tenants = await seatLockoutService.tenantsOnPlan(plan, now);
    if (maxSeats == null) return { organisationsOverLimit: 0, organisationsOnPlan: tenants.length };
    let over = 0;
    for (const tenant of tenants) {
      if ((await countSeats(tenant.id, prisma, now)) > maxSeats) over++;
    }
    return { organisationsOverLimit: over, organisationsOnPlan: tenants.length };
  },

  // After a tier's settings are saved: the drop rule for every organisation
  // on it. Each organisation on its own (one failing doesn't stop the rest).
  applySeatDropToPlan: async (
    plan: { tier: SubscriptionTier } | { customTierId: string },
    actorUserId?: string
  ): Promise<{ organisationsLocked: number; membersLocked: number }> => {
    let organisationsLocked = 0;
    let membersLocked = 0;
    for (const tenant of await seatLockoutService.tenantsOnPlan(plan)) {
      const result = await seatLockoutService.applySeatDropSafely(tenant.id, actorUserId ? { actorUserId } : {});
      if (result?.dropped) {
        organisationsLocked++;
        membersLocked += result.lockedUserIds.length;
      }
    }
    return { organisationsLocked, membersLocked };
  },

  // The hourly safety net (payment-maintenance.service.ts): every
  // organisation whose plan has a seat limit and that is over it. Plans with
  // no limit anywhere (today's state) cost one query each for the tiers.
  sweep: async (options: { now?: Date; tenantIds?: string[] } = {}): Promise<{ organisationsLocked: number; membersLocked: number }> => {
    const empty = { organisationsLocked: 0, membersLocked: 0 };
    if (!isFeatureEnabled('teamMembers')) return empty;
    const now = options.now ?? new Date();
    const [limitedTiers, limitedCustomTiers] = await Promise.all([
      prisma.subscriptionTierConfig.count({ where: { maxSeats: { not: null } } }),
      prisma.customTier.count({ where: { maxSeats: { not: null } } }),
    ]);
    if (limitedTiers === 0 && limitedCustomTiers === 0) return empty;

    const tenants = await prisma.tenant.findMany({
      where: { isInternal: false, ...(options.tenantIds && { id: { in: options.tenantIds } }) },
    });
    let organisationsLocked = 0;
    let membersLocked = 0;
    for (const tenant of tenants) {
      const limit = await seatLimitOf(tenant, now);
      if (limit == null || (await countSeats(tenant.id, prisma, now)) <= limit) continue;
      // Nobody triggered these: the creator is told (Round 8).
      const result = await seatLockoutService.applySeatDropSafely(tenant.id, { notifyCreator: true });
      if (result?.dropped) {
        organisationsLocked++;
        membersLocked += result.lockedUserIds.length;
      }
    }
    return { organisationsLocked, membersLocked };
  },
};
