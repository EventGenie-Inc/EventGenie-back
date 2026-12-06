import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateTicketOrderFees, paystackFeeCents } from '../../src/modules/ticket-sales/ticket-fee-calculator.js';
import { getTicketFeeConfig, type TicketFeeConfig } from '../../src/shared/payments/payments.config.js';

// ─────────────────────────────────────────
//  THE TICKET FEE CALCULATOR (ticket sales Round A, rounding as Paystack
//  charges since the follow-ups)
//
//  The guest pays the commission and Paystack's fee on top of the ticket
//  price, grossed up over the whole order (Paystack's flat fee once per
//  payment); the organiser receives exactly the subtotal. Paystack's fee
//  rounds each part up to the cent: ⌈2.9% of T⌉ + R1, then ⌈15% VAT⌉ on that.
//  Every number is whole cents.
// ─────────────────────────────────────────

const DEFAULTS: TicketFeeConfig = {
  commissionBasisPoints: 200,
  platformFixedFeeCents: 0,
  paystackFeeBasisPoints: 290,
  paystackFlatFeeCents: 100,
  paystackVatBasisPoints: 1500,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Paystack's fee", () => {
  it('a real test payment: R999.00 by local card was charged R34.48 in fees', () => {
    // From the Paystack test-mode transaction: ⌈R28.971⌉ = R28.98, + R1 =
    // R29.98, + VAT ⌈R4.497⌉ = R4.50 → R34.48. One rounding of the whole
    // would give R34.47: Paystack rounds each part.
    expect(paystackFeeCents(99_900, DEFAULTS)).toBe(3_448);
  });

  it('rounds each part up, never down', () => {
    // R100: 290 + 100 = 390, VAT 58.5 → 59: 449 (one rounding: 448.5 → 449 too).
    expect(paystackFeeCents(10_000, DEFAULTS)).toBe(449);
    // R10.01: 29.029 → 30, + 100 = 130, VAT 19.5 → 20: 150.
    expect(paystackFeeCents(1_001, DEFAULTS)).toBe(150);
  });
});

describe('the worked example', () => {
  it('a single R200 ticket: the guest pays R212.24, the organiser receives R200.00', () => {
    const fees = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, DEFAULTS);
    expect(fees).toEqual({
      unitPriceCents: 20_000,
      quantity: 1,
      subtotalCents: 20_000,
      commissionBps: 200,
      commissionCents: 400,
      platformFixedFeeCents: 0,
      processingFeeCents: 824,
      totalCents: 21_224,
      organiserShareCents: 20_000,
      transactionChargeCents: 1_224,
    });
    // Paystack's fee on R212.24 is exactly the processing: nothing over.
    expect(paystackFeeCents(21_224, DEFAULTS)).toBe(824);
  });

  it("reads Paystack's fee from the environment by default (2.9% + R1 + 15% VAT); the commission is the caller's", () => {
    expect(getTicketFeeConfig(200)).toEqual(DEFAULTS);
    expect(calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, getTicketFeeConfig(200)).totalCents).toBe(21_224);
  });
});

