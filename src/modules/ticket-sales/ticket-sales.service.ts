import { type PlatformRole, type TicketFeePayer } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { eventService } from '../event/event.service.js';
import { paymentAccountRepository } from '../payment-account/payment-account.repository.js';
import { resolveEventPlan } from '../subscription-tier-config/effective-plan.util.js';
import { paidTicketingRefusal } from '../subscription-tier-config/event-tier-enforcement.util.js';
import { eventTicketsSold } from '../ticket/ticket-sales-count.util.js';
import { ticketSalesCeilingRefusal } from '../guest/guest-ceiling.util.js';
import { guestRepository } from '../guest/guest.repository.js';
import { getTicketFeeConfig } from '../../shared/payments/payments.config.js';
import { MAX_TICKET_PRICE_CENTS } from '../ticket/ticket-validation.util.js';
import { coversFees, priceTicketOrder } from './ticket-fee-calculator.js';
import { resolveEventTicketCommissionBps } from './ticket-commission-rate.util.js';
import { priceBelowFeesError, typesBelowFees } from './ticket-fee-payer.util.js';
import { HAVE_SALES_MESSAGE, PUBLIC_ONLY_MESSAGE, TICKET_SALES_ERROR_CODES } from './ticket-sales-rules.util.js';
import { hasAcceptedCurrentTicketingTerms } from '../ticketing-terms/ticketing-terms.service.js';
import {
  HOSTING_CONFIRMATION_INTRO,
  HOSTING_CONFIRMATION_TEXT,
  HOSTING_CONFIRMATION_VERSION,
  REFUND_POLICY_MAX,
  REFUND_POLICY_MIN,
  TICKETING_TERMS_VERSION,
} from '../ticketing-terms/ticketing-terms.config.js';
import { ticketingControlsFor } from '../ticketing-control/ticketing-control.service.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';

// ─────────────────────────────────────────
//  THE PAID SWITCH (ticket sales Round A, 2026-11; STEERING "Ticket sales")
//
//  GET/PUT /api/events/:eventId/ticket-sales — event admins of the event
//  (tenant scoping and the assignment lock, through eventService), behind
//  `ticketing`. Switching ticket sales ON is what makes an event paid
//  (Event.ticketing PAID); nothing else does (ticket-sales-rules.util.ts).
//
//  On needs, checked in this order, each its own code:
//   - the event not cancelled or finished (409);
//   - a public event (422 TICKET_SALES_PUBLIC_ONLY);
//   - the event's plan allows it: paidTicketingEnabled on its effective plan
//     (403 TICKET_SALES_NOT_ON_PLAN, the plan's own wording);
//   - an active payout account (422 TICKET_SALES_PAYOUT_ACCOUNT_REQUIRED);
//   - at least one ACTIVE ticket type (422 TICKET_SALES_ACTIVE_TYPE_REQUIRED);
//   - every ACTIVE type has a quantity (422 TICKET_SALES_TYPE_QUANTITY_REQUIRED,
//     naming them; Ticket 9 Round A, D7): a type saved before quantities were
//     required would sell without limit. Resuming needs it too;
//   - registration approval off: buying a ticket is the approval (422
//     TICKET_SALES_REGISTRATION_APPROVAL_ON).
//  Ticket 9, Round B (what the lawyer requires; 2026-12-06-1529-ticket-9-round-b.md):
//   - not blocked by the super admin (403 TICKET_SALES_BLOCKED; checked
//     first, after the event's own state: ticketing-control.service.ts);
//   - the organisation accepted the current Ticketing Terms (422
//     TICKET_SALES_TERMS_REQUIRED; ticketing-terms.service.ts), checked
//     after the plan;
//   - a refund and cancellation policy (422 TICKET_SALES_REFUND_POLICY_REQUIRED)
//     and this event's hosting confirmation (422
//     TICKET_SALES_HOSTING_CONFIRMATION_REQUIRED), after registration
//     approval and before the ceiling.
//  EG-63 (docs/changelog/2026-12-29-1406-eg-63-who-pays-fees.md): with the
//  organiser paying the fees, every ACTIVE type's price must cover them (422
//  TICKET_SALES_PRICE_BELOW_FEES, after the quantities; resuming needs it
//  too).
//  None of these three (terms, refund policy, hosting) is needed to resume a pause: a new terms version
//  never stops an event already selling. A super admin's pause does stop
//  resuming (409 TICKET_SALES_SUSPENDED).
//  (The `ticketing` flag itself is the route's: off, a 404.)
//
//  While on: free registration is closed (registration-rules.util.ts), the
//  public page shows the ticket types (event-public.service.ts), no RSVP
//  check-in passes are issued (the ticket will be the pass:
//  check-in-pass-kinds.ts), and registration approval can't be switched on.
//
//  Off: allowed freely until a ticket is sold, refused after (409
//  TICKET_SALES_HAVE_SALES): pause instead (salesPaused).
//
//  The plan is checked ONLY when sales are switched on. Once paid, an event
//  keeps selling whatever happens to its organisation's plan (a downgrade,
//  a lapse to Free): event saves re-sending PAID pass, publishing doesn't
//  re-check it, resuming after a pause doesn't either (it still needs an
//  active payout account and an active ticket type), and Round B's checkout
//  must not re-check it.
// ─────────────────────────────────────────

