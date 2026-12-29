import { type TicketFeePayer, type TicketOrder } from '@prisma/client';

// ─────────────────────────────────────────
//  AN ORDER'S MONEY, AS IT WAS DECIDED (EG-63)
//
//  Read from the order's own columns, never priced again. Everything that
//  shows an order's fees (the buyer's receipt, the organiser's orders, the
//  payout statement, the refunds list) comes through here.
//
//  An order written by the release before EG-63 has no bookingFeeCents or
//  organiserNetCents: it was priced with the guests paying, so both follow
//  from its total and subtotal, as in the migration's backfill.
// ─────────────────────────────────────────

type OrderMoneyRow = Pick<
  TicketOrder,
  | 'feePayer'
  | 'subtotalCents'
  | 'totalCents'
  | 'bookingFeeCents'
  | 'organiserNetCents'
  | 'commissionCents'
  | 'platformFixedFeeCents'
  | 'processingFeeCents'
  | 'actualFeeCents'
>;

export interface OrderMoney {
  feePayer: TicketFeePayer;
  // The tickets' price.
  salesCents: number;
  bookingFeeCents: number;
  guestPaidCents: number;
  // e-velope's commission, its fixed fee included.
  commissionCents: number;
  processingFeeCents: number;
  // Taken out of the organiser's share: 0 when the guests paid the fees.
  feesDeductedCents: number;
  netCents: number;
  // True while the organiser's processing fee is still the estimate made at
  // checkout (not paid yet, or Paystack didn't say its fee).
  estimated: boolean;
}

export const orderMoney = (o: OrderMoneyRow): OrderMoney => {
  const commissionCents = o.commissionCents + o.platformFixedFeeCents;
  const base = {
    feePayer: o.feePayer,
    salesCents: o.subtotalCents,
    bookingFeeCents: o.bookingFeeCents ?? o.totalCents - o.subtotalCents,
    guestPaidCents: o.totalCents,
    commissionCents,
  };
  if (o.feePayer === 'GUESTS') {
    // What the guest paid for processing. A difference from Paystack's real
    // fee is e-velope's, never the organiser's.
    return { ...base, processingFeeCents: o.processingFeeCents, feesDeductedCents: 0, netCents: o.organiserNetCents ?? o.subtotalCents, estimated: false };
  }
  // The subaccount paid Paystack's real fee: an international card costs
  // more than the local rate the order was priced at, an EFT less.
  const processingFeeCents = o.actualFeeCents ?? o.processingFeeCents;
  const feesDeductedCents = commissionCents + processingFeeCents;
  return { ...base, processingFeeCents, feesDeductedCents, netCents: o.subtotalCents - feesDeductedCents, estimated: o.actualFeeCents === null };
};

// What Paystack is sent as `transaction_charge` for this order, and must
// report back. Its transactionChargeCents column is what the guest paid on
// top (the database holds it to total − subtotal): the same thing when the
// guests pay, 0 when the organiser does.
export const paystackChargeOf = (
  o: Pick<TicketOrder, 'feePayer' | 'transactionChargeCents' | 'commissionCents' | 'platformFixedFeeCents'>
): number => (o.feePayer === 'ORGANISER' ? o.commissionCents + o.platformFixedFeeCents : o.transactionChargeCents);
