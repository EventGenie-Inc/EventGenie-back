import { type DeliveryMethod, type MessageCreditPool } from '@prisma/client';

// ─────────────────────────────────────────
//  INVITATION CREDITS: shared names (Ticket 14, Part C; Round 5).
//  The rules are in message-credit.service.ts.
// ─────────────────────────────────────────

export type CreditChannel = DeliveryMethod; // 'EMAIL' | 'SMS'
export type CreditPool = MessageCreditPool; // 'PLAN' | 'BOUGHT'

// What a credit was used for (MessageCreditUse.reason). Round 6 adds its
// reminder rounds and announcements here.
export const CREDIT_REASONS = {
  // A first send of an invitation (POST .../invites/send).
  INVITATION: 'INVITATION',
  // A single resend (POST .../invites/:id/resend).
  RESEND: 'RESEND',
  // An email sent through public registration: on registering, on
  // registering again with the same email, or on the organiser's approval.
  REGISTRATION: 'REGISTRATION',
  // A text the provider billed as more than one part (one credit is one
  // part, decision 10). Every text is built to fit one, so this is a guard.
  SMS_EXTRA_PARTS: 'SMS_EXTRA_PARTS',
  // A credit given back (negative quantity, refundOfId).
  REFUND: 'REFUND',
} as const;
export type CreditReason = (typeof CREDIT_REASONS)[keyof typeof CREDIT_REASONS];

// The reasons a send can be charged under (not the bookkeeping ones).
export type ChargeReason = 'INVITATION' | 'RESEND' | 'REGISTRATION';

// Refusals. Both 403, both with `details` (CreditRefusalDetails).
// CREDITS_INSUFFICIENT: not enough credits for the whole batch; buy more.
// CREDITS_NOT_IN_PLAN: the plan includes none of a channel (its setting is
// 0) and there are not enough bought credits either; the upgrade message.
export const CREDITS_INSUFFICIENT = 'CREDITS_INSUFFICIENT';
export const CREDITS_NOT_IN_PLAN = 'CREDITS_NOT_IN_PLAN';

// Per channel the batch needs credits of.
export interface CreditShortage {
  channel: CreditChannel;
  needed: number;
  available: number;
  missing: number;
  // The plan's own number for the period (0 for CREDITS_NOT_IN_PLAN).
  planAllowance: number;
}

export interface CreditRefusalDetails {
  shortages: CreditShortage[];
}

// One channel of an organisation's balance (GET /api/credits).
export interface ChannelBalance {
  // The plan's setting is empty: no limit, nothing refused (usage is still
  // recorded, `planUsed`).
  unlimited: boolean;
  // The plan's number for the period; null when unlimited.
  planAllowance: number | null;
  // Plan credits used this period (net of credits given back).
  planUsed: number;
  // Plan credits left this period; null when unlimited.
  planRemaining: number | null;
  // Bought credits left (never reset).
  bought: number;
  // What a send can use now: planRemaining + bought; null when unlimited.
  available: number | null;
}

export interface CreditBalance {
  tenantId: string;
  // The current credit period; plan credits refill at `nextRefillAt`.
  periodStart: string;
  nextRefillAt: string;
  email: ChannelBalance;
  sms: ChannelBalance & {
    // SMS bundles bought for an event that still has an active Event Pass:
    // that event's own texts use them, as before (decision 15); they join
    // `bought` once its pass has ended.
    eventBundles: { eventId: string; eventName: string; remaining: number }[];
  };
  // Registration emails skipped for want of email credits (the registrant
  // was saved and saw their confirmation; decision 11) and still owed: open
  // rows only, whatever the period (Round 5b). It goes down as they are sent
  // (POST /api/events/:eventId/registration-emails/send-skipped) or their
  // guests are removed or decline.
  registrationEmailsSkipped: number;
}

// One channel of a quote: what an action would need against what there is.
export interface ChannelQuote {
  needed: number;
  // Credits the send can use; null when unlimited.
  available: number | null;
  unlimited: boolean;
  missing: number;
  // CREDITS: the organisation's credits. EVENT_BUNDLE: an event with an
  // active Event Pass texts from its own SMS bundle (decision 15).
  source: 'CREDITS' | 'EVENT_BUNDLE';
}

export interface CreditQuote {
  eventId: string;
  action: QuoteAction;
  // Guests the action would actually send to (after the same leaving-out the
  // send does: unsendable guests, refused texts, messages already on their way).
  guests: number;
  email: ChannelQuote;
  sms: ChannelQuote;
  // Would the send go through (no credit shortage on either channel).
  fits: boolean;
  // When it wouldn't: the refusal the send would give (code and shortages).
  refusal: { code: string; message: string; shortages: CreditShortage[] } | null;
}

// SEND: POST .../invites/send with `guestIds`. RESEND: POST
// .../invites/:id/resend with `inviteId`. Round 6 adds REMIND.
export type QuoteAction = 'SEND' | 'RESEND';
