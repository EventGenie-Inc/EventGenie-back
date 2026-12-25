import { type SubscriptionTier } from '@prisma/client';
import { subscriptionTierConfigRepository, type TierConfigRow } from './subscription-tier-config.repository.js';
import { resolveTierCapability, type TierCapability } from './tier-capabilities.util.js';
import { resolveEffectiveTier, type TenantSubscriptionState } from '../subscription/effective-tier.util.js';
import { resolveStandardTier, type OnceOffState } from '../subscription/once-off-state.util.js';
import {
  isEventPassActive,
  resolveEventEntitlement,
  type EntitlementDerivableEvent,
} from '../event-pass/event-entitlement.util.js';
import { EVENT_PASS_GRANTED_TIER } from '../event-pass/event-pass-plans.config.js';
import { customTierRepository } from '../custom-tier/custom-tier.repository.js';
import { type CustomTierRow } from '../custom-tier/custom-tier.types.js';
import { eventPassTierConfigRepository } from '../event-pass/event-pass-tier-config.repository.js';
import { DEFAULT_TICKET_COMMISSION_BPS } from '../../shared/payments/ticket-commission.util.js';

// ─────────────────────────────────────────
//  THE EFFECTIVE PLAN — the one resolution every tier check goes through
//  (STEERING "Tier enforcement", "Custom tiers").
//
//  A tenant's plan is either a standard tier (Free, Spark, Celebrate, Elevate:
//  SubscriptionTierConfig) or a custom tier (CustomTier), and every check
//  reads the plan's SETTINGS (PlanValues) from here, never a tier's name:
//
//  - resolvePlanIdentity (pure): which plan. A custom tier while assigned
//    and before its end date; otherwise the standard tier the billing state
//    gives (resolveEffectiveTier: grace, cancel-at-period-end), which is
//    Free for a tenant whose custom tier has ended, since an active Paystack
//    subscription blocks the assignment.
//    Ticket 14, Round 8: an active once-off plan (subscription/
//    once-off-state.util.ts) raises the standard tier: the higher of billing
//    and the once-off wins, a tie going to billing (identity.onceOff says
//    the once-off is in force). A current custom tier still comes first,
//    whatever once-off is running underneath it.
//  - resolveTenantPlan: that plan's settings. Tenant-scoped checks (the
//    event limit, the vendor marketplace, /me's planSettings).
//  - resolveEventPlan: one event's settings. Event-scoped checks (guests,
//    SMS, Memory Hub, export, documents, public/paid/fields on an existing
//    event). The tenant's plan, raised by the event's Event Pass while
//    active and by its granted feature set (a granted event, EventGrant):
//      * a standard tier with only a pass: the pass rule exactly as before
//        (resolveEventEntitlement): the pass's tier when it ranks above the
//        tenant's, as a whole. A tenant on a standard tier is unaffected by
//        custom tiers.
//      * otherwise (a custom tier, or a granted event): PER SETTING, THE MORE
//        GENEROUS WINS: a switch is on if either has it, a limit is the
//        larger, and unlimited (null) beats any number. So a custom tier and
//        an Event Pass never take anything from each other: an event on a
//        "Free trial" with a Large pass gets Elevate's unlimited Memory Hub
//        and keeps the trial's own higher guest limit, if it has one.
//
//  A standard tier with no config row keeps the old fallback (limits
//  unlimited, switches off, the four capabilities their old in-code rule);
//  a custom tier always has its row (FK, never deleted).
//
//  TICKET COMMISSION (Ticket 9, Round A2) is a plan setting too, and "more
//  generous wins" like the rest: ResolvedPlan.ticketCommissionBps is the
//  LOWEST rate among the plans that apply to the event:
//    - the tenant's plan: a custom tier's own rate when set, otherwise the
//      rate of the standard tier its billing state gives; a standard tier's
//      rate;
//    - an active Event Pass: the pass tier's own rate (EventPassTierConfig);
//    - a granted event: the grant's plan (a standard tier's rate; a custom
//      tier's own rate, or when it has none the tenant's plan's).
//  A missing row is DEFAULT_TICKET_COMMISSION_BPS (200). Checkout stores the
//  rate on the order; nothing reads it from the environment.
// ─────────────────────────────────────────

export const PLAN_LIMIT_KEYS = [
  'maxEvents',
  // maxGuestsPerEvent is no longer a setting (Ticket 14, Round 7): it hasn't
  // limited anything since Round 5 and is neither returned nor accepted. Its
  // columns stay until they are dropped after go-live.
  'maxSmsPerMonth',
  'maxVendorSpaces',
  'maxMemoryHubBytesPerEvent',
  'maxDocumentBytesPerEvent',
  'maxDocumentBytesPerFile',
  // Ticket 14 (Round 1: settings only; nothing enforces them yet). null =
  // unlimited, 0 = none. SMS credits are maxSmsPerMonth above (the SMS
  // share), never a second setting. Through this list they reach custom
  // tiers, grants and passes ("more generous wins") like every limit.
  'maxSeats',
  'emailCredits',
  'reminderRoundsPerPeriod',
  'announcementsPerPeriod',
] as const;

