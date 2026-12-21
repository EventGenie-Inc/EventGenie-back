import { HttpError } from '../../shared/errors/http-error.js';
import { paymentAccountRepository } from '../payment-account/payment-account.repository.js';
import { resolveEventPlan } from '../subscription-tier-config/effective-plan.util.js';
import { type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';

// An event's ticket commission NOW (Ticket 9, Round A2), in basis points:
// its resolved plan's (effective-plan.util.ts's resolveEventPlan, the one
// resolution). For what a guest or organiser sees before checkout (the
// public page's all-in price, the organiser's ticket settings); checkout
// resolves it the same way and stores it on the order.
export const resolveEventTicketCommissionBps = async (event: EntitlementDerivableEvent, now: Date = new Date()): Promise<number> => {
  const tenant = await paymentAccountRepository.findStatusByTenantId(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Event not found');
  return (await resolveEventPlan(tenant, event, now)).ticketCommissionBps;
};
