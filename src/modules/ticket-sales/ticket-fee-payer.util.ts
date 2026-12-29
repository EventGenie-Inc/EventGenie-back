import { type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { getTicketFeeConfig } from '../../shared/payments/payments.config.js';
import { resolveEventTicketCommissionBps } from './ticket-commission-rate.util.js';
import { coversFees, priceTicketOrder } from './ticket-fee-calculator.js';
import { TICKET_SALES_ERROR_CODES } from './ticket-sales-rules.util.js';

// ─────────────────────────────────────────
//  A PRICE THAT CAN'T COVER THE FEES (EG-63)
//
//  With the organiser paying the fees, a ticket whose price they would use
//  up is never on sale: 422 TICKET_SALES_PRICE_BELOW_FEES, naming the types.
//  Checked when sales are switched on or resumed, when the setting changes on
//  a selling event, and when a selling event's type is added or edited (its
//  own routes and the full update alike). With the guests paying, any price
//  works. At today's rates every ticket (R10 and up) covers its fees.
// ─────────────────────────────────────────

interface PricedType {
  name: string;
  priceCents: number;
}

export const typesBelowFees = (types: PricedType[], commissionBps: number): string[] => {
  const config = getTicketFeeConfig(commissionBps);
  return types
    .filter((t) => !coversFees(priceTicketOrder({ unitPriceCents: t.priceCents, quantity: 1, feePayer: 'ORGANISER' }, config)))
    .map((t) => t.name);
};

export const priceBelowFeesError = (names: string[]): HttpError =>
  new HttpError(
    422,
    `${names.map((n) => `'${n}'`).join(', ')} ${names.length === 1 ? 'costs' : 'cost'} too little to cover the fees when you pay them. Raise the price, or let your guests pay the fees.`,
    TICKET_SALES_ERROR_CODES.PRICE_BELOW_FEES,
    { ticketTypes: names }
  );

// Types about to be written, inside the write's transaction and under the
// event's row lock (setFeePayer takes the same one), so a new price and a
// change of who pays can't pass each other.
export const assertWrittenPricesCoverFees = async (
  tx: Prisma.TransactionClient,
  eventId: string,
  types: (PricedType & { status: string })[]
): Promise<void> => {
  const active = types.filter((t) => t.status === 'ACTIVE');
  if (active.length === 0) return;
  const event = await tx.event.findUniqueOrThrow({
    where: { id: eventId },
    include: { eventDays: { where: { isArchived: false } }, eventPass: true },
  });
  if (event.ticketing !== 'PAID' || event.ticketFeePayer !== 'ORGANISER') return;
  const below = typesBelowFees(active, await resolveEventTicketCommissionBps(event));
  if (below.length > 0) throw priceBelowFeesError(below);
};
