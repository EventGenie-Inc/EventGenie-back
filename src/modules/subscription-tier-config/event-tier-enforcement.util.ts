import { type EventVisibility, type EventTicketing, type Prisma } from '@prisma/client';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { eventRepository } from '../event/event.repository.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import { resolveEffectiveStatus, type EventDayLike } from '../event/event-status.util.js';
import { resolveEventPlan, resolveTenantPlan, type ResolvedPlan, type TenantPlanState } from './effective-plan.util.js';
import { launchLimitMessage, launchUnavailableMessage, tierRefusalMessage } from './tier-refusal-wording.util.js';

export interface EventTierCheckInput {
  visibility?: EventVisibility;
  ticketing?: EventTicketing;
  hasCustomRsvpFields?: boolean;
}

// Capability gates. These used to be tied to SPARK by name; they are now
// per-plan settings (SubscriptionTierConfig, or a custom tier), resolved by
// effective-plan.util.ts, so a Super Admin can switch any of them on for any
// tier. The plan is resolved only when the input asks for one of them.
const assertCapabilityGates = (plan: ResolvedPlan, input: EventTierCheckInput): void => {
  if (input.visibility === 'PUBLIC' && !plan.values.publicEventsEnabled) {
    throw new HttpError(403, tierRefusalMessage(
      `The ${plan.name} plan only supports private events. Upgrade your plan to make this event public.`,
      launchUnavailableMessage('Public events', { plural: true }),
      plan
    ));
  }
  if (input.ticketing === 'PAID' && !plan.values.paidTicketingEnabled) {
    throw new HttpError(403, paidTicketingRefusal(plan));
  }
  if (input.hasCustomRsvpFields && !plan.values.customRsvpFieldsEnabled) {
    throw new HttpError(403, tierRefusalMessage(
      `The ${plan.name} plan does not support additional fields. Upgrade your plan to add them.`,
      launchUnavailableMessage('Additional fields', { plural: true }),
      plan
    ));
  }
};

const asksForCapability = (input: EventTierCheckInput): boolean =>
  input.visibility === 'PUBLIC' || input.ticketing === 'PAID' || !!input.hasCustomRsvpFields;

// The capability gates against a plan already resolved: a granted event's
// copy is checked against the tenant's plan raised by its granted feature
// set (event-grant.service.ts).
export const assertPlanAllowsEvent = (plan: ResolvedPlan, input: EventTierCheckInput): void => assertCapabilityGates(plan, input);

// Shared with payment-account-readiness.util.ts, which refuses the same
// capability on the bank-details side.
export const paidTicketingRefusal = (plan: Pick<ResolvedPlan, 'name' | 'customTier'>, passHint = false): string =>
  tierRefusalMessage(
    `The ${plan.name} plan does not support paid ticketing. Upgrade your plan${passHint ? ', or buy an Event Pass for this event,' : ''} to sell tickets.`,
    launchUnavailableMessage('Paid ticketing'),
    plan
  );

// The plan's active-event limit, on publishing an event and on restoring an
// archived published one: told apart from the other tier 403s.
export const EVENT_LIMIT_REACHED = 'EVENT_LIMIT_REACHED';

// ─────────────────────────────────────────
//  VENDOR-ONLY PLANS (Ticket 22, Round 3; Levy, 25 Dec)
//
//  A plan whose event limit is 0 (maxEvents 0: "no events", the setting a
//  custom plan for a vendor-only business asks for) allows no events: no
//  new event (POST /api/events, the wizard's materialize, duplicating), no
//  archived event restored, no draft published: 403 EVENTS_NOT_ON_PLAN,
//  which the frontend matches (GET /api/tenants/me's eventsEnabled hides
//  event creation). Read from the organisation's plan on every call, so an
//  organisation falling back from a vendor-only custom plan gets events
//  again at once, and one falling onto it loses them at once. Its existing
//  events stay readable; nothing is deleted. A granted event (the super
//  admin's, with its own plan) is never refused; nor is the internal
//  organisation. Vendors work on their own (vendor-tier-enforcement.util.ts
//  never reads events).
// ─────────────────────────────────────────
export const EVENTS_NOT_ON_PLAN = 'EVENTS_NOT_ON_PLAN';

export const planAllowsEvents = (values: { maxEvents: number | null }): boolean => values.maxEvents !== 0;