// ─────────────────────────────────────────
//  THE PLAN'S RATE (Ticket 9, Round A2): 0, 2% and 5% on prices with odd
//  cents. The expected numbers were worked out by a separate brute force
//  (the smallest T with T − Paystack's fee ≥ subtotal + commission, the
//  commission rounded half up), not by the calculator.
// ─────────────────────────────────────────
describe('commission rates of 0, 200 and 500 basis points', () => {
  // [bps, subtotal, commission, guest total]
  const CASES: [number, number, number, number][] = [
    [0, 1_001, 0, 1_156],
    [0, 12_345, 0, 12_891],
    [0, 99_999, 0, 103_569],
    [200, 1_001, 20, 1_177], // 20.02 → 20
    [200, 12_345, 247, 13_147], // 246.9 → 247
    [200, 20_000, 400, 21_224], // the worked example
    [200, 99_999, 2_000, 105_638], // 1999.98 → 2000
    [500, 1_099, 55, 1_314], // 54.95 → 55: half up
    [500, 12_345, 617, 13_529], // 617.25 → 617
    [500, 333_333, 16_667, 362_195], // 16666.65 → 16667
  ];

  it.each(CASES)('%i bps on %i cents: commission %i, the guest pays %i, the organiser the full price', (bps, subtotal, commission, total) => {
    const f = calculateTicketOrderFees({ unitPriceCents: subtotal, quantity: 1 }, { ...DEFAULTS, commissionBasisPoints: bps });
    expect(f.commissionBps).toBe(bps);
    // The guest's all-in total.
    expect(f.totalCents).toBe(total);
    // The organiser's full ticket price, untouched by the rate.
    expect(f.organiserShareCents).toBe(subtotal);
    expect(f.totalCents - f.transactionChargeCents).toBe(subtotal);
    // e-velope's share: its commission, plus the processing it passes on.
    expect(f.commissionCents).toBe(commission);
    expect(f.transactionChargeCents).toBe(total - subtotal);
    expect(f.processingFeeCents).toBe(total - subtotal - commission);
    expect(f.totalCents - paystackFeeCents(f.totalCents, DEFAULTS) - subtotal).toBeGreaterThanOrEqual(commission);
  });

  it('a higher rate never costs the organiser anything, only the guest', () => {
    const at = (bps: number) => calculateTicketOrderFees({ unitPriceCents: 12_345, quantity: 3 }, { ...DEFAULTS, commissionBasisPoints: bps });
    expect(at(0).organiserShareCents).toBe(37_035);
    expect(at(500).organiserShareCents).toBe(37_035);
    expect(at(500).totalCents).toBeGreaterThan(at(200).totalCents);
    expect(at(200).totalCents).toBeGreaterThan(at(0).totalCents);
  });

  it('getTicketFeeConfig refuses a rate outside 0 to 1000 or not whole', () => {
    for (const bad of [-1, 1_001, 2.5, Number.NaN]) expect(() => getTicketFeeConfig(bad)).toThrow(/0 to 1000/);
    expect(getTicketFeeConfig(0).commissionBasisPoints).toBe(0);
    expect(getTicketFeeConfig(1_000).commissionBasisPoints).toBe(1_000);
  });

  it('PLATFORM_COMMISSION_PERCENT is ignored: the rate passed in is the rate used', () => {
    vi.stubEnv('PLATFORM_COMMISSION_PERCENT', '7');
    expect(getTicketFeeConfig(200).commissionBasisPoints).toBe(200);
    expect(calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, getTicketFeeConfig(200)).totalCents).toBe(21_224);
    // Unset or malformed, nothing fails either.
    vi.stubEnv('PLATFORM_COMMISSION_PERCENT', 'garbage');
    expect(getTicketFeeConfig(500).commissionBasisPoints).toBe(500);
  });
});

describe('every price and quantity', () => {
  // R10 to R5,000, 1 to 20 tickets: every price step a little irregular, so
  // the rounding lands every way.
  const prices: number[] = [];
  for (let cents = 1_000; cents <= 500_000; cents += 3_331) prices.push(cents);
  prices.push(500_000, 99_900, 20_000, 1_001, 1_099);

  it('e-velope is never short, never more than a cent over, and the organiser always gets the subtotal', () => {
    let checked = 0;
    for (const unit of prices) {
      for (let qty = 1; qty <= 20; qty++) {
        const f = calculateTicketOrderFees({ unitPriceCents: unit, quantity: qty }, DEFAULTS);
        const needed = f.subtotalCents + f.commissionCents + f.platformFixedFeeCents;
        const kept = f.totalCents - paystackFeeCents(f.totalCents, DEFAULTS);
        expect(kept, `${unit} × ${qty}`).toBeGreaterThanOrEqual(needed);
        expect(kept - needed, `${unit} × ${qty}`).toBeLessThanOrEqual(1);
        expect(f.organiserShareCents).toBe(unit * qty);
        expect(f.totalCents - f.transactionChargeCents).toBe(f.subtotalCents);
        expect(f.subtotalCents + f.commissionCents + f.platformFixedFeeCents + f.processingFeeCents).toBe(f.totalCents);
        for (const value of Object.values(f)) expect(Number.isInteger(value), `${unit} × ${qty}`).toBe(true);
        // The smallest such total: a cent less falls short.
        const less = f.totalCents - 1;
        expect(less - paystackFeeCents(less, DEFAULTS), `${unit} × ${qty}`).toBeLessThan(needed);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(3_000);
  });

  it('R10 and R5,000 come to the totals worked out by hand', () => {
    // R10: target 1020. 1175 − ⌈34.075⌉ − 100 − ⌈20.25⌉ = 1019; 1176 → 1020.
    expect(calculateTicketOrderFees({ unitPriceCents: 1_000, quantity: 1 }, DEFAULTS).totalCents).toBe(1_176);
    // R5,000: target 510000. 527715 − (15304 + 100 + 2311) = 510000.
    expect(calculateTicketOrderFees({ unitPriceCents: 500_000, quantity: 1 }, DEFAULTS).totalCents).toBe(527_715);
  });
});

describe('the order is grossed up as a whole', () => {
  it("Paystack's flat fee is charged once per order, not once per ticket", () => {
    const one = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, DEFAULTS);
    const five = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 5 }, DEFAULTS);
    // Five in one order cost less than five orders of one: the R1.15 flat
    // fee (with VAT) is paid once.
    expect(5 * one.totalCents - five.totalCents).toBeGreaterThanOrEqual(4 * 115);
    // The order's Paystack fee holds exactly one flat fee: ⌈2.9% of T⌉ + R1
    // and VAT on that, never R5.
    const percent = Math.ceil((five.totalCents * 290) / 10_000);
    expect(paystackFeeCents(five.totalCents, DEFAULTS)).toBe(percent + 100 + Math.ceil(((percent + 100) * 15) / 100));
    expect(five.processingFeeCents - paystackFeeCents(five.totalCents, DEFAULTS)).toBeLessThanOrEqual(1);
  });
});