export interface TicketSalesRequirements {
  publicEvent: boolean;
  planAllowsTicketSales: boolean;
  payoutAccountActive: boolean;
  activeTicketType: boolean;
  // Every type on sale (ACTIVE) has a quantity: one saved before quantities
  // were required would sell without limit (Ticket 9, Round A, D7).
  everyTypeHasQuantity: boolean;
  // EG-63: with the organiser paying the fees, every type on sale costs
  // enough to cover them. Always true when the guests pay.
  everyPriceCoversFees: boolean;
  registrationApprovalOff: boolean;
  // Its guests plus its ticket types' total quantity within the 5,000 guest
  // ceiling (Ticket 9, Round A, decision D1; guest-ceiling.util.ts).
  withinGuestCeiling: boolean;
  // Ticket 9, Round B: the organisation accepted the current Ticketing
  // Terms; the event has a refund and cancellation policy; the event's own
  // hosting confirmation was given.
  hasAcceptedTicketingTerms: boolean;
  hasRefundPolicy: boolean;
  hasHostingConfirmation: boolean;
}

export interface TicketSalesView {
  enabled: boolean;
  paused: boolean;
  ticketsSold: number;
  // Whether switching on would succeed now, and what is still missing.
  canEnable: boolean;
  requirements: TicketSalesRequirements;
  // fix/payments-go-live: when the plan doesn't allow ticket sales
  // (requirements.planAllowsTicketSales false), the refusal's own wording, so
  // the organiser sees it before pressing Start; otherwise null.
  planMessage: string | null;
  // Whether switching off is allowed (nothing sold).
  canDisable: boolean;
  // e-velope's ticket commission on this event now, in basis points (200 =
  // 2%): its plan's rate (Round A2), so the organiser sees it before sales
  // are switched on. Each order keeps the rate it was priced at.
  ticketCommissionBps: number;
  // EG-63: who pays the fees on orders started from now on. GUESTS: added on
  // top as a booking fee. ORGANISER: out of the organiser's payout.
  feePayer: TicketFeePayer;
  // Ticket 9, Round B. The event's refund and cancellation policy (shown to
  // buyers; each order keeps its own copy) and its limits.
  refundPolicy: { text: string | null; updatedAt: Date | null; minLength: number; maxLength: number };
  // The latest hosting confirmation, and the wording to confirm.
  hostingConfirmation: { confirmedAt: Date; userEmail: string; version: string } | null;
  hostingConfirmationText: { version: string; intro: string; text: string };
  // The Ticketing Terms version switching on needs (GET /api/ticketing-terms
  // has its text).
  ticketingTermsVersion: string;
  // The super admin's controls in force on the organisation: sales paused
  // (nothing sells, resuming refused), new paid sales blocked (switching on
  // refused).
  platformControls: { salesPaused: boolean; newPaidSalesBlocked: boolean };
}

type ScopedEvent = Awaited<ReturnType<typeof eventService.getScopedWithPass>>;

