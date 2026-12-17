import { type DeliveryMethod, type MessageCreditPool, type MessageCreditType } from '@prisma/client';

// ─────────────────────────────────────────
//  INVITATION CREDITS: shared names (Ticket 14, Part C; Round 5).
//  The rules are in message-credit.service.ts.
// ─────────────────────────────────────────

export type CreditChannel = DeliveryMethod; // 'EMAIL' | 'SMS'
export type CreditPool = MessageCreditPool; // 'PLAN' | 'BOUGHT'
// Which allowance (Round 6): EMAIL and SMS (invitation credits, one per
// message), REMINDER_ROUND and ANNOUNCEMENT (one per sending, however many
// guests it reaches).
export type CreditType = MessageCreditType;
export const CREDIT_TYPES = ['EMAIL', 'SMS', 'REMINDER_ROUND', 'ANNOUNCEMENT'] as const satisfies readonly CreditType[];

// What a credit was used for (MessageCreditUse.reason).
export const CREDIT_REASONS = {
  // A first send of an invitation (POST .../invites/send).
  INVITATION: 'INVITATION',
  // A single resend (POST .../invites/:id/resend).
  RESEND: 'RESEND',
  // An email sent through public registration: on registering, on
  // registering again with the same email, or on the organiser's approval.
  REGISTRATION: 'REGISTRATION',
  // A reminder (Round 6), manual or scheduled: its round (creditType
  // REMINDER_ROUND, one per send with at least one email) and its texts
  // (creditType SMS, one per text).
  REMINDER: 'REMINDER',
  // An organiser's announcement (Round 6): one ANNOUNCEMENT per sending.
  ANNOUNCEMENT: 'ANNOUNCEMENT',
  // A text the provider billed as more than one part (one credit is one
  // part, decision 10). Every text is built to fit one, so this is a guard.
  SMS_EXTRA_PARTS: 'SMS_EXTRA_PARTS',
  // A credit given back (negative quantity, refundOfId).
  REFUND: 'REFUND',
} as const;
export type CreditReason = (typeof CREDIT_REASONS)[keyof typeof CREDIT_REASONS];

// The reasons a send can be charged under (not the bookkeeping ones).
export type ChargeReason = 'INVITATION' | 'RESEND' | 'REGISTRATION' | 'REMINDER' | 'ANNOUNCEMENT';

// Refusals. Both 403, both with `details` (CreditRefusalDetails).
// CREDITS_INSUFFICIENT: not enough credits for the whole batch; buy more.
// CREDITS_NOT_IN_PLAN: the plan includes none of a channel (its setting is
// 0) and there are not enough bought credits either; the upgrade message.
export const CREDITS_INSUFFICIENT = 'CREDITS_INSUFFICIENT';
export const CREDITS_NOT_IN_PLAN = 'CREDITS_NOT_IN_PLAN';

// Per credit type the batch needs credits of.
export interface CreditShortage {
  // Which allowance: EMAIL, SMS, REMINDER_ROUND or ANNOUNCEMENT.
  type: CreditType;
  // The same value as `type`, kept under its Round 5 name for clients that
  // read it (only EMAIL or SMS then).
  channel: CreditType;
  needed: number;
  available: number;
  missing: number;
  // The plan's own number for the period (0 for CREDITS_NOT_IN_PLAN).
  planAllowance: number;
  // Round 7, REMINDER_ROUND and ANNOUNCEMENT only: present when bought ones
  // are left but every one was bought for fewer guests than this send
  // reaches. `reach`: the guests it reaches; `largestBought`: the most any
  // bought one left covers; `moreNeeded`: reach − largestBought.
  guests?: { reach: number; largestBought: number; moreNeeded: number };
  // Round 7b, SMS only: present (true) when SMS is processing (bought SMS
  // held, or the plan's SMS for this period held): more will be usable once
  // it is released.
  processing?: boolean;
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
  // Bought credits left (never reset). Rounds and announcements in a quote:
  // only the bought ones covering the send's guests.
  bought: number;
  // What a send can use now: planRemaining + bought; null when unlimited.
  available: number | null;
  // Round 7, reminder rounds and announcements only: what is left of the
  // bought ones per guest count they were bought for, largest first. One
  // covers a send reaching up to `guests`.
  boughtByGuests?: { guests: number; remaining: number }[];
  // Round 7b, SMS only: SMS shown but not usable yet ("Processing").
  // `processing`: bought SMS held, plus the plan's SMS left this period while
  // it is held (0 for an unlimited plan's). `planOnHold`: the plan's SMS for
  // this period is held (a subscribe or upgrade not yet fulfilled); while it
  // is, `unlimited` is false, `planRemaining` 0 and `available` the bought
  // SMS only.
  processing?: number;
  planOnHold?: boolean;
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
  // Round 6: reminder rounds (one per sending of reminders for an event,
  // however many guests) and announcements (one per announcement), per
  // period like the credits. Bought ones: Round 7 (boughtByGuests).
  reminderRounds: ChannelBalance;
  announcements: ChannelBalance;
}

// GET /api/credits (Round 7c): the balance, and what the buying screen
// needs beside it.
export interface CreditOverview extends CreditBalance {
  // The caller may buy credits: the purchase routes' own rule
  // (credit-buyer.util.ts). Always false for a super admin.
  canBuyCredits: boolean;
  // Across the organisation's active events (published, not archived, not
  // finished; Event Pass and granted events included), the most guests on
  // any one event who were invited (their invitation reached them) and
  // haven't replied; 0 with no active event. Plus-ones, registrations
  // awaiting approval and ticket holders are not counted.
  largestPendingGuests: number;
  // The most guests on any one active event, replied or not; 0 with none.
  // Plus-ones and registrations awaiting approval are not counted.
  largestEventGuests: number;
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
  // REMIND only (Round 6): the reminder round its emails use (needed 1 when
  // at least one email would be queued, else 0). A reminder's emails use no
  // email credits, so `email.needed` is 0 for REMIND.
  reminderRound?: ChannelQuote;
  // Would the send go through (no shortage of any type).
  fits: boolean;
  // When it wouldn't: the refusal the send would give (code and shortages).
  refusal: { code: string; message: string; shortages: CreditShortage[] } | null;
}

// SEND: POST .../invites/send with `guestIds`. RESEND: POST
// .../invites/:id/resend with `inviteId`. REMIND (Round 6): POST
// .../invites/remind with `guestIds`, or none for everyone waiting.
export type QuoteAction = 'SEND' | 'RESEND' | 'REMIND';

// POST /api/events/:eventId/announcements/credit-quote (Round 6): what an
// announcement to this audience would use against what there is.
export interface AnnouncementCreditQuote {
  eventId: string;
  // Guests it would be emailed to (the preview's recipientCount).
  recipientCount: number;
  // needed 1 when anyone would receive it, else 0.
  announcement: ChannelQuote;
  fits: boolean;
  refusal: { code: string; message: string; shortages: CreditShortage[] } | null;
}
