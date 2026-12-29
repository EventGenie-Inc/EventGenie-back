import { describe, it, expect } from 'vitest';
import { coversFees, paystackFeeCents, priceTicketOrder } from '../../src/modules/ticket-sales/ticket-fee-calculator.js';
import { orderMoney } from '../../src/modules/ticket-order/ticket-order-money.util.js';
import { type TicketFeeConfig } from '../../src/shared/payments/payments.config.js';

// ─────────────────────────────────────────
//  PRICING UNDER EACH OPTION (EG-63), no database. The rates are written
//  out: 2% commission, Paystack 2.9% + R1, 15% VAT, each part rounded up.
// ─────────────────────────────────────────

const config: TicketFeeConfig = { commissionBasisPoints: 200, platformFixedFeeCents: 0, paystackFeeBasisPoints: 290, paystackFlatFeeCents: 100, paystackVatBasisPoints: 1500 };
const price = (unitPriceCents: number, feePayer: 'GUESTS' | 'ORGANISER', over: Partial<TicketFeeConfig> = {}, quantity = 1) =>
  priceTicketOrder({ unitPriceCents, quantity, feePayer }, { ...config, ...over });

describe('one price function, two options', () => {
  it('R200, guests pay: R212.24, and the organiser receives the full R200', () => {
    expect(price(20_000, 'GUESTS')).toMatchObject({
      feePayer: 'GUESTS', subtotalCents: 20_000, totalCents: 21_224, bookingFeeCents: 1_224, commissionCents: 400, processingFeeCents: 824,
      transactionChargeCents: 1_224, paystackChargeCents: 1_224, feesDeductedCents: 0, organiserNetCents: 20_000, organiserShareCents: 20_000,
    });
  });

  it('R200, organiser pays: the guest pays R200; R4.00 and R7.82 come off, R188.18 is left', () => {
    // Paystack on R200: ⌈580⌉ + 100 = 680, VAT 102.
    expect(price(20_000, 'ORGANISER')).toMatchObject({
      feePayer: 'ORGANISER', subtotalCents: 20_000, totalCents: 20_000, bookingFeeCents: 0, commissionCents: 400, processingFeeCents: 782,
      transactionChargeCents: 0, paystackChargeCents: 400, feesDeductedCents: 1_182, organiserNetCents: 18_818, organiserShareCents: 18_818,
    });
  });

  it('rounding: R99.99 at 3.5%, commission half up, each part of Paystack\'s fee up', () => {
    // 9999 × 3.5% = 349.965 → 350. 9999 × 2.9% = 289.971 → 290, + 100 = 390, VAT 58.5 → 59.
    expect(price(9_999, 'ORGANISER', { commissionBasisPoints: 350 })).toMatchObject({ totalCents: 9_999, commissionCents: 350, processingFeeCents: 449, organiserNetCents: 9_200 });
  });

  it("the fixed fee is e-velope's too, and the flat fee is charged once per order", () => {
    expect(price(20_000, 'ORGANISER', { platformFixedFeeCents: 250 })).toMatchObject({ paystackChargeCents: 650, organiserNetCents: 18_568 });
    const three = price(20_000, 'ORGANISER', {}, 3);
    expect(three.totalCents).toBe(60_000);
    expect(three.organiserNetCents).toBeGreaterThan(3 * 18_818);
  });

  it('to the cent, over many prices: every cent of the total is accounted for, and Paystack can take its fee', () => {
    for (let cents = 1_000; cents < 400_000; cents += 137) {
      const g = price(cents, 'GUESTS');
      expect(g.totalCents).toBe(g.organiserNetCents + g.commissionCents + g.platformFixedFeeCents + g.processingFeeCents);
      const o = price(cents, 'ORGANISER');
      expect(o.totalCents).toBe(cents);
      expect(o.organiserNetCents + o.paystackChargeCents + paystackFeeCents(cents, config)).toBe(cents);
      expect(coversFees(o)).toBe(true);
    }
  });

  it('a price the fees use up is not covered when the organiser pays; any price is when the guests do', () => {
    const high = { platformFixedFeeCents: 831 }; // R10: 20 + 831 + 149 = R10.00 exactly
    expect(price(1_000, 'ORGANISER', high).organiserNetCents).toBe(0);
    expect(coversFees(price(1_000, 'ORGANISER', high))).toBe(false);
    expect(coversFees(price(1_000, 'ORGANISER', { platformFixedFeeCents: 830 }))).toBe(true);
    expect(coversFees(price(1_000, 'GUESTS', high))).toBe(true);
  });

  it('types that each cover their fees cover them in any cart of up to 20', () => {
    for (let fixed = 700; fixed < 840; fixed += 7) {
      for (let cents = 1_000; cents < 1_100; cents += 3) {
        if (!coversFees(price(cents, 'ORGANISER', { platformFixedFeeCents: fixed }))) continue;
        for (const n of [2, 3, 7, 20]) expect(coversFees(price(cents, 'ORGANISER', { platformFixedFeeCents: fixed }, n))).toBe(true);
      }
    }
  });
});

describe("reading an order's money", () => {
  const row = { subtotalCents: 20_000, commissionCents: 400, platformFixedFeeCents: 0, actualFeeCents: null };

  it('an order with no EG-63 amounts (written by the release before) reads as guests paying', () => {
    expect(orderMoney({ ...row, feePayer: 'GUESTS', totalCents: 21_224, processingFeeCents: 824, bookingFeeCents: null, organiserNetCents: null })).toMatchObject({
      bookingFeeCents: 1_224, guestPaidCents: 21_224, feesDeductedCents: 0, netCents: 20_000, estimated: false,
    });
  });

  it("organiser paying: Paystack's real fee once known, the estimate until then; guests paying: never the organiser's concern", () => {
    const o = { ...row, feePayer: 'ORGANISER' as const, totalCents: 20_000, processingFeeCents: 782, bookingFeeCents: 0, organiserNetCents: 18_818 };
    expect(orderMoney(o)).toMatchObject({ netCents: 18_818, estimated: true });
    expect(orderMoney({ ...o, actualFeeCents: 829 })).toMatchObject({ processingFeeCents: 829, feesDeductedCents: 1_229, netCents: 18_771, estimated: false });
    expect(orderMoney({ ...row, feePayer: 'GUESTS', totalCents: 21_224, processingFeeCents: 824, bookingFeeCents: 1_224, organiserNetCents: 20_000, actualFeeCents: 872 })).toMatchObject({ netCents: 20_000, feesDeductedCents: 0 });
  });
});