const payoutRequiredError = (): HttpError =>
  new HttpError(
    422,
    'Ticket sales need an active payout account. Add your bank details under payout settings first.',
    TICKET_SALES_ERROR_CODES.PAYOUT_ACCOUNT_REQUIRED
  );
const activeTypeRequiredError = (): HttpError =>
  new HttpError(422, 'Add a ticket type that is on sale (not hidden) first.', TICKET_SALES_ERROR_CODES.ACTIVE_TYPE_REQUIRED);
const typeQuantityRequiredError = (names: string[]): HttpError =>
  new HttpError(
    422,
    `Give every ticket type on sale a quantity first: ${names.map((n) => `'${n}'`).join(', ')} ${names.length === 1 ? 'has' : 'have'} none.`,
    TICKET_SALES_ERROR_CODES.TYPE_QUANTITY_REQUIRED,
    { ticketTypes: names }
  );

export const blockedError = (): HttpError =>
  new HttpError(
    403,
    "e-velope has blocked new paid events for your organisation, so ticket sales can't be switched on. Contact e-velope support.",
    TICKET_SALES_ERROR_CODES.BLOCKED
  );
export const suspendedError = (): HttpError =>
  new HttpError(
    409,
    "e-velope has paused your organisation's ticket sales, so they can't be resumed for now. Contact e-velope support.",
    TICKET_SALES_ERROR_CODES.SUSPENDED
  );

const latestHostingConfirmation = (eventId: string) =>
  prisma.eventHostingConfirmation.findFirst({ where: { eventId }, orderBy: { confirmedAt: 'desc' } });

