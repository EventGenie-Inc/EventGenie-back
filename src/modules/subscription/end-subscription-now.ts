import { type Prisma, type SubscriptionPeriod, type SubscriptionTier } from '@prisma/client';
import { subscriptionRepository } from './subscription.repository.js';
import { fulfilmentRequestService } from '../fulfilment-request/fulfilment-request.service.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';

// ─────────────────────────────────────────
//  A SUBSCRIPTION ENDED NOW, ON OUR SIDE
//
//  The tenant is on Free at once (endSubscriptionNow), a plan subscribe or
//  upgrade still PROCESSING is cancelled with its held plan SMS (Round 7b),
//  and the change is one SUBSCRIPTION_TIER_CHANGED ledger row. Everything
//  the tenant made is kept. Nothing here talks to Paystack, refunds or
//  applies the seat rule: each caller does what it needs once committed.
//
//  Callers:
//  - a refund or lost chargeback (payment-adjustment.service.ts), which then
//    disables the subscription at Paystack and applies the seat rule;
//  - the Ticket 14 release script with --end-now
//    (prisma/release-ticket-14-steps.ts), which then settles the tenant on
//    Free, with no refund and no Paystack call.
// ─────────────────────────────────────────

export type EndNowReason = 'REFUNDED' | 'CHARGEBACK_LOST' | 'RELEASE_ENDED';

export const endSubscriptionNowWithinTransaction = async (
  tx: Prisma.TransactionClient,
  tenant: { id: string; subscriptionTier: SubscriptionTier; subscriptionPeriod: SubscriptionPeriod | null; paystackSubscriptionCode: string | null },
  reason: EndNowReason
): Promise<void> => {
  await subscriptionRepository.endSubscriptionNow(tenant.id, tx);
  await fulfilmentRequestService.cancelPlanHolds(tx, tenant.id);
  await paymentLedgerService.record(
    {
      type: 'SUBSCRIPTION_TIER_CHANGED',
      amountCents: 0,
      currency: 'ZAR',
      tenantId: tenant.id,
      paystackReference: tenant.paystackSubscriptionCode,
      relatedType: 'Tenant',
      relatedId: tenant.id,
      payload: {
        from: { tier: tenant.subscriptionTier, period: tenant.subscriptionPeriod },
        to: { tier: 'FREE', period: null },
        reason,
      } as unknown as Prisma.InputJsonValue,
    },
    tx
  );
};
