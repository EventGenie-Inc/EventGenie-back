import { SubscriptionTier, type SubscriptionTierConfig } from '@prisma/client';
import { subscriptionTierConfigRepository } from './subscription-tier-config.repository.js';

// ─────────────────────────────────────────
//  TIER CAPABILITIES
//
//  Features that used to be tied to a tier by NAME in code (Spark can't
//  make an event public, sell tickets or ask custom RSVP questions; only
//  Elevate's vendor spaces get priority placement). Each is now a boolean
//  column on SubscriptionTierConfig, so a SUPER_ADMIN can switch it on for
//  any tier, the free one included, and enforcement follows on the next
//  request.
//
//  The migration that added them set each tier to exactly what the code
//  used to do. A tier with no config row at all (a database the seed and
//  that migration never reached) falls back to that same old rule rather
//  than to "off", so a missing row never changes behaviour.
// ─────────────────────────────────────────

export type TierCapability =
  | 'publicEventsEnabled'
  | 'paidTicketingEnabled'
  | 'customRsvpFieldsEnabled'
  | 'vendorPriorityPlacement'
  | 'qrCheckInEnabled'
  | 'eventCalendarEnabled';

// Ticket 14 Round 2: FREE is the free plan (was SPARK). The paid SPARK plan
// starts as a copy of FREE's settings, so without a row it defaults as FREE
// does too.
const startsAsFree = (tier: SubscriptionTier): boolean => tier === 'FREE' || tier === 'SPARK';

const DEFAULT_WITHOUT_CONFIG: Record<TierCapability, (tier: SubscriptionTier) => boolean> = {
  publicEventsEnabled: (tier) => !startsAsFree(tier),
  paidTicketingEnabled: (tier) => !startsAsFree(tier),
  customRsvpFieldsEnabled: (tier) => !startsAsFree(tier),
  vendorPriorityPlacement: (tier) => tier === 'ELEVATE',
  // QR check-in: on for every tier from the start (20261121120000_check_in_passes),
  // so a tier with no config row has it too.
  qrCheckInEnabled: () => true,
  // The events calendar: Celebrate and above from the start
  // (20261207090000_event_calendar_setting), so a tier with no row too.
  eventCalendarEnabled: (tier) => !startsAsFree(tier),
};

export const resolveTierCapability = (
  config: Pick<SubscriptionTierConfig, TierCapability> | null | undefined,
  tier: SubscriptionTier,
  capability: TierCapability
): boolean => (config ? config[capability] : DEFAULT_WITHOUT_CONFIG[capability](tier));

// Every tier that has the capability, from one read of the (three-row)
// config table — for a caller that judges many tenants at once (vendor
// discovery's priority placement).
export const tiersWithCapability = async (capability: TierCapability): Promise<ReadonlySet<SubscriptionTier>> => {
  const configs = await subscriptionTierConfigRepository.findAll();
  return new Set(
    Object.values(SubscriptionTier).filter((tier) =>
      resolveTierCapability(configs.find((config) => config.tier === tier), tier, capability)
    )
  );
};

// (isTierCapabilityEnabled, by a tier's name, is gone: a check reads the
// effective plan's settings instead — effective-plan.util.ts — since the
// plan may be a custom tier.)