export const PLAN_SWITCH_KEYS = [
  'emailEnabled',
  'smsEnabled',
  'vendorMarketplace',
  'memoryHubEnabled',
  'guestExportEnabled',
  'publicEventsEnabled',
  'paidTicketingEnabled',
  'customRsvpFieldsEnabled',
  // vendorPriorityPlacement: gone (Ticket 16, Round 1): there is no
  // prioritisation rule yet. Never read, returned or written; its columns
  // are dropped later, like maxGuestsPerEvent.
  'qrCheckInEnabled',
  // The invitation design editor (CANVAS designs). A setting like the rest:
  // the super admin switches it per standard or custom tier; a grant may
  // also include it (resolveGrantedPlanValues).
  'invitationDesignsEnabled',
  // The events calendar (event-calendar module). Organisation-wide: read from
  // the TENANT's plan only (resolveTenantPlan), so an Event Pass or a grant,
  // which only ever enter through resolveEventPlan, never unlocks it.
  'eventCalendarEnabled',
  // Ticket 18, the public website (publicWebsite). Organisation-wide like
  // the calendar: read from the TENANT's plan only (resolveTenantPlan), never
  // raised by a pass or a grant. publicEventsOnWebsite: the organisation's
  // public events may be switched onto e-velope's website
  // (Event.showOnWebsite). publicVendorListing: the organisation's vendors
  // that discovery finds are shown there (vendor-discovery.ts, WEBSITE).
  'publicEventsOnWebsite',
  'publicVendorListing',
  // Ticket 21, the vendor's public page (go.e-velope.co.za/v/<name>).
  // Organisation-wide like the two above: read from the TENANT's plan only,
  // never raised by a pass or a grant. Off: no space of the organisation may
  // switch its page on, and a page already on is unavailable
  // (vendor-page.service.ts), until the plan has it again.
  'vendorPublicPage',
] as const;

export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];
export type PlanSwitchKey = (typeof PLAN_SWITCH_KEYS)[number];

// Every setting of a plan, resolved: null = unlimited (one document: the
// upload route's ceiling).
export type PlanValues = Record<PlanLimitKey, number | null> & Record<PlanSwitchKey, boolean>;

export interface TenantPlanState extends TenantSubscriptionState, OnceOffState {
  customTierId: string | null;
  customTierEndsAt: Date | null;
  // Ticket 22, Round 3: a billed custom plan's grace end (Tenant
  // .customTierGraceEndsAt). Optional so a narrowed select still fits; left
  // out, there is no grace (the plan ends at customTierEndsAt). Every select
  // that feeds a plan check includes it.
  customTierGraceEndsAt?: Date | null;
  // The internal e-velope organisation (templates): its events may always
  // have invitation designs (resolveEventPlan). Optional so a narrowed
  // tenant select still fits; left out, the plan alone decides.
  isInternal?: boolean;
}

export type PlanIdentity =
  // onceOff: the tier is an active once-off's (Round 8), not billing's.
  | { kind: 'STANDARD'; tier: SubscriptionTier; onceOff: boolean }
  | { kind: 'CUSTOM'; customTierId: string; endsAt: Date | null };

export interface ResolvedPlan {
  // For messages and display: the standard tier's name ('CELEBRATE') or the
  // custom tier's own ('Free trial'). Never compared in code.
  name: string;
  // The standard tier; null on a custom tier.
  tier: SubscriptionTier | null;
  customTier: { id: string; name: string; description: string | null; endsAt: Date | null } | null;
  values: PlanValues;
  // e-velope's ticket commission, in basis points (200 = 2%): see above.
  ticketCommissionBps: number;
}

const CAPABILITIES: readonly TierCapability[] = [
  'publicEventsEnabled',
  'paidTicketingEnabled',
  'customRsvpFieldsEnabled',
  'qrCheckInEnabled',
  'eventCalendarEnabled',
  'publicEventsOnWebsite',
];

// A custom tier is the plan while assigned and before its end date, or, for
// a custom plan billed monthly (Ticket 22, Round 3), until its grace period
// ends: the organisation keeps it, unpaid, for the grace days after the end
// date. From then on it is on the plan underneath, on every read, until a
// payment moves the dates on (custom-plan-invoice-payment.service.ts).
export const isCustomTierCurrent = (
  tenant: Pick<TenantPlanState, 'customTierId' | 'customTierEndsAt' | 'customTierGraceEndsAt'>,
  now: Date = new Date()
): boolean =>
  !!tenant.customTierId &&
  (tenant.customTierEndsAt === null ||
    now < tenant.customTierEndsAt ||
    (!!tenant.customTierGraceEndsAt && now < tenant.customTierGraceEndsAt));

