import { type SubscriptionTier } from '@prisma/client';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { resolveEventPlan, resolveTenantPlan, type ResolvedPlan, type TenantPlanState } from '../subscription-tier-config/effective-plan.util.js';
import { vendorRepository } from './vendor.repository.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import { launchLimitMessage, launchUnavailableMessage, tierRefusalMessage } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { VENDOR_ERROR_CODES } from './vendor.types.js';
import type prisma from '../../shared/prisma/prisma.client.js';
import { type Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient | typeof prisma;

export interface VendorSpaceLimitInfo {
  limit: number | null; // effective ceiling on active vendor spaces for this tenant; null = unlimited
  tenantTier: SubscriptionTier | null; // the effective standard tier; null on a custom tier (plan.name names it)
  plan: ResolvedPlan;
  vendorMarketplace: boolean; // whether this tier can use the vendor marketplace at all
}

// The single resolution point for "how many active vendor spaces can this
// tenant have, right now" — shared by the creatable and restorable checks
// (below) and tenant.service.ts's getDetail (which surfaces it read-only to
// the owning tenant via GET /api/tenants/me). Deliberately one function, same
// reasoning as guest-tier-enforcement.util.ts's resolveGuestLimit: a
// second, independent derivation would drift the moment a tier config
// changes, and the disagreement would show up as "the UI said there was
// room, then the write was refused."
//
// Takes the already-fetched tenant (not a bare tenantId), same shape as
// resolveGuestLimit taking the fetched event — a caller that already has
// the tenant row (tenant.service.ts's getDetail) doesn't pay for a second
// lookup, and there is exactly one config fetch here shared by both the
// capability gate and the numeric ceiling below.
export const resolveVendorSpaceLimit = async (tenant: TenantPlanState): Promise<VendorSpaceLimitInfo> => {
  const plan = await resolveTenantPlan(tenant);
  return {
    limit: plan.values.maxVendorSpaces,
    tenantTier: plan.tier,
    plan,
    vendorMarketplace: plan.values.vendorMarketplace,
  };
};

// ─────────────────────────────────────────
//  THE WORDING — the shared upgrade wording every other plan refusal uses
//  ("The <plan> plan doesn't include …. Upgrade your plan to …"), through
//  tierRefusalMessage (payments off: the free-trial wording; a custom tier:
//  its own plan named, never one to buy). The tenant's own plan is the only
//  plan a vendor refusal names: never one to upgrade to (Levy, 2026-12-13).
// ─────────────────────────────────────────

const marketplaceRefusal = (plan: ResolvedPlan, toDoWhat: string, code?: string): HttpError =>
  new HttpError(
    403,
    tierRefusalMessage(
      `The ${plan.name} plan doesn't include the vendor marketplace. Upgrade your plan to ${toDoWhat}.`,
      launchUnavailableMessage('The vendor marketplace'),
      plan
    ),
    code
  );

type SpaceAction = 'create' | 'restore' | 'restoreForOrganisation';

const limitRefusal = (plan: ResolvedPlan, limit: number, action: SpaceAction): HttpError => {
  const what = `${limit} active vendor space(s)`;
  const [planMessage, launchMessage] =
    action === 'create'
      ? [
          `The ${plan.name} plan allows a maximum of ${what}. Archive an existing space or upgrade your plan to add another.`,
          launchLimitMessage(`You've reached the limit of ${what}`, 'Archive a space you no longer need'),
        ]
      : action === 'restore'
        ? [
            `The ${plan.name} plan allows a maximum of ${what}. Archive another space or upgrade your plan to restore this one.`,
            launchLimitMessage(`You've reached the limit of ${what}`, 'Archive another space to restore this one'),
          ]
        : // A super admin restoring it (approving a request, or directly), as
          // an archived event's restore is worded (assertEventRestorable).
          [
            `This organisation's ${plan.name} plan allows a maximum of ${what}. Archive another of its spaces, then restore this one.`,
            `This organisation has reached its limit of ${what} during its free trial. Archive another of its spaces, then restore this one.`,
          ];
  return new HttpError(403, tierRefusalMessage(planMessage, launchMessage, plan), VENDOR_ERROR_CODES.SPACE_LIMIT_REACHED);
};

// The one check behind creating and restoring a space: the plan's
// vendorMarketplace gate, then maxVendorSpaces against the active spaces
// (not archived; the same count /me's vendorSpaceLimit shows). Run inside
// the write's transaction after vendorRepository.lockVendorSpaces, so two at
// once queue and the second counts the first. 403; the limit with
// VENDOR_SPACE_LIMIT_REACHED.
//
// tenantId null: a SUPER_ADMIN-managed, tenant-less vendor space
// (VendorSpace.tenantId is nullable — a real, distinct case). No tenant plan
// applies to a space nobody's tenant owns, so this is a no-op for it.
const assertVendorSpaceAvailable = async (tenantId: string | null, action: SpaceAction, db?: Db): Promise<void> => {
  if (!tenantId) return;

  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');

  const resolved = await resolveVendorSpaceLimit(tenant);

  // vendorMarketplace is an all-or-nothing capability gate, read at runtime,
  // never hardcoded, so a Super Admin toggling it takes effect immediately.
  if (!resolved.vendorMarketplace) {
    throw marketplaceRefusal(resolved.plan, action === 'create' ? 'add a vendor space' : 'restore a vendor space');
  }

  // maxVendorSpaces: null means unlimited, as maxEvents/maxGuestsPerEvent.
  if (resolved.limit !== null) {
    const activeCount = await vendorRepository.countActiveSpacesForTenant(tenantId, db);
    if (activeCount >= resolved.limit) throw limitRefusal(resolved.plan, resolved.limit, action);
  }
};

// Before creating a vendor space (POST /api/vendors), in its transaction.
export const assertVendorSpaceCreatable = (tenantId: string | null, db?: Db): Promise<void> =>
  assertVendorSpaceAvailable(tenantId, 'create', db);

// Before restoring an archived space, in its transaction: when a tenant
// user asks (the request, worded for them) and when a super admin restores
// it (approving the request, or directly: worded for the organisation).
export const assertVendorSpaceRestorable = (tenantId: string | null, audience: 'tenant' | 'superAdmin', db?: Db): Promise<void> =>
  assertVendorSpaceAvailable(tenantId, audience === 'tenant' ? 'restore' : 'restoreForOrganisation', db);

// The same check, answered instead of thrown: whether restoring one more
// space fits now, and the refusal's words when it doesn't. For the
// restore-eligibility read and the super admin's request list.
export const vendorSpaceRestoreCheck = async (
  tenantId: string,
  audience: 'tenant' | 'superAdmin'
): Promise<{ canRestore: boolean; activeVendorSpaces: number; maximumVendorSpaces: number | null; message: string | null }> => {
  const activeVendorSpaces = await vendorRepository.countActiveSpacesForTenant(tenantId);
  const tenant = await tenantRepository.findById(tenantId);
  const maximumVendorSpaces = tenant ? (await resolveVendorSpaceLimit(tenant)).limit : null;
  try {
    await assertVendorSpaceRestorable(tenantId, audience);
    return { canRestore: true, activeVendorSpaces, maximumVendorSpaces, message: null };
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 403) {
      return { canRestore: false, activeVendorSpaces, maximumVendorSpaces, message: err.message };
    }
    throw err;
  }
};