const requirementsFor = async (
  event: ScopedEvent
): Promise<{
  requirements: TicketSalesRequirements;
  refusal: HttpError | null;
  planMessage: string | null;
  noQuantity: string[];
  belowFees: string[];
  ticketCommissionBps: number;
  controls: Awaited<ReturnType<typeof ticketingControlsFor>>;
  hosting: Awaited<ReturnType<typeof latestHostingConfirmation>>;
}> => {
  const tenant = await paymentAccountRepository.findStatusByTenantId(event.tenantId);
  if (!tenant) throw new HttpError(404, 'Event not found');
  const plan = await resolveEventPlan(tenant, event);
  const activeTypes = await prisma.ticket.findMany({
    where: { eventId: event.id, isArchived: false, status: 'ACTIVE' },
    select: { name: true, totalQuantity: true, priceCents: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  const noQuantity = activeTypes.filter((t) => t.totalQuantity === null).map((t) => t.name);
  const belowFees = event.ticketFeePayer === 'ORGANISER' ? typesBelowFees(activeTypes, plan.ticketCommissionBps) : [];
  const ceilingRefusal = await ticketSalesCeilingRefusal(event.id);
  const [termsAccepted, hosting, controls, policy] = await Promise.all([
    hasAcceptedCurrentTicketingTerms(event.tenantId),
    latestHostingConfirmation(event.id),
    ticketingControlsFor(event.tenantId),
    prisma.event.findUniqueOrThrow({ where: { id: event.id }, select: { ticketRefundPolicy: true } }),
  ]);

  const requirements: TicketSalesRequirements = {
    publicEvent: event.visibility === 'PUBLIC',
    planAllowsTicketSales: plan.values.paidTicketingEnabled,
    payoutAccountActive: tenant.paystackSubaccountStatus === 'ACTIVE' && tenant.paystackSubaccountCode !== null,
    activeTicketType: activeTypes.length > 0,
    everyTypeHasQuantity: noQuantity.length === 0,
    everyPriceCoversFees: belowFees.length === 0,
    registrationApprovalOff: event.registrationAutoApprove,
    withinGuestCeiling: ceilingRefusal === null,
    hasAcceptedTicketingTerms: termsAccepted,
    hasRefundPolicy: policy.ticketRefundPolicy !== null,
    hasHostingConfirmation: hosting !== null,
  };

  // The plan's refusal wording (display names: "The Free plan …"), the
  // same text a refused Start answers with.
  const planMessage = requirements.planAllowsTicketSales ? null : paidTicketingRefusal(plan, true);

  let refusal: HttpError | null = null;
  if (event.status === 'CANCELLED') {
    refusal = new HttpError(409, "This event has been cancelled, so it can't sell tickets.", TICKET_SALES_ERROR_CODES.EVENT_CANCELLED);
  } else if (event.status === 'COMPLETED') {
    refusal = new HttpError(409, "This event has already taken place, so it can't sell tickets.", TICKET_SALES_ERROR_CODES.EVENT_FINISHED);
  } else if (controls.effective.newPaidSalesBlocked) {
    refusal = blockedError();
  } else if (!requirements.publicEvent) {
    refusal = new HttpError(422, PUBLIC_ONLY_MESSAGE, TICKET_SALES_ERROR_CODES.PUBLIC_ONLY);
  } else if (!requirements.planAllowsTicketSales) {
    refusal = new HttpError(403, planMessage ?? paidTicketingRefusal(plan, true), TICKET_SALES_ERROR_CODES.PLAN);
  } else if (!requirements.hasAcceptedTicketingTerms) {
    refusal = new HttpError(
      422,
      "Your organisation's admin must accept the current Ticketing Terms before ticket sales can be switched on.",
      TICKET_SALES_ERROR_CODES.TERMS_REQUIRED,
      { version: TICKETING_TERMS_VERSION }
    );
  } else if (!requirements.payoutAccountActive) {
    refusal = payoutRequiredError();
  } else if (!requirements.activeTicketType) {
    refusal = activeTypeRequiredError();
  } else if (!requirements.everyTypeHasQuantity) {
    refusal = typeQuantityRequiredError(noQuantity);
  } else if (!requirements.everyPriceCoversFees) {
    refusal = priceBelowFeesError(belowFees);
  } else if (!requirements.registrationApprovalOff) {
    refusal = new HttpError(
      422,
      'Turn off registration approval first: on an event that sells tickets, buying a ticket is the approval.',
      TICKET_SALES_ERROR_CODES.APPROVAL_ON
    );
  } else if (!requirements.hasRefundPolicy) {
    refusal = new HttpError(
      422,
      'Add your refund and cancellation policy first: buyers see it before they pay.',
      TICKET_SALES_ERROR_CODES.REFUND_POLICY_REQUIRED
    );
  } else if (!requirements.hasHostingConfirmation) {
    refusal = new HttpError(
      422,
      "Confirm that you're allowed to host this event first.",
      TICKET_SALES_ERROR_CODES.HOSTING_CONFIRMATION_REQUIRED,
      { version: HOSTING_CONFIRMATION_VERSION }
    );
  } else if (ceilingRefusal) {
    refusal = ceilingRefusal;
  }
  return { requirements, refusal, planMessage, noQuantity, belowFees, ticketCommissionBps: plan.ticketCommissionBps, controls, hosting };
};

const viewOf = async (event: ScopedEvent): Promise<TicketSalesView> => {
  const [{ requirements, refusal, planMessage, ticketCommissionBps, controls, hosting }, ticketsSold, policy] = await Promise.all([
    requirementsFor(event),
    eventTicketsSold(event.id),
    prisma.event.findUniqueOrThrow({ where: { id: event.id }, select: { ticketRefundPolicy: true, ticketRefundPolicyUpdatedAt: true } }),
  ]);
  return {
    enabled: event.ticketing === 'PAID',
    paused: event.ticketing === 'PAID' && event.salesPaused,
    ticketsSold,
    canEnable: refusal === null,
    requirements,
    planMessage,
    canDisable: ticketsSold === 0,
    ticketCommissionBps,
    feePayer: event.ticketFeePayer,
    refundPolicy: { text: policy.ticketRefundPolicy, updatedAt: policy.ticketRefundPolicyUpdatedAt, minLength: REFUND_POLICY_MIN, maxLength: REFUND_POLICY_MAX },
    hostingConfirmation: hosting ? { confirmedAt: hosting.confirmedAt, userEmail: hosting.userEmail, version: hosting.version } : null,
    hostingConfirmationText: { version: HOSTING_CONFIRMATION_VERSION, intro: HOSTING_CONFIRMATION_INTRO, text: HOSTING_CONFIRMATION_TEXT },
    ticketingTermsVersion: TICKETING_TERMS_VERSION,
    platformControls: { salesPaused: controls.effective.salesPaused, newPaidSalesBlocked: controls.effective.newPaidSalesBlocked },
  };
};

const parseBody = (body: unknown): { enabled?: boolean; paused?: boolean } => {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'The request body must be an object.', TICKET_SALES_ERROR_CODES.INVALID);
  }
  const { enabled, paused } = body as { enabled?: unknown; paused?: unknown };
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.', TICKET_SALES_ERROR_CODES.INVALID);
  if (paused !== undefined && typeof paused !== 'boolean') throw new HttpError(400, 'paused must be true or false.', TICKET_SALES_ERROR_CODES.INVALID);
  if (enabled === undefined && paused === undefined) throw new HttpError(400, 'Send enabled, paused, or both.', TICKET_SALES_ERROR_CODES.INVALID);
  return { ...(enabled !== undefined && { enabled }), ...(paused !== undefined && { paused }) };
};

const FEE_PAYERS: readonly TicketFeePayer[] = ['GUESTS', 'ORGANISER'];

// One ticket at a price, under one option, as the organiser's preview shows it.
const previewOf = (unitPriceCents: number, feePayer: TicketFeePayer, commissionBps: number) => {
  const p = priceTicketOrder({ unitPriceCents, quantity: 1, feePayer }, getTicketFeeConfig(commissionBps));
  return {
    guestPaysCents: p.totalCents,
    bookingFeeCents: p.bookingFeeCents,
    commissionCents: p.commissionCents,
    platformFixedFeeCents: p.platformFixedFeeCents,
    processingFeeCents: p.processingFeeCents,
    feesDeductedCents: p.feesDeductedCents,
    organiserNetCents: p.organiserNetCents,
    coversFees: coversFees(p),
  };
};

export const ticketSalesService = {
  get: async (eventId: string, role: PlatformRole, tenantId: string | null): Promise<TicketSalesView> =>
    viewOf(await eventService.getScopedWithPass(eventId, role, tenantId)),

  // { enabled?: boolean, paused?: boolean }
  update: async (eventId: string, userId: string, role: PlatformRole, tenantId: string | null, body: unknown): Promise<TicketSalesView> => {
    const change = parseBody(body);
    const event = await eventService.getScopedWithPass(eventId, role, tenantId);
    const enabledAfter = change.enabled ?? event.ticketing === 'PAID';

    if (change.enabled === true && event.ticketing !== 'PAID') {
      const { refusal } = await requirementsFor(event);
      if (refusal) throw refusal;
    }
    if (change.enabled === false && event.ticketing === 'PAID' && (await eventTicketsSold(eventId)) > 0) {
      throw new HttpError(409, HAVE_SALES_MESSAGE, TICKET_SALES_ERROR_CODES.HAVE_SALES);
    }
    if (change.paused !== undefined && !enabledAfter) {
      throw new HttpError(422, "Ticket sales aren't switched on, so there is nothing to pause.", TICKET_SALES_ERROR_CODES.NOT_ENABLED);
    }
    // Resuming paused sales: never the plan (the event became paid while the
    // plan allowed it; a downgrade since doesn't stop it selling), but sales
    // still need somewhere to land and something to sell.
    if (change.paused === false && event.ticketing === 'PAID' && event.salesPaused && change.enabled !== false) {
      const { requirements, noQuantity, belowFees, controls } = await requirementsFor(event);
      // The super admin's pause holds every event of the organisation.
      if (controls.effective.salesPaused) throw suspendedError();
      if (!requirements.payoutAccountActive) throw payoutRequiredError();
      if (!requirements.activeTicketType) throw activeTypeRequiredError();
      if (!requirements.everyTypeHasQuantity) throw typeQuantityRequiredError(noQuantity);
      if (!requirements.everyPriceCoversFees) throw priceBelowFeesError(belowFees);
    }

    await prisma.event.update({
      where: { id: eventId },
      data: {
        ticketing: enabledAfter ? 'PAID' : 'FREE',
        // Switched on: selling, unless this request also pauses. Off: nothing
        // left to pause.
        salesPaused: enabledAfter ? (change.paused ?? (change.enabled === true && event.ticketing !== 'PAID' ? false : event.salesPaused)) : false,
        updatedBy: userId,
      },
    });
    return viewOf(await eventService.getScopedWithPass(eventId, role, tenantId));
  },

  // POST …/hosting-confirmation { confirmed: true, version }: this event's
  // confirmation that the organiser may host it (Ticket 9, Round B). Any of
  // the event's admins (whoever may switch sales on); append-only, so
  // confirming again adds a row and the latest is shown.
  confirmHosting: async (eventId: string, user: Caller, body: unknown, ipAddress: string | null): Promise<TicketSalesView> => {
    const event = await eventService.getScopedWithPass(eventId, user.role, user.tenantId);
    const { confirmed, version } = (body && typeof body === 'object' ? body : {}) as { confirmed?: unknown; version?: unknown };
    if (confirmed !== true) throw new HttpError(422, 'Tick the confirmation to continue.', TICKET_SALES_ERROR_CODES.HOSTING_CONFIRMATION_REQUIRED);
    if (version !== HOSTING_CONFIRMATION_VERSION) {
      throw new HttpError(
        409,
        'The confirmation wording has changed since this page loaded. Reload the page to read it.',
        TICKET_SALES_ERROR_CODES.HOSTING_CONFIRMATION_VERSION_MISMATCH
      );
    }
    await prisma.eventHostingConfirmation.create({
      data: { eventId, version: HOSTING_CONFIRMATION_VERSION, userId: user.id, userEmail: user.email, role: user.role, ipAddress },
    });
    await adminAuditService
      .record({ actorUserId: user.id, tenantId: event.tenantId, action: ADMIN_AUDIT_ACTIONS.EVENT_HOSTING_CONFIRMED, details: { eventId, version: HOSTING_CONFIRMATION_VERSION, ipAddress } })
      .catch((err: unknown) => console.error(`[ticket-sales] audit entry for the hosting confirmation of ${eventId} not written:`, err));
    return viewOf(await eventService.getScopedWithPass(eventId, user.role, user.tenantId));
  },

  // PUT …/fee-payer { feePayer: 'GUESTS' | 'ORGANISER' } (EG-63): who pays
  // the fees on orders started from now on; an order already started (its
  // retries too) keeps its own (TicketOrder.feePayer). Under the event's row
  // lock, with the audit entry in the same transaction: a dispute over a
  // payout needs to know who changed it and when.
  setFeePayer: async (eventId: string, user: Caller, body: unknown): Promise<TicketSalesView> => {
    const event = await eventService.getScopedWithPass(eventId, user.role, user.tenantId);
    const feePayer = (body && typeof body === 'object' ? (body as { feePayer?: unknown }).feePayer : undefined) as TicketFeePayer;
    if (!FEE_PAYERS.includes(feePayer)) {
      throw new HttpError(422, 'Choose who pays the fees: your guests, or you.', TICKET_SALES_ERROR_CODES.FEE_PAYER_INVALID, { allowed: FEE_PAYERS });
    }
    const ticketCommissionBps = await resolveEventTicketCommissionBps(event);
    await guestRepository.withEventGuestLock(eventId, async (tx) => {
      const before = await tx.event.findUniqueOrThrow({ where: { id: eventId }, select: { ticketFeePayer: true, ticketing: true } });
      if (before.ticketFeePayer === feePayer) return;
      // Already selling: what is on sale must cover the fees at once. Not
      // selling yet: checked when sales are switched on.
      if (feePayer === 'ORGANISER' && before.ticketing === 'PAID') {
        const types = await tx.ticket.findMany({ where: { eventId, isArchived: false, status: 'ACTIVE' }, select: { name: true, priceCents: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
        const below = typesBelowFees(types, ticketCommissionBps);
        if (below.length > 0) throw priceBelowFeesError(below);
      }
      await tx.event.update({ where: { id: eventId }, data: { ticketFeePayer: feePayer, updatedBy: user.id } });
      await adminAuditService.record(
        {
          actorUserId: user.id,
          tenantId: event.tenantId,
          action: ADMIN_AUDIT_ACTIONS.TICKET_FEE_PAYER_CHANGED,
          details: { eventId, from: before.ticketFeePayer, to: feePayer, salesOn: before.ticketing === 'PAID' },
        },
        tx
      );
    });
    return viewOf(await eventService.getScopedWithPass(eventId, user.role, user.tenantId));
  },

  // GET …/price-preview?priceCents= (EG-63): one ticket at that price under
  // each option, at the event's commission now, from the checkout's own
  // calculator. The processing fee is the local card rate; when the organiser
  // pays, another payment method changes the real net a little.
  pricePreview: async (eventId: string, role: PlatformRole, tenantId: string | null, rawPrice: unknown) => {
    const event = await eventService.getScopedWithPass(eventId, role, tenantId);
    const priceCents = typeof rawPrice === 'string' && /^\d{1,9}$/.test(rawPrice) ? Number(rawPrice) : 0;
    if (priceCents < 1 || priceCents > MAX_TICKET_PRICE_CENTS) {
      throw new HttpError(422, 'Send priceCents: a whole number of cents, up to R100,000.', TICKET_SALES_ERROR_CODES.PREVIEW_PRICE_INVALID, { max: MAX_TICKET_PRICE_CENTS });
    }
    const commissionBps = await resolveEventTicketCommissionBps(event);
    return {
      priceCents,
      currency: 'ZAR',
      ticketCommissionBps: commissionBps,
      feePayer: event.ticketFeePayer,
      options: { GUESTS: previewOf(priceCents, 'GUESTS', commissionBps), ORGANISER: previewOf(priceCents, 'ORGANISER', commissionBps) },
    };
  },

  // PUT …/refund-policy { text }: the event's refund and cancellation
  // policy, 30 to 2,000 characters (Ticket 9, Round B). Allowed while sales
  // run; every change is audited, and orders already placed keep the text
  // they were sold under (TicketOrder.refundPolicyText).
  setRefundPolicy: async (eventId: string, user: Caller, body: unknown): Promise<TicketSalesView> => {
    const event = await eventService.getScopedWithPass(eventId, user.role, user.tenantId);
    const raw = (body && typeof body === 'object' ? (body as { text?: unknown }).text : undefined);
    // Line breaks kept, Windows ones made plain.
    const text = typeof raw === 'string' ? raw.trim().replace(/\r\n/g, '\n') : '';
    if (text.length < REFUND_POLICY_MIN || text.length > REFUND_POLICY_MAX) {
      throw new HttpError(
        422,
        `Your refund and cancellation policy must be ${REFUND_POLICY_MIN} to ${REFUND_POLICY_MAX.toLocaleString('en-ZA')} characters.`,
        TICKET_SALES_ERROR_CODES.REFUND_POLICY_INVALID,
        { minLength: REFUND_POLICY_MIN, maxLength: REFUND_POLICY_MAX, length: text.length }
      );
    }
    const before = await prisma.event.findUniqueOrThrow({ where: { id: eventId }, select: { ticketRefundPolicy: true } });
    if (before.ticketRefundPolicy !== text) {
      await prisma.event.update({ where: { id: eventId }, data: { ticketRefundPolicy: text, ticketRefundPolicyUpdatedAt: new Date(), updatedBy: user.id } });
      await adminAuditService
        .record({
          actorUserId: user.id,
          tenantId: event.tenantId,
          action: ADMIN_AUDIT_ACTIONS.TICKET_REFUND_POLICY_CHANGED,
          details: { eventId, from: before.ticketRefundPolicy, to: text, salesOn: event.ticketing === 'PAID' },
        })
        .catch((err: unknown) => console.error(`[ticket-sales] audit entry for the refund policy of ${eventId} not written:`, err));
    }
    return viewOf(await eventService.getScopedWithPass(eventId, user.role, user.tenantId));
  },
};

type Caller = { id: string; email: string; role: PlatformRole; tenantId: string | null };