// Where a billed custom plan stands (null: not one, or no custom tier).
// PAID_UP: before its end date; GRACE: past it, unpaid, still the plan;
// ENDED: past the grace end, on the plan underneath.
export type CustomPlanBillingStage = 'PAID_UP' | 'GRACE' | 'ENDED';
export const customPlanBillingStage = (
  tenant: Pick<TenantPlanState, 'customTierId' | 'customTierEndsAt' | 'customTierGraceEndsAt'>,
  now: Date = new Date()
): CustomPlanBillingStage | null => {
  if (!tenant.customTierId || !tenant.customTierEndsAt || !tenant.customTierGraceEndsAt) return null;
  if (now < tenant.customTierEndsAt) return 'PAID_UP';
  return now < tenant.customTierGraceEndsAt ? 'GRACE' : 'ENDED';
};

export const resolvePlanIdentity = (tenant: TenantPlanState, now: Date = new Date()): PlanIdentity =>
  isCustomTierCurrent(tenant, now)
    ? { kind: 'CUSTOM', customTierId: tenant.customTierId!, endsAt: tenant.customTierEndsAt }
    : { kind: 'STANDARD', ...resolveStandardTier(tenant, now) };

// A standard tier's settings, with the no-row fallback every enforcement
// point used before (config?.x ?? null, !!config?.x, resolveTierCapability).
export const planValuesFromConfig = (config: Partial<TierConfigRow> | null, tier: SubscriptionTier): PlanValues => {
  const values = {} as PlanValues;
  for (const key of PLAN_LIMIT_KEYS) values[key] = config?.[key] ?? null;
  for (const key of PLAN_SWITCH_KEYS) values[key] = !!config?.[key];
  for (const key of CAPABILITIES) values[key] = !!resolveTierCapability(config as TierConfigRow | null, tier, key);
  return values;
};

export const planValuesFromCustomTier = (row: CustomTierRow): PlanValues => {
  const values = {} as PlanValues;
  for (const key of PLAN_LIMIT_KEYS) values[key] = row[key];
  for (const key of PLAN_SWITCH_KEYS) values[key] = row[key];
  return values;
};

// Per setting, the more generous of two plans.
export const mostGenerousPlanValues = (a: PlanValues, b: PlanValues): PlanValues => {
  const values = {} as PlanValues;
  for (const key of PLAN_LIMIT_KEYS) {
    const x = a[key];
    const y = b[key];
    values[key] = x === null || y === null ? null : Math.max(x, y);
  }
  for (const key of PLAN_SWITCH_KEYS) values[key] = a[key] || b[key];
  return values;
};

export const resolveStandardPlan = async (tier: SubscriptionTier): Promise<ResolvedPlan> => {
  // Through the repository object, so a test's spy on findByTier is honoured.
  const config = await subscriptionTierConfigRepository.findByTier(tier);
  return {
    name: tier,
    tier,
    customTier: null,
    values: planValuesFromConfig(config, tier),
    ticketCommissionBps: config?.ticketCommissionBps ?? DEFAULT_TICKET_COMMISSION_BPS,
  };
};

const customPlan = (row: CustomTierRow, endsAt: Date | null, ticketCommissionBps: number): ResolvedPlan => ({
  name: row.name,
  tier: null,
  customTier: { id: row.id, name: row.name, description: row.description, endsAt },
  values: planValuesFromCustomTier(row),
  ticketCommissionBps,
});

export const resolveTenantPlan = async (tenant: TenantPlanState, now: Date = new Date()): Promise<ResolvedPlan> => {
  const identity = resolvePlanIdentity(tenant, now);
  if (identity.kind === 'CUSTOM') {
    const row = await customTierRepository.findById(identity.customTierId);
    // The FK makes a missing row impossible; if it ever were, the billing
    // state decides, as for a tenant with no custom tier.
    if (!row) return resolveStandardPlan(resolveEffectiveTier(tenant, now));
    // Its own commission when set; otherwise its base plan's: the standard
    // tier the billing state gives (read only when needed).
    const commission = row.ticketCommissionBps ?? (await resolveStandardPlan(resolveEffectiveTier(tenant, now))).ticketCommissionBps;
    return customPlan(row, identity.endsAt, commission);
  }
  return resolveStandardPlan(identity.tier);
};