// Called before a DISCOVERY search (findNearbyVendors / getBrowseVendors).
// This is the OTHER side of vendorMarketplace: not just "can this tenant
// be found as a vendor" but "can this tenant's organisers use the
// marketplace to search for vendors at all". Same boolean, same
// all-or-nothing gate, checked against the SEARCHING tenant rather than
// a target being created.
//
// tenantId null (SUPER_ADMIN) always passes — there's no tenant plan to
// check against, and the platform owner isn't bound by one.
export const assertVendorMarketplaceAccessible = async (tenantId: string | null): Promise<void> => {
  if (!tenantId) return;

  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');

  // Organiser browsing for their own event planning — not guest-facing,
  // so a lapsed tenant losing search access breaks nothing already live.
  const plan = await resolveTenantPlan(tenant);
  if (!plan.values.vendorMarketplace) throw marketplaceRefusal(plan, 'search for vendors');
};

// Before a vendor image is signed for a tenant's space (vendor-images.service.ts):
// the same gate, worded for the listing.
export const assertVendorImagesAvailable = async (tenantId: string): Promise<void> => {
  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const plan = await resolveTenantPlan(tenant);
  if (!plan.values.vendorMarketplace) throw marketplaceRefusal(plan, 'add images to a vendor listing');
};

// Before a vendor admin is invited, or their invitation resent
// (user-invite.service.ts), or created directly (user.service.ts create,
// worded 'add a vendor admin'): the same gate, worded for the invitation, with
// VENDOR_MARKETPLACE_UNAVAILABLE so the team screen can tell it from the
// seat limit's 403.
export const assertVendorAdminInvitable = async (tenantId: string, toDoWhat = 'invite a vendor admin'): Promise<void> => {
  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const plan = await resolveTenantPlan(tenant);
  if (!plan.values.vendorMarketplace) {
    throw marketplaceRefusal(plan, toDoWhat, VENDOR_ERROR_CODES.MARKETPLACE_UNAVAILABLE);
  }
};

// Called before EVENT-SCOPED discovery (vendor.service.ts's
// getNearbyVendorsForEvent) — "uses the event's own coordinates," per
// the batch prompt's own classification, unlike the plain
// tenant-scoped assertVendorMarketplaceAccessible above (general
// browse / nearby search with no event involved). Takes the full
// fetched event, not a bare tenantId, so a missed call site falls back
// to the wrong (tenant-only) function rather than silently resolving
// entitlement incorrectly through this one.
export const assertEventVendorMarketplaceAccessible = async (event: EntitlementDerivableEvent): Promise<void> => {
  const tenant = await tenantRepository.findById(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');

  const plan = await resolveEventPlan(tenant, event);
  if (!plan.values.vendorMarketplace) throw marketplaceRefusal(plan, 'search for vendors');
};
