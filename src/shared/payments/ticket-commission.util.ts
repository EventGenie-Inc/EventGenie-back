import { HttpError } from '../errors/http-error.js';

// ─────────────────────────────────────────
//  TICKET COMMISSION (Ticket 9, Round A2)
//
//  e-velope's commission on ticket sales is a plan setting, in integer basis
//  points (200 = 2%): SubscriptionTierConfig, EventPassTierConfig and
//  CustomTier each have `ticketCommissionBps`. An event's rate comes from its
//  resolved plan (effective-plan.util.ts's resolveEventPlan) when checkout
//  starts and is stored on the order (TicketOrder.commissionBps); nothing
//  reads it from the environment (PLATFORM_COMMISSION_PERCENT is ignored).
//
//  Allowed: 0 to 1000 (0% to 10%). Outside it a super admin's edit is 422
//  TICKET_COMMISSION_OUT_OF_RANGE; the columns have CHECK constraints too.
// ─────────────────────────────────────────

export const DEFAULT_TICKET_COMMISSION_BPS = 200;
export const MIN_TICKET_COMMISSION_BPS = 0;
export const MAX_TICKET_COMMISSION_BPS = 1000;

export const TICKET_COMMISSION_OUT_OF_RANGE = 'TICKET_COMMISSION_OUT_OF_RANGE';

export const isValidTicketCommissionBps = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_TICKET_COMMISSION_BPS && value <= MAX_TICKET_COMMISSION_BPS;

// A super admin's value for a plan's ticket commission. `nullable` (a custom
// tier): null or a blank string means "use the base plan's rate".
export function parseTicketCommissionBps(value: unknown, options: { nullable: true }): number | null;
export function parseTicketCommissionBps(value: unknown, options?: { nullable?: false }): number;
export function parseTicketCommissionBps(value: unknown, options: { nullable?: boolean } = {}): number | null {
  if (options.nullable && (value === null || value === '')) return null;
  if (isValidTicketCommissionBps(value)) return value;
  throw new HttpError(
    422,
    `Ticket commission must be a whole number of basis points from ${MIN_TICKET_COMMISSION_BPS} to ${MAX_TICKET_COMMISSION_BPS} (0% to 10%; 200 is 2%)` +
      (options.nullable ? ', or blank to use the base plan\'s rate.' : '.'),
    TICKET_COMMISSION_OUT_OF_RANGE,
    { min: MIN_TICKET_COMMISSION_BPS, max: MAX_TICKET_COMMISSION_BPS }
  );
}
