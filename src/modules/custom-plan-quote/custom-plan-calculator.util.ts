import { type CustomPlanPrice } from '@prisma/client';
import { PLAN_LIMIT_KEYS, PLAN_SWITCH_KEYS, type PlanLimitKey, type PlanSwitchKey, type PlanValues } from '../subscription-tier-config/effective-plan.util.js';
import { PLAN_LIMIT_LABELS, PLAN_SWITCH_LABELS, offeredLimitKeys } from '../subscription-tier-config/plan-setting-catalogue.util.js';
import { DEFAULT_UNIT_SIZE } from './custom-plan-price.service.js';
import { type QuoteLineItem } from './custom-plan-quote.types.js';

// ─────────────────────────────────────────
//  THE CALCULATOR (Ticket 22, Round 1): line items and their subtotal, from
//  the features ticked and the limits wanted, at the price list's prices.
//  Pure: the prices come in, nothing is read or written here.
//
//  A feature: its monthly price. A limit: ceil(quantity / unitSize) units at
//  the unit's monthly price (5 seats at R50 a seat: R250; 250 SMS at R30
//  per 100: 3 units, R90). Nothing without a price is ever silently free:
//  an unpriced setting is a line at R0 flagged UNPRICED, an unlimited limit
//  (which can't be priced per unit) a line at R0 flagged UNLIMITED. The
//  super admin prices those through the final price, with a reason.
// ─────────────────────────────────────────

export const calculateLineItems = (
  features: PlanSwitchKey[],
  limits: Partial<Record<PlanLimitKey, number | null>>,
  prices: Map<string, CustomPlanPrice>
): { lineItems: QuoteLineItem[]; subtotalCents: number } => {
  const lineItems: QuoteLineItem[] = [];
  for (const key of features) {
    const price = prices.get(key);
    lineItems.push({
      kind: 'FEATURE',
      key,
      label: PLAN_SWITCH_LABELS[key],
      quantity: null,
      unitSize: 1,
      unitCents: price?.unitCents ?? 0,
      units: 1,
      amountCents: price?.unitCents ?? 0,
      flag: price ? null : 'UNPRICED',
    });
  }
  for (const key of offeredLimitKeys()) {
    if (!(key in limits)) continue;
    const quantity = limits[key] ?? null;
    const price = prices.get(key);
    const unitSize = price?.unitSize ?? DEFAULT_UNIT_SIZE[key] ?? 1;
    const units = quantity === null ? 0 : Math.ceil(quantity / unitSize);
    const unitCents = price?.unitCents ?? 0;
    lineItems.push({
      kind: 'LIMIT',
      key,
      label: PLAN_LIMIT_LABELS[key],
      quantity,
      unitSize,
      unitCents,
      units,
      amountCents: quantity === null || !price ? 0 : units * unitCents,
      flag: quantity === null ? 'UNLIMITED' : price ? null : 'UNPRICED',
    });
  }
  return { lineItems, subtotalCents: lineItems.reduce((sum, item) => sum + item.amountCents, 0) };
};

// Every plan setting the custom tier gets: the features ticked on, every
// other switch off ("tick what you want"); each limit as asked, and every
// limit not asked as the organisation has it now (`current`, its plan in
// force), so nothing they didn't ask about is taken away: a seat limit of
// 0 would pause the whole team, an event limit of 0 stop every new event.
// The super admin sees which (Calculation.limitsFromCurrentPlan) and can
// ask for them instead.
export const planSettingsFor = (
  features: PlanSwitchKey[],
  limits: Partial<Record<PlanLimitKey, number | null>>,
  current: PlanValues
): PlanValues => {
  const values = {} as PlanValues;
  for (const key of PLAN_SWITCH_KEYS) values[key] = features.includes(key);
  for (const key of PLAN_LIMIT_KEYS) values[key] = key in limits ? limits[key] ?? null : current[key] ?? null;
  return values;
};
