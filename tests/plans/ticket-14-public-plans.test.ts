// Ticket 14, Round 2b: GET /api/config/plans, the public plan prices.
// No sign-in, cached for 5 minutes, no tenant data; prices from
// SUBSCRIPTION_PRICES_CENTS, `offered` by the rule /api/subscriptions/plans
// uses (isPlanOffered).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { SUBSCRIPTION_PRICES_CENTS } from '../../src/modules/subscription/subscription-plans.config.js';
import { subscriptionService } from '../../src/modules/subscription/subscription.service.js';

const get = () => request(app).get('/api/config/plans');

describe('GET /api/config/plans', () => {
  const savedSpark = { ...SUBSCRIPTION_PRICES_CENTS.SPARK };

  beforeEach(() => {
    vi.stubEnv('PAYSTACK_PLAN_SPARK_MONTHLY', '');
    vi.stubEnv('PAYSTACK_PLAN_SPARK_ANNUAL', '');
  });

  afterEach(() => {
    SUBSCRIPTION_PRICES_CENTS.SPARK.MONTHLY = savedSpark.MONTHLY;
    SUBSCRIPTION_PRICES_CENTS.SPARK.ANNUAL = savedSpark.ANNUAL;
    vi.unstubAllEnvs();
  });

  it('answers without sign-in, cached publicly for 5 minutes, with every plan in order and Spark not offered', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    // The prices and offers (each plan's limits, Round 7c, are
    // ticket-14-round-7c-reads.test.ts's).
    const pricesOnly = res.body.data.plans.map(({ tier, pricesCents, offered }: Record<string, unknown>) => ({ tier, pricesCents, offered }));
    expect({ status: res.body.status, data: { currency: res.body.data.currency, plans: pricesOnly } }).toEqual({
      status: 'ok',
      data: {
        currency: 'ZAR',
        plans: [
          { tier: 'FREE', pricesCents: { MONTHLY: 0, ANNUAL: 0 }, offered: { MONTHLY: false, ANNUAL: false } },
          { tier: 'SPARK', pricesCents: { MONTHLY: 19_900, ANNUAL: 199_000 }, offered: { MONTHLY: false, ANNUAL: false } },
          { tier: 'CELEBRATE', pricesCents: { MONTHLY: 49_900, ANNUAL: 499_000 }, offered: { MONTHLY: true, ANNUAL: true } },
          { tier: 'ELEVATE', pricesCents: { MONTHLY: 99_900, ANNUAL: 999_000 }, offered: { MONTHLY: true, ANNUAL: true } },
        ],
      },
    });
  });

  it('Spark is offered once its env vars are set, each period by its own, as /api/subscriptions/plans says', async () => {
    vi.stubEnv('PAYSTACK_PLAN_SPARK_ANNUAL', 'PLN_fake_spark_annual');
    const spark = () => get().then((r) => r.body.data.plans.find((p: { tier: string }) => p.tier === 'SPARK'));
    expect((await spark()).offered).toEqual({ MONTHLY: false, ANNUAL: true });
    expect(subscriptionService.getPricing().offered.SPARK).toEqual({ MONTHLY: false, ANNUAL: true });

    vi.stubEnv('PAYSTACK_PLAN_SPARK_MONTHLY', 'PLN_fake_spark_monthly');
    expect((await spark()).offered).toEqual({ MONTHLY: true, ANNUAL: true });

    // Plan codes set but a price of 0: not offered.
    SUBSCRIPTION_PRICES_CENTS.SPARK.MONTHLY = 0;
    expect(await spark()).toMatchObject({ tier: 'SPARK', pricesCents: { MONTHLY: 0, ANNUAL: 199_000 }, offered: { MONTHLY: false, ANNUAL: true } });
  });

  it('every price and offer matches the tenant pricing endpoint; nothing else is in it but the plan\'s limits (Round 7c)', async () => {
    vi.stubEnv('PAYSTACK_PLAN_SPARK_MONTHLY', 'PLN_fake_spark_monthly');
    const data = (await get()).body.data;
    const pricing = subscriptionService.getPricing();
    for (const plan of data.plans) {
      expect(Object.keys(plan).sort()).toEqual(
        // onceOffPriceCents: Round 8 (ticket-14-once-offs.test.ts). The two
        // website switches: Ticket 18 (ticket-18-plan-settings.test.ts).
        ['offered', 'pricesCents', 'onceOffPriceCents', 'tier', 'maxSmsPerMonth', 'emailCredits', 'reminderRoundsPerPeriod', 'announcementsPerPeriod', 'maxSeats', 'maxEvents', 'publicEventsOnWebsite', 'publicVendorListing', 'vendorPublicPage'].sort()
      );
      expect(plan.pricesCents).toEqual(pricing.prices[plan.tier as keyof typeof pricing.prices]);
      if (plan.tier !== 'FREE') expect(plan.offered).toEqual(pricing.offered[plan.tier as keyof typeof pricing.offered]);
    }
    expect(Object.keys(data).sort()).toEqual(['currency', 'onceOffDays', 'plans']);
  });

  it('a signed-in or bogus Authorization header changes nothing: the same answer for everyone', async () => {
    const anonymous = await get();
    const withHeader = await get().set('Authorization', 'Bearer not-a-real-token');
    expect(withHeader.status).toBe(200);
    expect(withHeader.body).toEqual(anonymous.body);
  });
});
