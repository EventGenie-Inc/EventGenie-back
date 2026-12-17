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

export const TIER_NAME: Record<SubscriptionTier, string> = { FREE: 'Free', SPARK: 'Spark', CELEBRATE: 'Celebrate', ELEVATE: 'Elevate' };
const PERIOD_NAME: Record<SubscriptionPeriod, string> = { MONTHLY: 'monthly', ANNUAL: 'annual' };

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-ZA')} ${n === 1 ? one : many}`;

// "30 SMS, 100 emails, 2 reminder rounds (100 guests each)"; "Elevate
// (monthly), with 200 SMS a period".
export const describeItems = (items: Prisma.JsonValue): string => {
  const list = (Array.isArray(items) ? items : []) as unknown as (CreditItem | PlanItem)[];
  return list
    .map((item) => {
      if ('plan' in item) {
        const { tier, period, smsAllowance, smsEnabled } = item.plan;
        const sms = !smsEnabled || smsAllowance === 0 ? 'no SMS' : smsAllowance === null ? 'unlimited SMS' : `${plural(smsAllowance, 'SMS', 'SMS')} a period`;
        return `${TIER_NAME[tier]} (${PERIOD_NAME[period]}), with ${sms}`;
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