describe('configuration', () => {
  it('PLATFORM_TICKET_FIXED_FEE_CENTS is added once per order, on top of the commission, and grossed up', () => {
    vi.stubEnv('PLATFORM_TICKET_FIXED_FEE_CENTS', '500');
    const config = getTicketFeeConfig(200);
    expect(config.platformFixedFeeCents).toBe(500);
    const withFee = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 3 }, config);
    const without = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 3 }, DEFAULTS);
    expect(withFee.platformFixedFeeCents).toBe(500);
    expect(withFee.organiserShareCents).toBe(60_000);
    expect(withFee.totalCents - without.totalCents).toBeGreaterThanOrEqual(500);
    expect(withFee.totalCents - without.totalCents).toBeLessThanOrEqual(520);
    expect(withFee.totalCents - paystackFeeCents(withFee.totalCents, config) - withFee.subtotalCents).toBeGreaterThanOrEqual(withFee.commissionCents + 500);
  });

  it("Paystack's percentage, flat fee and VAT are configuration", () => {
    vi.stubEnv('PAYSTACK_LOCAL_CARD_FEE_PERCENT', '3.5');
    vi.stubEnv('PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS', '200');
    vi.stubEnv('PAYSTACK_FEE_VAT_PERCENT', '0');
    const config = getTicketFeeConfig(200);
    expect(config).toMatchObject({ paystackFeeBasisPoints: 350, paystackFlatFeeCents: 200, paystackVatBasisPoints: 0 });
    const f = calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 1 }, config);
    // 21348 − (⌈747.18⌉ + 200) = 20400.
    expect(f.totalCents).toBe(21_348);
    expect(f.organiserShareCents).toBe(20_000);
  });

  it('a malformed setting stops the calculation rather than guessing', () => {
    vi.stubEnv('PLATFORM_TICKET_FIXED_FEE_CENTS', '5.5');
    expect(() => getTicketFeeConfig(200)).toThrow(/PLATFORM_TICKET_FIXED_FEE_CENTS/);
    vi.stubEnv('PLATFORM_TICKET_FIXED_FEE_CENTS', '0');
    vi.stubEnv('PAYSTACK_LOCAL_CARD_FEE_PERCENT', '2.9%');
    expect(() => getTicketFeeConfig(200)).toThrow(/PAYSTACK_LOCAL_CARD_FEE_PERCENT/);
  });

  it('refuses a price or quantity that is not whole', () => {
    expect(() => calculateTicketOrderFees({ unitPriceCents: 199.5, quantity: 1 }, DEFAULTS)).toThrow();
    expect(() => calculateTicketOrderFees({ unitPriceCents: 20_000, quantity: 0 }, DEFAULTS)).toThrow();
  });
});
