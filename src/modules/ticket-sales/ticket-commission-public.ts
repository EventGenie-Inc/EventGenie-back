import { EventPassTier, SubscriptionTier } from '@prisma/client';
import { DEFAULT_TICKET_COMMISSION_BPS } from '../../shared/payments/ticket-commission.util.js';
import { resolveStandardPlan } from '../subscription-tier-config/effective-plan.util.js';
import { eventPassTierConfigRepository } from '../event-pass/event-pass-tier-config.repository.js';
import { isTierOffered } from '../subscription/subscription-plans.config.js';

// ─────────────────────────────────────────
//  THE PUBLIC TICKET COMMISSION RATES (Ticket 9, Round C)
//
//  GET /api/config/ticket-commission, no sign-in: for the public Pricing
//  page, so it no longer keeps a copy of the rate. The standard plans' and
//  the Event Pass tiers' rates only, resolved as checkout resolves them (a
//  missing row is DEFAULT_TICKET_COMMISSION_BPS). Custom tiers are private
//  deals and are never listed. What a buyer pays always comes from the
//  checkout; an event's rate is the lowest of the plans that apply to it
//  (effective-plan.util.ts).
// ─────────────────────────────────────────

export interface PublicTicketCommissionDto {
  defaultBps: number;
  plans: { tier: SubscriptionTier; ticketCommissionBps: number }[];
  eventPasses: { passTier: EventPassTier; ticketCommissionBps: number }[];
  // The lowest of the rates above ("from X%").
  lowestBps: number;
}

// Ticket 14 Round 2: FREE is the free plan (was SPARK). The paid SPARK plan is
// listed only while it's offered for sale (isTierOffered), so an unsold Spark
// shows nowhere.
const planOrder = (): SubscriptionTier[] => [
  SubscriptionTier.FREE,
  ...(isTierOffered('SPARK') ? [SubscriptionTier.SPARK] : []),
  SubscriptionTier.CELEBRATE,
  SubscriptionTier.ELEVATE,
];
const PASS_ORDER: EventPassTier[] = [EventPassTier.SMALL, EventPassTier.STANDARD, EventPassTier.LARGE];

export const getPublicTicketCommission = async (): Promise<PublicTicketCommissionDto> => {
  const [plans, passRows] = await Promise.all([
    Promise.all(planOrder().map(async (tier) => ({ tier, ticketCommissionBps: (await resolveStandardPlan(tier)).ticketCommissionBps }))),
    eventPassTierConfigRepository.findAll(),
  ]);
  const eventPasses = PASS_ORDER.map((passTier) => ({
    passTier,
    ticketCommissionBps: passRows.find((r) => r.passTier === passTier)?.ticketCommissionBps ?? DEFAULT_TICKET_COMMISSION_BPS,
  }));
  return {
    defaultBps: DEFAULT_TICKET_COMMISSION_BPS,
    plans,
    eventPasses,
    lowestBps: Math.min(...plans.map((p) => p.ticketCommissionBps), ...eventPasses.map((p) => p.ticketCommissionBps)),
  };
};