// Worded as every tier refusal (tier-refusal-wording.util.ts): the plan's
// name with payments on, the free trial's wording with them off, the custom
// plan's name on one.
const assertPlanHasEvents = (plan: ResolvedPlan, tenant: { isInternal?: boolean }, verb: 'created' | 'published' | 'restored'): void => {
  if (tenant.isInternal === true || planAllowsEvents(plan.values)) return;
  const message =
    verb === 'restored'
      ? tierRefusalMessage(
          `This organisation's ${plan.name} plan doesn't include events, so this event can't be restored. Add events to its plan first.`,
          `Events aren't available during its free trial, so this event can't be restored.`,
          plan
        )
      : tierRefusalMessage(
          `The ${plan.name} plan doesn't include events, so ${verb === 'created' ? "new events can't be created" : "this event can't be published"}. Contact us to add events to your plan.`,
          launchUnavailableMessage('Events', { plural: true }),
          plan
        );
  throw new HttpError(403, message, EVENTS_NOT_ON_PLAN);
};

// Called before creating a new event (POST /api/events, the wizard's
// materialize, duplicating an event). CREATION-TIME: bound by the tenant's
// CURRENT effective tier (Subscription Billing batch) — a lapsed tenant
// cannot start a new PUBLIC/PAID one, exactly as a tenant who never
// upgraded couldn't. This never touches an event that already exists, so
// it cannot break one.
//
// No event limit here (Ticket 14, Round 3, decision 3): a new event is
// always a draft, drafts never count, so one can always be created. The
// limit is checked where an event becomes active (assertEventPublishable,
// assertEventRestorable).
export const assertEventCreatable = async (tenantId: string, input: EventTierCheckInput): Promise<void> => {
  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');

  const plan = await resolveTenantPlan(tenant);
  // A vendor-only plan (Round 3): no events at all.
  assertPlanHasEvents(plan, tenant, 'created');
  if (asksForCapability(input)) assertCapabilityGates(plan, input);
};

// What becomes active, and so counts, once published or restored: not
// finished (by its days, as resolveEffectiveStatus derives it), and neither
// an Event Pass event nor a granted one (eventRepository.countActive).
export interface EventLimitCandidate {
  eventPass: unknown;
  eventGrantId: string | null;
  eventDays: EventDayLike[];
}
export const countsTowardsEventLimit = (event: EventLimitCandidate): boolean =>
  !event.eventPass && !event.eventGrantId && resolveEffectiveStatus({ status: 'PUBLISHED', eventDays: event.eventDays }) === 'PUBLISHED';

