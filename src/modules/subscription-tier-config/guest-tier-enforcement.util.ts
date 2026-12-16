import { type EventPassTier, type SubscriptionTier, type Prisma } from '@prisma/client';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isEventPassActive, type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import { resolveEventPlan, type ResolvedPlan } from './effective-plan.util.js';
import { EVENT_PASS_GUEST_CAP } from '../event-pass/event-pass-plans.config.js';
import { assertWithinGuestCeiling } from '../guest/guest-ceiling.util.js';

// ─────────────────────────────────────────
//  THE PER-EVENT GUEST LIMIT NO LONGER BLOCKS ADDING GUESTS (Ticket 14,
//  Part C; Round 5). What an organisation pays for is sending (invitation
//  credits, message-credit.service.ts), never how many guests it adds: the
//  plan's maxGuestsPerEvent (and an Event Pass's own guest cap) stays as a
//  setting, shown here as information, but `limit` is always null
//  (unlimited) so nothing refuses on it: not adding a guest, importing,
//  restoring, duplicating, a public registration ("full"), nor the
//  registration cap's setting. The hard 5,000 safety cap, plus-ones included
//  (guest-ceiling.util.ts), still applies everywhere it did.
// ─────────────────────────────────────────

export interface GuestLimitInfo {
  // The limit this event's guests are held to by its plan or pass: always
  // null (unlimited) since Round 5, see above.
  limit: number | null;
  // The tenant's effective standard tier — null on a custom tier (planName
  // names it). Display only, never compared.
  tenantTier: SubscriptionTier | null;
  // The tenant's plan's name: a standard tier's ('CELEBRATE') or a custom
  // tier's own ('Free trial').
  planName: string;
  plan: ResolvedPlan; // for refusal wording (tierRefusalMessage)
  // The plan's own maxGuestsPerEvent setting (a granted event's raised by its
  // grant), before any pass; null = unlimited. Information only: it no
  // longer limits anything.
  tenantLimit: number | null;
  passTier: EventPassTier | null; // this event's own pass tier, whether or not it's currently active
  passActive: boolean;
  passCap: number | null; // the pass's advertised cap; only set while the pass is active (information only)
  boundByPass: boolean; // always false: nothing binds (see above)
}

// The single resolution point for "how many guests can this event have,
// right now" — shared by assertGuestsCreatable (below), event.service.ts's
// getDetail, public registration and the registration settings. Since
// Round 5 the answer is "no plan limit" for every event.
export const resolveGuestLimit = async (
  event: EntitlementDerivableEvent & { id: string }
): Promise<GuestLimitInfo> => {
  const tenant = await tenantRepository.findById(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Tenant not found');

  // The tenant's effective plan (a standard or custom tier), raised for a
  // granted event by its granted feature set: resolveEventPlan with the pass
  // left out, since the pass's guest number is its own.
  const plan = await resolveEventPlan(tenant, { ...event, eventPass: null });
  const passTier = event.eventPass?.passTier ?? null;
  const passActive = isEventPassActive(event);
  const passCap = passActive ? EVENT_PASS_GUEST_CAP[event.eventPass!.passTier] : null;

  return {
    limit: null,
    tenantTier: plan.tier,
    planName: plan.name,
    plan,
    tenantLimit: plan.values.maxGuestsPerEvent,
    passTier,
    passActive,
    passCap,
    boundByPass: false,
  };
};

// Called before creating guest(s) on an event — manual single-create
// (additionalCount=1), bulk import (additionalCount=validRows.length),
// restoring a guest and duplicating an event's guests. Since Round 5 only the
// hard ceiling applies (see the header): never the plan's guest limit, and
// never credits (adding guests is never blocked by them).
//
// `tx`: count inside the caller's transaction — the organiser paths call
// this under the event's row lock (guestRepository.withEventGuestLock), so
// the counts can't change before their write commits.
export const assertGuestsCreatable = async (
  event: EntitlementDerivableEvent & { id: string },
  additionalCount: number,
  tx?: Prisma.TransactionClient
): Promise<void> => {
  // The hard ceiling, plus-ones included, whatever the plan says
  // (guest-ceiling.util.ts).
  await assertWithinGuestCeiling(event.id, additionalCount, tx);
};