// An Event Pass tier's own ticket commission.
const passTicketCommissionBps = async (event: EntitlementDerivableEvent): Promise<number> =>
  (await eventPassTierConfigRepository.findByPassTier(event.eventPass!.passTier))?.ticketCommissionBps ?? DEFAULT_TICKET_COMMISSION_BPS;

// A granted event's commission: the grant's plan's (null: not a granted
// event). A granted custom tier with no rate of its own: the tenant's plan's.
const grantTicketCommissionBps = async (event: GrantedPlanFields, tenantPlan: ResolvedPlan): Promise<number | null> => {
  if (event.grantedTier) return (await resolveStandardPlan(event.grantedTier)).ticketCommissionBps;
  if (event.grantedCustomTierId) {
    const row = await customTierRepository.findById(event.grantedCustomTierId);
    return row?.ticketCommissionBps ?? tenantPlan.ticketCommissionBps;
  }
  return null;
};

// A granted event's own feature set (null: not a granted event).
export interface GrantedPlanFields {
  grantedTier: SubscriptionTier | null;
  grantedCustomTierId: string | null;
  // The grant includes invitation designs: on whatever the tier says.
  grantedInvitationDesigns: boolean;
}

const tierValuesOfGrant = async (event: GrantedPlanFields): Promise<PlanValues | null> => {
  if (event.grantedTier) return (await resolveStandardPlan(event.grantedTier)).values;
  if (event.grantedCustomTierId) {
    const row = await customTierRepository.findById(event.grantedCustomTierId);
    return row ? planValuesFromCustomTier(row) : null;
  }
  return null;
};

export const resolveGrantedPlanValues = async (event: GrantedPlanFields): Promise<PlanValues | null> => {
  const values = await tierValuesOfGrant(event);
  return values && event.grantedInvitationDesigns ? { ...values, invitationDesignsEnabled: true } : values;
};

// The internal organisation's events (templates) may always have invitation
// designs, whatever its stored plan: the super admin designs them there.
const withInternalDesigns = (tenant: TenantPlanState, plan: ResolvedPlan): ResolvedPlan =>
  tenant.isInternal === true && !plan.values.invitationDesignsEnabled
    ? { ...plan, values: { ...plan.values, invitationDesignsEnabled: true } }
    : plan;

export const resolveEventPlan = async (
  tenant: TenantPlanState,
  event: EntitlementDerivableEvent,
  now: Date = new Date()
): Promise<ResolvedPlan> => {
  const tenantPlan = await resolveTenantPlan(tenant, now);
  const passActive = isEventPassActive(event, now);
  const granted = await resolveGrantedPlanValues(event);
  if (!passActive && !granted) return withInternalDesigns(tenant, tenantPlan);

  // The ticket commission: the lowest of every plan that applies (see above).
  const rates = [tenantPlan.ticketCommissionBps];
  const grantRate = await grantTicketCommissionBps(event, tenantPlan);
  if (grantRate !== null) rates.push(grantRate);
  if (passActive) rates.push(await passTicketCommissionBps(event));
  const ticketCommissionBps = Math.min(...rates);

  // A standard tier with only an Event Pass: the pass rule as it always was.
  if (tenantPlan.tier !== null && !granted) {
    const entitled = await resolveStandardPlan(resolveEventEntitlement(tenant, event, now));
    return withInternalDesigns(tenant, { ...entitled, ticketCommissionBps });
  }

  // A custom tier, or a granted event: per setting, the more generous.
  let values = tenantPlan.values;
  if (passActive) values = mostGenerousPlanValues(values, (await resolveStandardPlan(EVENT_PASS_GRANTED_TIER[event.eventPass!.passTier])).values);
  if (granted) values = mostGenerousPlanValues(values, granted);
  return withInternalDesigns(tenant, { ...tenantPlan, values, ticketCommissionBps });
};

// The name resolveEventPlan gives an event, worked out without reading any
// plan's settings: for a list of many events at once (the super admin's
// events list, admin-console.service.ts). `customTierName` is the tenant's
// custom tier's name, read with the tenant (null when it has none). Display
// only, like ResolvedPlan.name. Kept to resolveEventPlan's rules: a custom
// tier, or a granted event, is named by the tenant's plan; a standard tier
// with only an active Event Pass by the pass rule's tier.
export const resolveEventPlanName = (
  tenant: TenantPlanState,
  customTierName: string | null,
  event: EntitlementDerivableEvent,
  now: Date = new Date()
): string => {
  const identity = resolvePlanIdentity(tenant, now);
  if (identity.kind === 'CUSTOM' && customTierName !== null) return customTierName;
  const granted = event.grantedTier !== null || event.grantedCustomTierId !== null;
  if (!granted && isEventPassActive(event, now)) return resolveEventEntitlement(tenant, event, now);
  return resolveStandardTier(tenant, now).tier;
};
