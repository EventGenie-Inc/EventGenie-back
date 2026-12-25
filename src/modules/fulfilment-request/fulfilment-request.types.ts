import { type MessageCreditType, type Prisma, type SubscriptionPeriod, type SubscriptionTier } from '@prisma/client';

// What a fulfilment request records (Ticket 14, Round 7b), and its wording.

// One bought type's line, as recorded.
export interface CreditItem {
  creditType: MessageCreditType;
  quantity: number;
  guests: number | null;
}

// A plan's, as recorded.
export interface PlanItem {
  plan: { tier: SubscriptionTier; period: SubscriptionPeriod; smsAllowance: number | null; smsEnabled: boolean };
}

// A once-off plan's (Round 8): the tier, what the purchase did and the 30
// days it granted.
export interface OnceOffItem {
  onceOff: {
    tier: SubscriptionTier;
    kind: 'NEW' | 'EXTEND' | 'REPLACE';
    startsAt: string;
    endsAt: string;
    smsAllowance: number | null;
    smsEnabled: boolean;
  };
}

// A custom plan quote's month paid (Ticket 22): the quote, the custom tier it
// created and the month it runs.
export interface CustomPlanItem {
  customPlan: {
    quoteNumber: string;
    customTierId: string;
    startsAt: string;
    endsAt: string;
    smsAllowance: number | null;
    smsEnabled: boolean;
  };
}

export const TIER_NAME: Record<SubscriptionTier, string> = { FREE: 'Free', SPARK: 'Spark', CELEBRATE: 'Celebrate', ELEVATE: 'Elevate' };
const ONCE_OFF_KIND: Record<OnceOffItem['onceOff']['kind'], string> = { NEW: 'new', EXTEND: 'extension', REPLACE: 'replacing a lower one' };
const PERIOD_NAME: Record<SubscriptionPeriod, string> = { MONTHLY: 'monthly', ANNUAL: 'annual' };

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-ZA')} ${n === 1 ? one : many}`;

// "30 SMS, 100 emails, 2 reminder rounds (100 guests each)"; "Elevate
// (monthly), with 200 SMS a period".
export const describeItems = (items: Prisma.JsonValue): string => {
  const list = (Array.isArray(items) ? items : []) as unknown as (CreditItem | PlanItem | OnceOffItem | CustomPlanItem)[];
  const smsOf = (smsEnabled: boolean, smsAllowance: number | null): string =>
    !smsEnabled || smsAllowance === 0 ? 'no SMS' : smsAllowance === null ? 'unlimited SMS' : `${plural(smsAllowance, 'SMS', 'SMS')} a period`;
  return list
    .map((item) => {
      if ('plan' in item) {
        const { tier, period, smsAllowance, smsEnabled } = item.plan;
        return `${TIER_NAME[tier]} (${PERIOD_NAME[period]}), with ${smsOf(smsEnabled, smsAllowance)}`;
      }
      // "Elevate once-off (extension, 30 days to 2027-01-16), with 200 SMS a period"
      if ('onceOff' in item) {
        const { tier, kind, startsAt, endsAt, smsAllowance, smsEnabled } = item.onceOff;
        const days = Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 86_400_000);
        return `${TIER_NAME[tier]} once-off (${ONCE_OFF_KIND[kind]}, ${days} days to ${endsAt.slice(0, 10)}), with ${smsOf(smsEnabled, smsAllowance)}`;
      }
      // "Custom plan EVL-Q-2026-0001 (to 2027-01-24), with 300 SMS a period"
      if ('customPlan' in item) {
        const { quoteNumber, endsAt, smsAllowance, smsEnabled } = item.customPlan;
        return `Custom plan ${quoteNumber} (to ${endsAt.slice(0, 10)}), with ${smsOf(smsEnabled, smsAllowance)}`;
      }
      const each = item.guests ? ` (${plural(item.guests, 'guest', 'guests')} each)` : '';
      switch (item.creditType) {
        case 'SMS':
          return plural(item.quantity, 'SMS', 'SMS');
        case 'EMAIL':
          return plural(item.quantity, 'email', 'emails');
        case 'REMINDER_ROUND':
          return `${plural(item.quantity, 'reminder round', 'reminder rounds')}${each}`;
        case 'ANNOUNCEMENT':
          return `${plural(item.quantity, 'announcement', 'announcements')}${each}`;
      }
    })
    .join(', ');
};

