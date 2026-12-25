import prisma from '../../shared/prisma/prisma.client.js';
import { tenantRepository } from './tenant.repository.js';
import { eventRepository } from '../event/event.repository.js';
import { vendorRepository } from '../vendor/vendor.repository.js';
import { withEffectiveStatus } from '../event/event-status.util.js';
import { withMediaRetention } from '../event/event-media-retention.util.js';
import { withEffectiveTier } from '../subscription/effective-tier.util.js';
import { currentOnceOffOf } from '../subscription/once-off-state.util.js';
import { resolveVendorSpaceLimit } from '../vendor/vendor-tier-enforcement.util.js';
import { planAllowsEvents, resolveActiveEventUsage } from '../subscription-tier-config/event-tier-enforcement.util.js';
import { fitsWithinSeatLimit, resolveSeatUsage } from '../subscription-tier-config/seat-tier-enforcement.util.js';
import { planSettingsFromValues } from '../subscription-tier-config/plan-settings.util.js';
import { customPlanBillingStage, isCustomTierCurrent, resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { customTierRepository } from '../custom-tier/custom-tier.repository.js';
import { type TenantCustomTierView } from '../custom-tier/custom-tier.types.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type ClientTenantDto, type ClientTenantDetailDto, type CustomPlanBillingDto } from './tenant.types.js';
import {
  suspendFirebaseAccount,
  reactivateFirebaseAccount,
} from '../../shared/firebase/firebase-account-status.util.js';
import { revokeAllDeviceTokensForUser, REVOKE_REASON } from '../auth/device-token.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';

// Ticket 22, Round 3: a billed custom plan's state (null: none).
const customPlanBillingOf = async (tenant: {
  id: string;
  customTierId: string | null;
  customTierEndsAt: Date | null;
  customTierGraceEndsAt: Date | null;
}): Promise<CustomPlanBillingDto | null> => {
  const stage = customPlanBillingStage(tenant);
  if (!stage) return null;
  const [tier, open] = await Promise.all([
    customTierRepository.findById(tenant.customTierId!),
    prisma.customPlanInvoice.findFirst({
      where: { tenantId: tenant.id, customTierId: tenant.customTierId!, status: 'ISSUED' },
      select: { id: true, number: true, amountCents: true, dueAt: true },
    }),
  ]);
  return { stage, customTierName: tier?.name ?? null, endsAt: tenant.customTierEndsAt!, graceEndsAt: tenant.customTierGraceEndsAt!, openInvoice: open };
};

// Deliberate, hand-picked projection (ClientTenantDto) — see that
// type's own comment. Every method below that hands a Tenant back to
// tenant.router.ts (and from there, a browser) goes through this;
// tenantRepository.findById itself stays a full, unselected row
// because the subscription-tier-config/*-tier-enforcement.util.ts
// family calls it directly (bypassing this service entirely) and needs
// the full subscription-state columns for resolveEffectiveTier.
const toClientTenant = (
  tenant: {
    id: string;
    name: string;
    slug: string;
    email: string;
    subscriptionTier: ClientTenantDto['subscriptionTier'];
    subscriptionStatus: ClientTenantDto['subscriptionStatus'];
    createdAt: Date;
    isInternal: boolean;
  },
  customTier: TenantCustomTierView | null
): ClientTenantDto => ({
  id: tenant.id,
  name: tenant.name,
  slug: tenant.slug,
  email: tenant.email,
  subscriptionTier: tenant.subscriptionTier,
  subscriptionStatus: tenant.subscriptionStatus,
  createdAt: tenant.createdAt,
  customTier,
  isInternal: tenant.isInternal,
});

// The tenant's custom tier while it is current, from the tier already read.
const currentCustomTier = (
  tenant: { customTierId: string | null; customTierEndsAt: Date | null },
  tier: { id: string; name: string; description: string | null } | null
): TenantCustomTierView | null =>
  tier && isCustomTierCurrent(tenant) ? { id: tier.id, name: tier.name, description: tier.description, endsAt: tenant.customTierEndsAt } : null;

export const tenantService = {

  // Routed through withEffectiveTier (Subscription Billing batch), same
  // shape as event.service.ts's withEffectiveStatus — a client-facing
  // tenant read must show the CURRENT effective tier, never the raw
  // stored one, or a lapsed tenant's own frontend (GET /api/tenants/me)
  // would keep offering features it no longer has.
  getAll: async (): Promise<ClientTenantDto[]> =>
    (await tenantRepository.findAll()).map((tenant) => toClientTenant(withEffectiveTier(tenant), currentCustomTier(tenant, tenant.customTier))),

  getById: async (id: string, includeArchived = false): Promise<ClientTenantDto> => {
    const tenant = await tenantRepository.findById(id, includeArchived);
    if (!tenant) throw new Error('Tenant not found');
    const tier = isCustomTierCurrent(tenant) ? await customTierRepository.findById(tenant.customTierId!) : null;
    return toClientTenant(withEffectiveTier(tenant), currentCustomTier(tenant, tier));
  },

  // Client-facing single-tenant read (GET /api/tenants/me, and
  // SUPER_ADMIN's GET /api/tenants/:id) — adds vendorSpaceLimit on top of
  // getById's projection.
  //
  // Deliberately NOT folded into getById itself: getById is also the bare
  // ownership/existence check getUsers/getEvents/suspend/reactivate call
  // purely for its 404 side effect, discarding the return value — paying
  // two extra queries (tier config + vendor space count) on every one of
  // those internal calls would be the same unnecessary tax event.service.
  // ts's getById/getDetail split exists to avoid (see that module's own
  // comment on getDetail). Also deliberately NOT folded into getAll's
  // toClientTenant projector — that would turn the SUPER_ADMIN tenant
  // list into an N+1 query across every tenant on the platform.
  //
  // vendorSpaceLimit.limit reuses resolveVendorSpaceLimit — the exact
  // resolution assertVendorSpaceCreatable enforces at write time — so
  // this can never tell a tenant they have room only for the write to
  // then be refused. currentCount is vendorRepository.
  // countActiveSpacesForTenant, the exact denominator that check compares
  // against.
  getDetail: async (id: string, includeArchived = false): Promise<ClientTenantDetailDto> => {
    const tenant = await tenantRepository.findById(id, includeArchived);
    if (!tenant) throw new HttpError(404, 'Tenant not found');

    const effectiveTenant = withEffectiveTier(tenant);
    // What the tenant's effective plan allows (a standard tier, or its
    // custom tier while current), resolved exactly as the server enforces it
    // (effective-plan.util.ts, plan-settings.util.ts). The frontend decides
    // what to show from these, never from subscriptionTier's name.
    const plan = await resolveTenantPlan(tenant);
    const planSettings = planSettingsFromValues(plan.values);
    const client = toClientTenant(effectiveTenant, plan.customTier);
    // Plan usage (Ticket 14, Round 3): the active events and the seats in
    // use, each with its limit, from the same count and limit the checks
    // enforce (eventRepository.countActive, countSeats). Seats only with the
    // teamMembers feature, as planSettings shows maxSeats.
    const usage = {
      onceOff: currentOnceOffOf(tenant),
      eventLimit: await resolveActiveEventUsage(tenant),
      eventsEnabled: tenant.isInternal || planAllowsEvents(plan.values),
      customPlanBilling: await customPlanBillingOf(tenant),
      ...(isFeatureEnabled('teamMembers') && { seatLimit: await resolveSeatUsage(tenant) }),
    };
    // A switched-off feature's limit is never shown to a tenant: with
    // vendors off there is no vendorSpaceLimit at all.
    if (!isFeatureEnabled('vendors')) return { ...client, planSettings, ...usage };

    const [limitInfo, currentCount] = await Promise.all([
      resolveVendorSpaceLimit(tenant),
      vendorRepository.countActiveSpacesForTenant(id),
    ]);

    return {
      ...client,
      planSettings,
      ...usage,
      vendorSpaceLimit: {
        limit: limitInfo.limit, // null = unlimited; present whenever the vendors feature is on
        currentCount,
      },
    };
  },

  // Ticket 14: the account's creator, for the super admin's tenant view
  // (GET /api/tenants/:id). Not on ClientTenantDto, which /me shares.
  getCreatorUserId: async (id: string): Promise<string | null> =>
    (await tenantRepository.findById(id, true))?.creatorUserId ?? null,

  getUsers: async (id: string) => {
    await tenantService.getById(id);
    // Super Admin oversight view — must include suspended users so they
    // remain visible and reactivatable, not just active ones.
    return tenantRepository.findAllUsersByTenant(id, true);
  },

  // Super Admin oversight view — must include archived events so they
  // remain visible and reactivatable, not just active ones (the same
  // bug that shipped three times for user.reactivate/tenant.reactivate/
  // invite.reactivate: archiving hid the record from the only list that
  // could restore it). Routed through withEffectiveStatus like every
  // other event list, so an archived-but-would-otherwise-be-COMPLETED
  // event still reports correctly.
  getEvents: async (id: string) => {
    await tenantService.getById(id);
    const events = await eventRepository.findAll(id, 'ALL');
    return events.map(withEffectiveStatus).map((event) => withMediaRetention(event));
  },

  // Locks out the entire tenant and cascades to archiving every
  // User under it. Reversible via reactivate — Super Admin never
  // deletes data.
  suspend: async (id: string, superAdminUserId: string) => {
    await tenantService.getById(id);

    const users = await tenantRepository.findAllUsersByTenant(id);

    await prisma.$transaction(async (tx) => {
      await tx.tenant.update({
        where: { id },
        data: { subscriptionStatus: 'SUSPENDED' },
      });

      for (const user of users) {
        await tx.user.update({
          where: { id: user.id },
          data: { isArchived: true, isActive: false },
        });
      }

      await adminAuditService.record({
        actorUserId: superAdminUserId,
        tenantId: id,
        action: ADMIN_AUDIT_ACTIONS.TENANT_SUSPENDED,
        details: { usersSuspended: users.map((u) => u.id) },
      }, tx);
    }, {
      // Task 0 (Subscription Billing batch) audit: this loop was one of
      // several prisma.$transaction calls found with NEITHER timeout nor
      // maxWait set — Prisma's defaults (~2s to acquire a connection,
      // ~5s to execute) are tuned for a warm pool and a small, fixed
      // statement count. A tenant's user count is unbounded (every
      // TENANT_ADMIN/EVENT_ADMIN/EVENT_VENDOR under it), making this the
      // same shape of bug bulkCreateWithInvites and rsvp.service.ts's
      // transaction already hit — sequential per-row round trips inside
      // one interactive transaction. Fixed here defensively rather than
      // waiting for a large tenant to hit it in production.
      maxWait: 10000,
      timeout: 15000,
    });

    for (const user of users) {
      await suspendFirebaseAccount(user.firebaseUid);
      // Trusted Devices — same reasoning as user.service.ts's individual
      // archive(): not what makes the suspension effective immediately
      // (subscriptionStatus/isActive already do that), but without it a
      // device trusted before the suspension stays trusted the instant
      // the tenant is reactivated.
      await revokeAllDeviceTokensForUser(user.id, REVOKE_REASON.USER_SUSPENDED);
    }

    return tenantService.getById(id);
  },

  reactivate: async (id: string, superAdminUserId: string) => {
    // includeArchived: true — the whole point of reactivate is to find a
    // tenant that is currently archived and un-archive it. Currently
    // dormant in practice since nothing sets Tenant.isArchived = true yet
    // (tenant suspension uses subscriptionStatus instead), but this must
    // not be left broken for whenever an archive path is added.
    await tenantService.getById(id, true);

    // Per the agreed v1 approach, this reactivates the users under the
    // tenant, including any that may have been individually suspended
    // before the tenant-wide suspension. A future version could track
    // suspension origin (individual vs cascade) to preserve individual
    // suspensions through a tenant reactivation — out of scope for v1.
    //
    // Ticket 14, Round 4: each one is held to the plan's seat limit
    // (fitsWithinSeatLimit, the same check as reactivating one member),
    // oldest first, under the team lock. One who would take a seat over the
    // limit stays suspended (listed in the audit entry as
    // usersLeftSuspended) for a tenant admin to reactivate once there is
    // room. Members locked out by a seat drop stay locked: lockedAt is never
    // touched here, and a locked member takes no seat, so un-suspending them
    // is never refused. Their Firebase account is re-enabled like everyone
    // else's, so signing in reaches the API's SEAT_LOCKED answer.
    const users = await prisma.user.findMany({
      where: { tenantId: id, isArchived: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const reactivatedUsers: typeof users = [];
    const leftSuspended: string[] = [];
    await prisma.$transaction(async (tx) => {
      // The team lock (userRepository.withTenantTeamLock's row lock), taken
      // first so the seat count can't move under us.
      await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${id} FOR UPDATE`;
      await tx.tenant.update({
        where: { id },
        // isArchived is included alongside subscriptionStatus — without it,
        // an archived tenant's lookup would find it (per the fix above) but
        // this mutation would never actually un-archive it.
        data: { subscriptionStatus: 'ACTIVE', isArchived: false },
      });

      for (const user of users) {
        const fits = await fitsWithinSeatLimit(id, tx, () =>
          tx.user.update({ where: { id: user.id }, data: { isArchived: false, isActive: true } })
        );
        if (fits) reactivatedUsers.push(user);
        else leftSuspended.push(user.id);
      }

      await adminAuditService.record({
        actorUserId: superAdminUserId,
        tenantId: id,
        action: ADMIN_AUDIT_ACTIONS.TENANT_REACTIVATED,
        details: { usersReactivated: reactivatedUsers.map((u) => u.id), usersLeftSuspended: leftSuspended },
      }, tx);
    }, {
      // Same reasoning as suspend()'s identical transaction above —
      // Task 0 audit, unbounded per-user loop.
      maxWait: 10000,
      timeout: 15000,
    });

    for (const user of reactivatedUsers) {
      await reactivateFirebaseAccount(user.firebaseUid);
    }

    return tenantService.getById(id);
  },
};
