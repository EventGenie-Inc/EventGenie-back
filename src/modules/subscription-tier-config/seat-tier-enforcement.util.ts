import { type PlatformRole, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { resolveTenantPlan, type ResolvedPlan, type TenantPlanState } from './effective-plan.util.js';
import { launchLimitMessage, tierRefusalMessage } from './tier-refusal-wording.util.js';

// ─────────────────────────────────────────
//  SEATS (Ticket 14, Round 3, Part A; decision 2)
//
//  maxSeats, per plan (Round 1): empty = unlimited, 0 = no seats beyond the
//  account's creator.
//
//  A seat is:
//  - an active (not suspended) TENANT_ADMIN, EVENT_ADMIN or EVENT_VENDOR
//    (a vendor admin, who manages a vendor space) of the tenant: a user
//    whose tenantId is the tenant's. Vendor admins since Round 3b (Levy,
//    11 Dec), replacing decision 2's "vendors never count" for people;
//  - an unexpired pending invitation to one of those roles (not accepted,
//    not revoked, expiresAt still ahead). Team invitations don't offer the
//    vendor role today (user-invite.service.ts refuses it), so in practice
//    these are admin invitations.
//  Never a seat: the account's creator (Tenant.creatorUserId), super admins
//  (no tenant), suspended members, members locked out by a drop in the
//  seat limit (User.lockedAt, Round 4: seat-lockout.service.ts), expired
//  invitations, and vendor
//  listings and records themselves (VendorSpace, VendorService): a vendor
//  admin counts once, through their own user, however many spaces they
//  manage. A vendor admin with no tenant (a platform-level space's) is no
//  organisation's seat, and linking a user to a space (VendorSpaceUser)
//  changes no count.
//
//  One count (countSeats) and one check (withinSeatLimit), used at every
//  point that can add a seat: inviting to the team and resending an expired
//  invitation (user-invite.service.ts), creating a member directly,
//  reactivating a suspended member, and changing a role into one that takes
//  a seat (user.service.ts). Round 4's reinstatement and the organisation-
//  wide reactivation reuse the same check.
// ─────────────────────────────────────────

type Db = Prisma.TransactionClient | typeof prisma;

export const SEAT_ROLES: readonly PlatformRole[] = ['TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'];
export const takesSeatRole = (role: PlatformRole): boolean => SEAT_ROLES.includes(role);

// Refusal at the seat limit: 403, told apart from the other tier 403s.
export const SEAT_LIMIT_REACHED = 'SEAT_LIMIT_REACHED';

// The account's creator, never a seat: Tenant.creatorUserId; where none is
// recorded (decision 8), the earliest active tenant admin, as the Round 1
// backfill would choose among those who could take a seat. A locked admin
// never stands in (Round 4): the creator is the one person a drop leaves
// unlocked.
export const resolveCreatorUserId = async (tenantId: string, db: Db = prisma): Promise<string | null> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { creatorUserId: true } });
  if (tenant?.creatorUserId) return tenant.creatorUserId;
  const earliest = await db.user.findFirst({
    where: { tenantId, role: 'TENANT_ADMIN', isActive: true, isArchived: false, lockedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  return earliest?.id ?? null;
};

// The tenant's seats in use right now (see above). Pass the transaction to
// count inside a write.
export const countSeats = async (tenantId: string, db: Db = prisma, now: Date = new Date()): Promise<number> => {
  const creatorId = await resolveCreatorUserId(tenantId, db);
  const members = await db.user.count({
    where: {
      tenantId,
      role: { in: [...SEAT_ROLES] },
      isActive: true,
      isArchived: false,
      lockedAt: null,
      ...(creatorId && { id: { not: creatorId } }),
    },
  });
  const invitations = await db.teamInvite.count({
    where: { tenantId, role: { in: [...SEAT_ROLES] }, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
  });
  return members + invitations;
};

export const seatLimitError = (limit: number, plan: ResolvedPlan): HttpError =>
  new HttpError(
    403,
    tierRefusalMessage(
      `The ${plan.name} plan allows a maximum of ${limit} team seat(s). Suspend a team member or cancel a pending invitation, or upgrade your plan to add another.`,
      launchLimitMessage(`You've reached the limit of ${limit} team seat(s)`, 'Suspend a team member or cancel a pending invitation'),
      plan
    ),
    SEAT_LIMIT_REACHED
  );

// THE SEAT CHECK. Runs `write` inside the caller's transaction, which must
// hold the tenant's team lock (userRepository.withTenantTeamLock), so two
// changes at once can't both fit a limit only one fits. The seats are
// counted before and after the write: if the write added a seat and the
// tenant is now over its limit, 403 SEAT_LIMIT_REACHED is thrown, which
// rolls the write back. Counting the result, rather than predicting it,
// keeps one rule for every case (a role change, the creator, a member who
// takes no seat). A change that adds no seat is never refused, even for a
// tenant already over its limit.
//
// The limit is the tenant's current effective plan (a standard tier, or its
// custom tier); empty = unlimited, and then nothing is counted.
export const withinSeatLimit = async <T>(tenantId: string, tx: Prisma.TransactionClient, write: () => Promise<T>): Promise<T> => {
  const tenant = await tenantRepository.findById(tenantId, true);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const plan = await resolveTenantPlan(tenant);
  const limit = plan.values.maxSeats;
  if (limit == null) return write();

  const before = await countSeats(tenantId, tx);
  const result = await write();
  const after = await countSeats(tenantId, tx);
  if (after > before && after > limit) throw seatLimitError(limit, plan);
  return result;
};

// withinSeatLimit for a batch that goes on past a refusal (the super admin's
// organisation-wide reactivation, Round 4): the write runs inside a
// savepoint of the caller's transaction, and at the limit it is rolled back
// to that savepoint and false returned, instead of the 403 that would undo
// the whole transaction. Anything else thrown still propagates.
export const fitsWithinSeatLimit = async (tenantId: string, tx: Prisma.TransactionClient, write: () => Promise<unknown>): Promise<boolean> => {
  await tx.$executeRawUnsafe('SAVEPOINT seat_check');
  try {
    await withinSeatLimit(tenantId, tx, write);
  } catch (err) {
    if (err instanceof HttpError && err.code === SEAT_LIMIT_REACHED) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT seat_check');
      return false;
    }
    throw err;
  }
  await tx.$executeRawUnsafe('RELEASE SAVEPOINT seat_check');
  return true;
};

// The seats in use and the limit, for the tenant's plan usage
// (GET /api/tenants/me's seatLimit). limit null = unlimited.
export const resolveSeatUsage = async (tenant: TenantPlanState & { id: string }): Promise<{ limit: number | null; currentCount: number }> => {
  const [plan, currentCount] = await Promise.all([resolveTenantPlan(tenant), countSeats(tenant.id)]);
  return { limit: plan.values.maxSeats, currentCount };
};