// The plan's active-event limit alone, against the tenant's current
// effective tier: 403 EVENT_LIMIT_REACHED. Run by publishing (below), with
// `tx`, after taking the tenant's event-limit lock
// (eventRepository.lockEventCreation), so two publishes at once can't both
// pass a limit only one of them fits.
//
// maxEvents is read from the tenant's effective plan (a standard tier's
// config, or its custom tier) rather than hardcoded, so a Super Admin
// changing either takes effect immediately without a code change.
export const assertWithinEventLimit = async (tenantId: string, tx?: Prisma.TransactionClient): Promise<void> => {
  const tenant = await tenantRepository.findById(tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const plan = await resolveTenantPlan(tenant);
  const maxEvents = plan.values.maxEvents;
  if (maxEvents != null) {
    const activeCount = await eventRepository.countActive(tenantId, tx);
    if (activeCount >= maxEvents) {
      throw new HttpError(
        403,
        tierRefusalMessage(
          `The ${plan.name} plan allows a maximum of ${maxEvents} active event(s). Archive an existing event or upgrade your plan to publish another.`,
          launchLimitMessage(`You've reached the limit of ${maxEvents} active event(s)`, 'Archive an event you no longer need'),
          plan
        ),
        EVENT_LIMIT_REACHED
      );
    }
  }
};

// Called by publishing (event.service.ts's publish), inside its write, after
// the event-limit lock: a draft that becomes active is held to maxEvents.
// One that wouldn't count once published (an Event Pass or granted event,
// or one whose days have all passed) is never refused.
export const assertEventPublishable = async (event: EventLimitCandidate & { tenantId: string }, tx: Prisma.TransactionClient): Promise<void> => {
  // A vendor-only plan (Round 3): no draft published, unless granted.
  if (!event.eventGrantId) {
    const tenant = await tenantRepository.findById(event.tenantId);
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    assertPlanHasEvents(await resolveTenantPlan(tenant), tenant, 'published');
  }
  if (!countsTowardsEventLimit(event)) return;
  await assertWithinEventLimit(event.tenantId, tx);
};

// Called before restoring an archived event (event.service.ts's reactivate,
// a super admin action), inside its write, after the event-limit lock.
// Restoring makes it active again only if it is published and not finished
// (`status` is the EFFECTIVE status, as eventService.getById gives it): a
// draft, a cancelled or a finished event restores freely. An Event Pass or
// granted event never counts. Against the tenant's current effective tier.
// Worded for whoever restores it, never for a guest.
export const assertEventRestorable = async (
  event: EventLimitCandidate & { tenantId: string; status: string },
  tx?: Prisma.TransactionClient
): Promise<void> => {
  const tenant = await tenantRepository.findById(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const plan = await resolveTenantPlan(tenant);
  // A vendor-only plan (Round 3): no event restored, whatever its state,
  // unless granted.
  if (!event.eventGrantId) {
    assertPlanHasEvents(plan, tenant, 'restored');
  }
  if (event.status !== 'PUBLISHED' || !countsTowardsEventLimit(event)) return;

  const maxEvents = plan.values.maxEvents;
  if (maxEvents == null) return;
  if ((await eventRepository.countActive(event.tenantId, tx)) < maxEvents) return;

  throw new HttpError(
    403,
    tierRefusalMessage(
      `This organisation's ${plan.name} plan allows a maximum of ${maxEvents} active event(s). Archive another of its events, then restore this one.`,
      `This organisation has reached its limit of ${maxEvents} active event(s) during its free trial. Archive another of its events, then restore this one.`,
      plan
    ),
    EVENT_LIMIT_REACHED
  );
};

// The active events and the limit, for the tenant's plan usage
// (GET /api/tenants/me's eventLimit). The same count and limit
// assertWithinEventLimit enforces. limit null = unlimited.
export const resolveActiveEventUsage = async (tenant: TenantPlanState & { id: string }): Promise<{ limit: number | null; currentCount: number }> => {
  const [plan, currentCount] = await Promise.all([resolveTenantPlan(tenant), eventRepository.countActive(tenant.id)]);
  return { limit: plan.values.maxEvents, currentCount };
};

// Called before updating an existing event (PUT /api/events/:id). No
// maxEvents check here — an update doesn't create a new event.
//
// EVENT-SCOPED (Event Pass batch) — unlike assertEventCreatable, this
// runs on an event that already EXISTS and may already hold an active
// pass, so it resolves entitlement via resolveEventEntitlement (the
// greater of the tenant's own effective tier and the event's pass)
// rather than resolveEffectiveTier alone. Takes the full fetched event
// (not a bare tenantId) so a missed call site fails to compile rather
// than silently falling back to tenant-only resolution.
//
// Still CREATION-adjacent, not access-time, and safe on effective
// entitlement: assertCapabilityGates only fires when
// visibility/ticketing is EXPLICITLY part of THIS update payload (see
// the conditional spreads at every call site — event.service.ts never
// includes a field the caller didn't send), so editing an unrelated
// field (name, description) on an event that is already PUBLIC/PAID
// never re-evaluates this gate at all. Only a genuine attempt to newly
// flip visibility to PUBLIC or ticketing to PAID is blocked for a
// lapsed-and-unpassed tenant — the event's EXISTING public/paid status,
// and everything guest-facing built on it (RSVPs, ticket purchases), is
// untouched by this function, which never runs on any guest-facing path.
//
// The caller passes only a CHANGE (event.service.ts's
// assertEventUpdateAllowed compares with the stored value, since the ticket
// sales follow-ups, 2026-11): a frontend re-sending the event's current
// visibility on every save no longer re-triggers this gate once a tenant
// lapses. Ticketing never comes here from an event save: a change to PAID
// is the ticket sales switch's.
export const assertEventUpdatable = async (event: EntitlementDerivableEvent, input: EventTierCheckInput): Promise<void> => {
  if (!asksForCapability(input)) return;
  const tenant = await tenantRepository.findById(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  assertCapabilityGates(await resolveEventPlan(tenant, event), input);
};
