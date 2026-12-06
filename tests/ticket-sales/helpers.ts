import { randomUUID } from 'crypto';
import request from 'supertest';
import app from '../../src/app.js';
import prisma from '../../src/shared/prisma/prisma.client.js';
import { createTenant, createActor, headersFor, deleteTenantsDeep, type Actor } from '../helpers/team.js';
import { sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { HOSTING_CONFIRMATION_VERSION, TICKETING_TERMS_VERSION } from '../../src/modules/ticketing-terms/ticketing-terms.config.js';

// ─────────────────────────────────────────
//  Ticket sales Round A fixtures: an organisation (Elevate unless asked)
//  with a Tenant Admin and an Event Admin, a published PUBLIC event with a
//  share token and two days, a payout account when asked, and HTTP helpers
//  for the ticket type, ticket sales and payout routes. Hard-deleted after
//  each test, audit entries included (they have no foreign key).
//
//  Ticket 9, Round B: what switching sales on now also needs is met by
//  default (the organisation accepted the current Ticketing Terms; a
//  ticketed event has a refund policy and a hosting confirmation), so a
//  test that means to switch sales on can. A test of those requirements
//  takes them away (withoutTicketingTerms, and the event's columns/rows).
// ─────────────────────────────────────────

const tenantIds: string[] = [];

export const cleanupTicketSalesFixtures = async (): Promise<void> => {
  const ids = tenantIds.splice(0);
  if (!ids.length) return;
  const events = await prisma.event.findMany({ where: { tenantId: { in: ids } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  // Round B: orders and what they made, then the money rows.
  const orders = await prisma.ticketOrder.findMany({ where: { eventId: { in: eventIds } }, select: { id: true, payments: { select: { reference: true } } } });
  const references = orders.flatMap((o) => o.payments.map((p) => p.reference));
  await prisma.issuedTicket.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.ticketOrder.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { OR: [{ tenantId: { in: ids } }, { eventId: { in: eventIds } }, { paystackReference: { in: references } }] } });
  await prisma.paymentMismatch.deleteMany({ where: { OR: [{ tenantId: { in: ids } }, { paystackReference: { in: references } }] } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys.splice(0) } } });
  await prisma.checkInPass.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.eventPass.deleteMany({ where: { eventId: { in: events.map((e) => e.id) } } });
  await prisma.adminAuditEntry.deleteMany({ where: { tenantId: { in: ids } } });
  await prisma.tenant.updateMany({ where: { id: { in: ids } }, data: { customTierId: null } });
  await deleteTenantsDeep(ids);
};

// A bank account number no fixture shares with anything else.
export const ACCOUNT_NUMBER = '62012345678';
export const OTHER_ACCOUNT_NUMBER = '10987654321';

export interface Org {
  tenantId: string;
  admin: Actor;
  eventAdmin: Actor;
}

export const createOrg = async (tier: 'SPARK' | 'CELEBRATE' | 'ELEVATE' = 'ELEVATE', opts: { acceptTerms?: boolean } = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  if (tier !== 'ELEVATE') await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: tier } });
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  if (opts.acceptTerms !== false) await acceptTicketingTermsDirectly(tenant.id, admin);
  return { tenantId: tenant.id, admin, eventAdmin: await createActor('EVENT_ADMIN', tenant.id) };
};

// The current Ticketing Terms, accepted (as a fixture: straight into the table).
export const acceptTicketingTermsDirectly = (tenantId: string, admin: Actor, version = TICKETING_TERMS_VERSION) =>
  prisma.ticketingTermsAcceptance.create({
    data: {
      tenantId,
      version,
      userId: admin.id,
      userEmail: `fixture-${admin.id}@test.invalid`,
      role: 'TENANT_ADMIN',
      bankingDetailsAccurate: true,
      responsibleForRefundsAndDisputes: true,
      meetsCpaAndPopiaDuties: true,
      keepsRefundRecords: true,
    },
  });

export const withoutTicketingTerms = (tenantId: string) => prisma.ticketingTermsAcceptance.deleteMany({ where: { tenantId } });

export const FIXTURE_REFUND_POLICY = 'Refunds up to 7 days before the event. No refunds after that, unless the event is cancelled.';

// A working payout account, as if set up long ago.
export const givePayoutAccount = (tenantId: string) =>
  prisma.tenant.update({
    where: { id: tenantId },
    data: {
      paystackSubaccountCode: `ACCT_fixture_${randomUUID()}`,
      paystackSubaccountStatus: 'ACTIVE',
      paystackSettlementBankName: 'Fake Bank',
      paystackAccountNumberLast4: '0000',
      paystackAccountHolderName: 'Fixture Holder',
    },
  });

export interface TicketedEvent {
  eventId: string;
  shareToken: string;
  dayIds: string[];
}

// A published public event with two days (1 and 2 March 2027), each ending
// at the end of its date.
export const createTicketedEvent = async (org: Org, data: Record<string, unknown> = {}): Promise<TicketedEvent> => {
  const shareToken = `tix-${randomUUID()}`;
  const event = await prisma.event.create({
    data: {
      tenantId: org.tenantId,
      createdByUserId: org.admin.id,
      name: `Ticketed ${randomUUID()}`,
      hostName: 'Acme Events',
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      shareToken,
      createdBy: org.admin.id,
      updatedBy: org.admin.id,
      ticketRefundPolicy: FIXTURE_REFUND_POLICY,
      ...data,
    },
  });
  await prisma.eventHostingConfirmation.create({
    data: { eventId: event.id, version: HOSTING_CONFIRMATION_VERSION, userId: org.admin.id, userEmail: 'fixture@test.invalid', role: 'TENANT_ADMIN' },
  });
  const dayIds: string[] = [];
  for (const [i, date] of ['2027-03-01', '2027-03-02'].entries()) {
    const day = await prisma.eventDay.create({
      data: { eventId: event.id, label: `Day ${i + 1}`, date: new Date(date), location: `Venue ${i + 1}`, address: `${i + 1} Test Road`, createdBy: org.admin.id, updatedBy: org.admin.id },
    });
    dayIds.push(day.id);
  }
  return { eventId: event.id, shareToken, dayIds };
};

export const ticketsUrl = (eventId: string) => `/api/events/${eventId}/tickets`;
export const salesUrl = (eventId: string) => `/api/events/${eventId}/ticket-sales`;
export const PAYOUT_URL = '/api/payments/subaccount';

export const VALID_TYPE = { name: 'General admission', priceCents: 20_000, quantity: 100 };

export const createType = (actor: Actor, eventId: string, body: Record<string, unknown> = {}) =>
  request(app).post(ticketsUrl(eventId)).set(headersFor(actor)).send({ ...VALID_TYPE, ...body });

export const updateType = (actor: Actor, eventId: string, id: string, body: Record<string, unknown>) =>
  request(app).put(`${ticketsUrl(eventId)}/${id}`).set(headersFor(actor)).send(body);

// A sale, simulated: Round B's sold count reads the type's own counter.
export const simulateSale = (ticketId: string, sold: number, held = 0) =>
  prisma.ticket.update({ where: { id: ticketId }, data: { soldCount: sold, heldCount: held } });

export const setSales = (actor: Actor, eventId: string, body: Record<string, unknown>) =>
  request(app).put(salesUrl(eventId)).set(headersFor(actor)).send(body);

export { prisma };
