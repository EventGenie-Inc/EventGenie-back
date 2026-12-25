import { type SubscriptionTier, type SubscriptionStatus } from '@prisma/client';
import { type PlanSettings } from '../subscription-tier-config/plan-settings.util.js';
import { type TenantCustomTierView } from '../custom-tier/custom-tier.types.js';
import { type OnceOffCurrent } from '../subscription/once-off-state.util.js';

// Deliberate, hand-picked projection — every tenant.router.ts response
// (me/list/detail/suspend/reactivate) returns exactly this, never the
// raw Prisma row. Tenant carries live Paystack charging credentials
// (paystackAuthorizationCode, paystackSubscriptionEmailToken) alongside
// its own subaccount/subscription bookkeeping — none of it has any
// business reaching a browser, and nothing in eventgenie-front's
// Tenant model (core/models/tenant.model.ts) reads anything beyond
// what's listed here. Built as an explicit allowlist (not a spread of
// the Prisma row) so this can never silently start leaking a field
// added to Tenant later — same reasoning as event-public.service.ts's
// toPublicView and rsvp.service.ts's validate().
export interface ClientTenantDto {
  id: string;
  name: string;
  slug: string;
  email: string;
  // The effective STANDARD tier (billing). On a custom tier, customTier
  // below is the plan; this is what the tenant falls back to after it.
  subscriptionTier: SubscriptionTier;
  subscriptionStatus: SubscriptionStatus;
  createdAt: Date;
  // Custom tiers: the tenant's custom tier while it is current (assigned
  // and before its end date), else null. Display only: what the plan
  // allows is planSettings, never this name.
  customTier: TenantCustomTierView | null;
  // The internal e-velope organisation that holds event templates (only a
  // super admin ever sees it).
  isInternal: boolean;
}

// Vendor Space limit info — added to the allowlist deliberately (see
// tenant.service.ts's getDetail). limit is the same number
// assertVendorSpaceCreatable enforces, via resolveVendorSpaceLimit;
// null means unlimited, distinct from the field being absent (a
// consumer that only checks `!vendorSpaceLimit.limit` cannot tell
// unlimited from zero, so it must check `=== null` explicitly — see
// eventgenie-front's Tenant model for the corresponding field, which
// must do the same).
export interface VendorSpaceLimitDto {
  limit: number | null; // null = unlimited
  currentCount: number; // active (non-archived) vendor spaces this tenant owns right now
}

// Returned only by tenant.service.ts's getDetail (GET /api/tenants/me;
// SUPER_ADMIN's GET /api/tenants/:id uses getById) — never by getAll or getById, which
// stay at plain ClientTenantDto so a tenant list or an internal
// ownership-gate check doesn't pay for the extra vendor-space queries.
// vendorSpaceLimit is absent while the vendors feature is switched off.
export interface ClientTenantDetailDto extends ClientTenantDto {
  // What the effective plan allows (subscription-tier-config/
  // plan-settings.util.ts). The frontend shows or locks features from
  // these, never from subscriptionTier's name.
  planSettings: PlanSettings;
  vendorSpaceLimit?: VendorSpaceLimitDto;
  // Plan usage (Ticket 14, Round 3). eventLimit: the active events
  // (published, not finished or cancelled; Event Pass and granted events
  // never count) and maxEvents. seatLimit: the seats in use (active tenant
  // admins, event admins and vendor admins other than the creator, plus
  // unexpired pending team invitations; Round 3b added vendor admins) and maxSeats; absent while the teamMembers feature is off.
  // limit null = unlimited, as vendorSpaceLimit.
  eventLimit: PlanUsageDto;
  seatLimit?: PlanUsageDto;
  // Ticket 14, Round 8: the active once-off (tier, startsAt, endsAt,
  // inForce), else null. With inForce, planSettings are its tier's;
  // subscriptionTier stays the subscription's own.
  onceOff: OnceOffCurrent | null;
  // Ticket 22, Round 3. eventsEnabled: false on a vendor-only plan (its
  // event limit is 0): hide event creation (creating, restoring and
  // publishing are refused, 403 EVENTS_NOT_ON_PLAN). customPlanBilling: a
  // billed custom plan's state (null when the organisation has none):
  // PAID_UP before endsAt, GRACE until graceEndsAt (still the plan, unpaid),
  // ENDED after (on the plan underneath until paid); the open invoice, if any.
  eventsEnabled: boolean;
  customPlanBilling: CustomPlanBillingDto | null;
}

export interface CustomPlanBillingDto {
  stage: 'PAID_UP' | 'GRACE' | 'ENDED';
  customTierName: string | null;
  endsAt: Date;
  graceEndsAt: Date;
  openInvoice: { id: string; number: string; amountCents: number; dueAt: Date } | null;
}

export interface PlanUsageDto {
  limit: number | null; // null = unlimited; 0 = none
  currentCount: number;
}
