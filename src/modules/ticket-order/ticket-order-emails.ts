import prisma from '../../shared/prisma/prisma.client.js';
import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, sendEmail, sendEmailAttempt, type EmailAttemptResult } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { formatGuestDate, formatGuestTime } from '../../shared/utils/guest-date.util.js';
import { buildOrderToken } from '../check-in-pass/check-in-pass-token.util.js';
import { paymentAccountRepository } from '../payment-account/payment-account.repository.js';
import { buildPaymentAlertEmail } from '../payment-alert/payment-alert.service.js';
import { ticketOrderRepository, type OrderRow } from './ticket-order.repository.js';
import { admittedDaysOf, namedTicket, isRefundDue, orderHasTickets, ticketLabel, ticketPayloadOf } from './ticket-order-view.js';
import { buyerGuestService } from './buyer-guest.service.js';
import { isDuplicateRefundDue } from './duplicate-payment.util.js';
import { organiserEmailOf } from '../user/organiser-email.util.js';
import { ACTIVE_TENANT_ADMIN } from './ticket-order-job.repository.js';
import { buildInviteRsvpLink } from '../invite/invite-message.util.js';
import { buildTicketsPdf } from './ticket-pdf.util.js';
import { refundPolicyLink } from './policy-ref.util.js';
import { TICKET_NOTICE_LINK, ticketNotice } from '../ticketing-terms/ticketing-terms.config.js';


// The seller of record: the order's own copy, else the organisation's name
// now (an order from before Round B).
export const sellerNameOf = async (order: { sellerName: string | null; tenantId: string }): Promise<string> =>
  order.sellerName ?? (await prisma.tenant.findUnique({ where: { id: order.tenantId }, select: { name: true } }))?.name ?? 'the organiser';

// ─────────────────────────────────────────
//  TICKET ORDER EMAILS (ticket sales Round B)
//
//  To the buyer: their tickets once the order is confirmed (one email, a PDF
//  with a page per ticket, a link to the order with its token in the
//  fragment), and a cancellation notice. To the organisation's Tenant
//  Admins: a refund, a chargeback. To all three: a payment to be refunded
//  because its tickets were gone. The tickets and those emails are prepared here and sent by the queue (ticket-order-job.worker.ts, EG-80);
//  the rest go after the database work has committed and never fail it. Never the order token in a log, never a QR payload.
// ─────────────────────────────────────────

const loadEvent = (eventId: string) =>
  prisma.event.findUniqueOrThrow({
    where: { id: eventId },
    select: { id: true, name: true, hostName: true, tenantId: true, createdByUserId: true, eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } } },
  });

type EventRow = Awaited<ReturnType<typeof loadEvent>>;

const fromHeader = (event: EventRow): string => formatFromHeader(event.hostName ?? event.name, eventSenderAddress());

const whenText = (d: { date: Date; startTime: Date | null; endTime: Date | null }): string => {
  const start = d.startTime ? formatGuestTime(d.startTime) : null;
  const end = d.endTime ? formatGuestTime(d.endTime) : null;
  const time = start && end ? `${start} to ${end}` : start;
  return time ? `${formatGuestDate(d.date)} · ${time}` : formatGuestDate(d.date);
};

// The order link: the token in the fragment, which no server ever receives.
export const orderLink = (orderId: string): string => frontendUrl(`/tickets/order#token=${buildOrderToken(orderId)}`);

const organisationAdmins = async (tenantId: string): Promise<string[]> => paymentAccountRepository.findTenantAdminEmails(tenantId);

const sendQuietly = async (label: string, email: Parameters<typeof sendEmail>[0]): Promise<boolean> => {
  try {
    const result = await sendEmail(email);
    if (!result.ok) console.error(`[ticket-order] email "${label}" not sent: ${result.reason}`);
    return result.ok;
  } catch (err) {
    console.error(`[ticket-order] email "${label}" not sent:`, err instanceof Error ? err.message : err);
    return false;
  }
};

// To the organisation's admins.
interface OrganisationEmail { subject: string; title: string; lines: string[]; facts: string[] }
const organisationFrom = (): string => formatFromHeader('e-velope ticket sales', eventSenderAddress());
const organisationEmail = (event: EventRow, input: OrganisationEmail) => ({
  subject: input.subject,
  ...renderEmail({
    subject: input.subject,
    preheader: input.lines[0] ?? input.title,
    blocks: [
      { kind: 'eyebrow', text: 'Ticket sales' },
      { kind: 'title', text: input.title },
      ...input.lines.map((line) => ({ kind: 'paragraph' as const, text: line })),
      { kind: 'details', groups: [{ heading: null, lines: input.facts }] },
      { kind: 'button', label: 'Open ticket sales', href: frontendUrl(`/events/${event.id}/tickets`) },
    ],
    reason: "You received this because you're an admin of an organisation that sells tickets with e-velope.",
  }),
});
const notifyOrganisation = async (event: EventRow, input: OrganisationEmail): Promise<void> => {
  const { html, text } = organisationEmail(event, input);
  for (const to of await organisationAdmins(event.tenantId)) {
    await sendQuietly(input.subject, { to, from: organisationFrom(), subject: input.subject, html, text });
  }
};

const ticketsFor = (order: OrderRow, event: EventRow) =>
  order.tickets.map((t) => {
    const item = order.items.find((i) => i.id === t.orderItemId)!;
    const days = admittedDaysOf(item, event.eventDays);
    return {
      ticket: t,
      item,
      days,
      payload: ticketPayloadOf(t, days),
      label: ticketLabel(t.indexInOrder, order.tickets.length),
      name: namedTicket(order.buyerName, t.indexInOrder, order.tickets.length),
    };
  });

// An email the queue sends in its turn, and what to record once it went.
// A job's Resend key is one per order, kind and recipient.
export interface PreparedEmail {
  send: () => Promise<EmailAttemptResult>;
  sent?: () => Promise<unknown>;
}

const pdfInputOf = async (order: OrderRow, event: EventRow, tickets: ReturnType<typeof ticketsFor>) => ({
  eventName: event.name,
  hostName: event.hostName,
  buyerName: order.buyerName,
  sellerName: await sellerNameOf(order),
  policyUrl: order.policyRef ? refundPolicyLink(order.policyRef) : null,
  tickets: tickets.map((t) => ({
    number: t.ticket.number,
    typeName: t.item.typeName,
    label: t.label,
    payload: t.payload,
    days: t.days.map((d) => ({
      label: d.label,
      date: d.date,
      startTime: d.startTime,
      endTime: d.endTime,
      online: d.locationType === 'ONLINE',
      location: d.location,
      address: d.address,
    })),
  })),
});

// What the buyer and the organiser are both told about a payment to refund.
const refundFactsOf = async (order: OrderRow) => {
  const event = await loadEvent(order.eventId);
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: order.tenantId }, select: { email: true } });
  return {
    order,
    event,
    amount: `R${(order.totalCents / 100).toFixed(2)}`,
    organiser: await sellerNameOf(order),
    contact: (await organiserEmailOf(event)) ?? tenant.email,
    facts: [`Order reference: ${order.id}`, ...order.items.map((i) => `${i.quantity} × ${i.typeName}`)],
  };
};

// An order paid after its tickets sold out, still to be refunded: null once
// it has been, or when it is under review for anything else.
const loadSoldOut = async (orderId: string) => {
  const order = await ticketOrderRepository.findById(orderId);
  return order && isRefundDue(order) ? refundFactsOf(order) : null;
};

// The same for the second payment of an order paid twice.
const loadPaidTwice = async (orderId: string, paymentId: string) => {
  const order = await ticketOrderRepository.findById(orderId);
  const payment = order?.payments.find((p) => p.id === paymentId);
  if (!order || !payment || !isDuplicateRefundDue(payment)) return null;
  return { ...(await refundFactsOf(order)), payment, hasTickets: order.tickets.some((t) => t.status === 'VALID') };
};

const validTickets = (order: OrderRow, event: EventRow) => ticketsFor(order, event).filter((t) => t.ticket.status === 'VALID');

// The order's tickets as they are now, for the buyer to download: a voided
// ticket is never in it.
export const ticketsPdfFor = async (order: OrderRow): Promise<Buffer> => {
  const event = await loadEvent(order.eventId);
  return buildTicketsPdf(await pdfInputOf(order, event, validTickets(order, event)));
};

export const ticketOrderEmails = {
  // The buyer's tickets, once per order. Null: nothing to send any more
  // (already sent, or every ticket voided before its turn came). Building
  // the PDF is what makes it downloadable, whatever happens to the email.
  prepareConfirmation: async (orderId: string): Promise<PreparedEmail | null> => {
    const order = await ticketOrderRepository.findById(orderId);
    if (!order || order.confirmationEmailSentAt || !orderHasTickets(order)) return null;
    const event = await loadEvent(order.eventId);
    const tickets = validTickets(order, event);
    if (tickets.length === 0) return null;
    const admitted = event.eventDays.filter((d) => tickets.some((t) => t.days.some((a) => a.id === d.id)));
    const portalToken = await buyerGuestService.portalTokenForOrder(order.id);
    const pdfInput = await pdfInputOf(order, event, tickets);
    const { sellerName, policyUrl } = pdfInput;
    const pdf = await buildTicketsPdf(pdfInput);
    if (!order.ticketsPdfReadyAt) await ticketOrderRepository.markPdfReady(orderId);
    const subject = `Your tickets for ${event.name}`;
    const { html, text } = renderEmail({
      subject,
      preheader: `${tickets.length} ${tickets.length === 1 ? 'ticket' : 'tickets'}, attached as a PDF.`,
      blocks: [
        { kind: 'eyebrow', text: 'Your tickets' },
        { kind: 'title', text: event.name },
        {
          kind: 'paragraph',
          text: `Thanks, ${order.buyerName}. Your ${tickets.length === 1 ? 'ticket is' : `${tickets.length} tickets are`} attached as a PDF, one page each with its own code. Forward a ticket to whoever will use it: each code admits one person.`,
        },
        {
          kind: 'details',
          groups: admitted.map((d) => ({
            heading: admitted.length > 1 ? d.label : null,
            lines: [
              whenText(d),
              ...(d.locationType === 'ONLINE' ? ['Online', d.onlineUrl ?? ''] : [d.location ?? '', d.address ?? '']),
            ].filter((l) => l),
          })),
        },
        { kind: 'details', groups: [{ heading: 'Tickets', lines: tickets.map((t) => `${t.ticket.number} · ${t.item.typeName} · ${t.name}`) }] },
        // The seller of record (Ticket 9, Round B): the organiser sells,
        // e-velope provides the ticketing; the policy the order was sold
        // under is one link away.
        { kind: 'paragraph', text: ticketNotice(sellerName) },
        // The buyer is a guest of the event (Ticket 9, Round A): their
        // guest page has the event, its programme, announcements, the
        // Memory Hub and their tickets. One button, to it; the order page
        // stays, for the receipt, as a plain link below (D9). Without a
        // guest page (not expected), the order page is the button.
        ...(portalToken
          ? [
              { kind: 'paragraph' as const, text: 'Your guest page has the event details, the programme, any updates from the organiser, and your tickets.' },
              { kind: 'button' as const, label: 'Open your guest page', href: buildInviteRsvpLink(portalToken) },
              { kind: 'link' as const, label: 'View your order', href: orderLink(order.id) },
            ]
          : [{ kind: 'button' as const, label: 'View your order', href: orderLink(order.id) }]),
        ...(policyUrl ? [{ kind: 'link' as const, label: TICKET_NOTICE_LINK, href: policyUrl }] : []),
      ],
      reason: 'You received this because you bought tickets with this email address.',
    });
    return {
      send: () =>
        sendEmailAttempt(
          {
            to: order.buyerEmail,
            from: fromHeader(event),
            subject,
            html,
            text,
            attachments: [{ filename: 'tickets.pdf', contentType: 'application/pdf', content: pdf }],
          },
          `ticket-order/${order.id}`
        ),
      sent: () => ticketOrderRepository.markConfirmationEmailSent(orderId),
    };
  },

  // To the admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC): the buyer
  // paid and has no tickets. Retried until it goes, never only logged.
  prepareSoldOutRefundAlert: async (orderId: string): Promise<PreparedEmail | null> => {
    const soldOut = await loadSoldOut(orderId);
    if (!soldOut) return null;
    const { order, event, amount, organiser, contact } = soldOut;
    const email = buildPaymentAlertEmail({
      kind: 'REFUND',
      subject: 'Refund needed: a ticket order was paid after its tickets sold out',
      lines: [
        'The buyer paid after their 30-minute hold had run out, and the tickets had sold out meanwhile. No tickets were issued.',
        `The refund is ${organiser}'s to pay (Ticketing Terms 6.1). They and the buyer are being emailed to say so.`,
        "Don't refund it from Paystack's dashboard as well, or the buyer is paid back twice.",
      ],
      facts: [
        `Reference: ${order.paidReference ?? 'none'}`,
        `Amount: ${amount}`,
        `Order: ${order.id}`,
        `Event: ${event.name} (${event.id})`,
        `Organiser: ${organiser}, ${contact}`,
        ...order.items.map((i) => `${i.quantity} × ${i.typeName}`),
      ],
    });
    return {
      send: () => (email ? sendEmailAttempt(email, `ticket-refund-alert/${order.id}`) : Promise.resolve({ ok: false, reason: 'ADMIN_EMAIL is not set', retryable: true })),
    };
  },

  // To the buyer: paid, no tickets, and who refunds them. Replies reach the
  // organiser.
  prepareSoldOutBuyer: async (orderId: string): Promise<PreparedEmail | null> => {
    const soldOut = await loadSoldOut(orderId);
    if (!soldOut) return null;
    const { order, event, amount, organiser, contact, facts } = soldOut;
    const subject = `Your payment for ${event.name} will be refunded`;
    const { html, text } = renderEmail({
      subject,
      preheader: 'The last tickets sold before your payment came through.',
      blocks: [
        { kind: 'eyebrow', text: 'No tickets issued' },
        { kind: 'title', text: event.name },
        {
          kind: 'paragraph',
          text: `Your payment of ${amount} for ${event.name} came through after the last tickets sold, so no tickets were issued. ${organiser} will refund you under their refund policy. Contact them at ${contact}.`,
        },
        { kind: 'details', groups: [{ heading: null, lines: facts }] },
        { kind: 'button', label: 'View your order', href: orderLink(order.id) },
        ...(order.policyRef ? [{ kind: 'link' as const, label: TICKET_NOTICE_LINK, href: refundPolicyLink(order.policyRef) }] : []),
      ],
      reason: 'You received this because you paid for tickets with this email address.',
    });
    return {
      send: () => sendEmailAttempt({ to: order.buyerEmail, from: fromHeader(event), replyTo: contact, subject, html, text }, `ticket-sold-out-buyer/${order.id}`),
    };
  },

  // To one of the organisation's Tenant Admins, while they still are one.
  prepareSoldOutOrganiser: async (orderId: string, userId: string): Promise<PreparedEmail | null> => {
    const soldOut = await loadSoldOut(orderId);
    if (!soldOut) return null;
    const { order, event, amount, contact, facts } = soldOut;
    const admin = await prisma.user.findFirst({ where: { id: userId, tenantId: order.tenantId, ...ACTIVE_TENANT_ADMIN }, select: { email: true } });
    if (!admin) return null;
    const { subject, html, text } = organisationEmail(event, {
      subject: `Refund due to a buyer for ${event.name}`,
      title: 'A buyer paid after the last tickets sold',
      lines: [
        `${order.buyerName}'s payment of ${amount} for ${event.name} came through after the last tickets sold, so no tickets were issued.`,
        'Please refund them under your refund policy. Refunds are yours to pay, directly to the buyer (Ticketing Terms 6.1): e-velope does not pay them for you.',
        `We've told the buyer you'll refund them, and to contact you at ${contact}.`,
        "Once you've paid it, mark the order as refunded in your ticket sales, with the date and a note such as the EFT reference. The buyer's order page then says so.",
      ],
      facts: [`Buyer: ${order.buyerName}, ${order.buyerEmail}`, ...facts, `Payment reference: ${order.paidReference ?? 'none'}`],
    });
    return {
      send: () => sendEmailAttempt({ to: admin.email, from: organisationFrom(), subject, html, text }, `ticket-sold-out-organiser/${order.id}/${userId}`),
    };
  },

  // An order paid twice (EG-80, Round 3): the same three, about the second
  // payment only.
  preparePaidTwiceRefundAlert: async (orderId: string, paymentId: string): Promise<PreparedEmail | null> => {
    const twice = await loadPaidTwice(orderId, paymentId);
    if (!twice) return null;
    const { order, event, amount, organiser, contact, payment } = twice;
    const email = buildPaymentAlertEmail({
      kind: 'DUPLICATE_PAYMENT',
      subject: 'Refund needed: a ticket order was paid for twice',
      lines: [
        'The buyer paid for the same order a second time. The second payment issued no tickets; the order and its tickets are as they were.',
        `Paystack paid it to ${organiser}, so the refund is theirs to pay (Ticketing Terms 6.1). They and the buyer are being emailed to say so.`,
        "Don't refund it from Paystack's dashboard as well, or the buyer is paid back twice.",
      ],
      facts: [
        `Reference: ${payment.reference}`,
        `Duplicates: ${order.paidReference ?? 'none'}`,
        `Amount: ${amount}`,
        `Order: ${order.id}`,
        `Event: ${event.name} (${event.id})`,
        `Organiser: ${organiser}, ${contact}`,
      ],
    });
    return {
      send: () => (email ? sendEmailAttempt(email, `ticket-paid-twice-alert/${paymentId}`) : Promise.resolve({ ok: false, reason: 'ADMIN_EMAIL is not set', retryable: true })),
    };
  },

  preparePaidTwiceBuyer: async (orderId: string, paymentId: string): Promise<PreparedEmail | null> => {
    const twice = await loadPaidTwice(orderId, paymentId);
    if (!twice) return null;
    const { order, event, amount, organiser, contact, facts, payment, hasTickets } = twice;
    const subject = `You paid twice for ${event.name}: your second payment will be refunded`;
    const { html, text } = renderEmail({
      subject,
      preheader: `Your second payment of ${amount} will be refunded.`,
      blocks: [
        { kind: 'eyebrow', text: 'Paid twice' },
        { kind: 'title', text: event.name },
        {
          kind: 'paragraph',
          text: `We received two payments for the same order. ${hasTickets ? 'Your tickets are paid for by the first and stay valid. ' : ''}The second, of ${amount}, bought nothing extra, and ${organiser} will refund it. Contact them at ${contact}.`,
        },
        { kind: 'details', groups: [{ heading: null, lines: [...facts, `Second payment: ${payment.reference}`] }] },
        { kind: 'button', label: 'View your order', href: orderLink(order.id) },
      ],
      reason: 'You received this because you paid for tickets with this email address.',
    });
    return {
      send: () => sendEmailAttempt({ to: order.buyerEmail, from: fromHeader(event), replyTo: contact, subject, html, text }, `ticket-paid-twice-buyer/${paymentId}`),
    };
  },

  preparePaidTwiceOrganiser: async (orderId: string, paymentId: string, userId: string): Promise<PreparedEmail | null> => {
    const twice = await loadPaidTwice(orderId, paymentId);
    if (!twice) return null;
    const { order, event, amount, contact, facts, payment } = twice;
    const admin = await prisma.user.findFirst({ where: { id: userId, tenantId: order.tenantId, ...ACTIVE_TENANT_ADMIN }, select: { email: true } });
    if (!admin) return null;
    const { subject, html, text } = organisationEmail(event, {
      subject: `Refund due to a buyer who paid twice for ${event.name}`,
      title: 'A buyer paid twice for one order',
      lines: [
        `${order.buyerName} paid ${amount} for the same order a second time. The second payment issued no tickets, but it is paid out to you like any other.`,
        'Please refund the second payment. Refunds are yours to pay, directly to the buyer (Ticketing Terms 6.1): e-velope does not pay them for you. The order itself, and its tickets, stay as they are.',
        `We've told the buyer you'll refund them, and to contact you at ${contact}.`,
        "Once you've paid it, mark the second payment as refunded in your ticket sales, with the date and a note such as the EFT reference. The buyer's order page then says so.",
      ],
      facts: [`Buyer: ${order.buyerName}, ${order.buyerEmail}`, ...facts, `Second payment's reference: ${payment.reference}`],
    });
    return {
      send: () => sendEmailAttempt({ to: admin.email, from: organisationFrom(), subject, html, text }, `ticket-paid-twice-organiser/${paymentId}/${userId}`),
    };
  },

  // The organiser cancelled some of the buyer's tickets: which, and why, and
  // that the organiser handles any refund.
  // With refund (Ticket 9, Round B: reason code REFUNDED), the buyer is
  // told the organiser recorded a refund, and its amount when given.
  cancelled: async (orderId: string, ticketIds: string[], reason: string, refund: { amountCents: number | null } | null = null): Promise<boolean> => {
    const order = (await ticketOrderRepository.findById(orderId))!;
    const event = await loadEvent(order.eventId);
    const cancelled = ticketsFor(order, event).filter((t) => ticketIds.includes(t.ticket.id));
    const subject = `${cancelled.length === 1 ? 'A ticket' : 'Tickets'} for ${event.name} cancelled`;
    const { html, text } = renderEmail({
      subject,
      preheader: 'The organiser cancelled these tickets.',
      blocks: [
        { kind: 'eyebrow', text: 'Tickets cancelled' },
        { kind: 'title', text: event.name },
        { kind: 'paragraph', text: `The organiser cancelled ${cancelled.length === 1 ? 'this ticket' : 'these tickets'}, so ${cancelled.length === 1 ? 'its code no longer works' : 'their codes no longer work'}:` },
        { kind: 'details', groups: [{ heading: null, lines: cancelled.map((t) => `${t.ticket.number} · ${t.item.typeName} · ${t.label}`) }] },
        { kind: 'message', text: reason },
        refund
          ? {
              kind: 'paragraph' as const,
              text: `The organiser has recorded a refund${refund.amountCents !== null ? ` of R${(refund.amountCents / 100).toFixed(2)}` : ''} for ${cancelled.length === 1 ? 'this ticket' : 'these tickets'}. Contact them with any question about it. e-velope does not refund tickets.`,
            }
          : { kind: 'paragraph' as const, text: 'Any refund is handled by the organiser: contact them about it. e-velope does not refund tickets.' },
      ],
      reason: 'You received this because you bought tickets with this email address.',
    });
    return sendQuietly(subject, { to: order.buyerEmail, from: fromHeader(event), subject, html, text });
  },

  // A refund or a chargeback on an order: the organisation is told what
  // happened to the tickets.
  organisationNotice: async (orderId: string, kind: 'REFUNDED_FULL' | 'REFUNDED_PARTIAL' | 'DISPUTE_OPENED' | 'DISPUTE_LOST' | 'DISPUTE_WON'): Promise<void> => {
    const order = (await ticketOrderRepository.findById(orderId))!;
    const event = await loadEvent(order.eventId);
    const facts = [`Buyer: ${order.buyerName}`, ...order.items.map((i) => `${i.quantity} × ${i.typeName}`), ...order.tickets.map((t) => `${t.number}: ${t.status.toLowerCase()}`)];
    const copy: Record<typeof kind, { subject: string; title: string; lines: string[] }> = {
      REFUNDED_FULL: {
        subject: `Tickets refunded for ${event.name}`,
        title: 'An order was refunded in full',
        lines: ['The payment was refunded through our payment provider, so its tickets were cancelled and their places freed.'],
      },
      REFUNDED_PARTIAL: {
        subject: `Part of a ticket order refunded for ${event.name}`,
        title: 'Part of an order was refunded',
        lines: ["Part of the payment was refunded. No tickets were cancelled automatically: e-velope's team will cancel the right ones."],
      },
      DISPUTE_OPENED: {
        subject: `A chargeback on a ticket order for ${event.name}`,
        title: "A buyer's bank disputed a ticket payment",
        lines: [
          'The tickets stay valid for now. Under the Terms of Service you are responsible for responding to a chargeback on your tickets.',
          "e-velope's team will contact you for the proof needed.",
        ],
      },
      DISPUTE_LOST: {
        subject: `A chargeback was lost on a ticket order for ${event.name}`,
        title: 'A chargeback was lost',
        lines: ["The buyer's bank decided against the payment, so its tickets were cancelled and their places freed."],
      },
      DISPUTE_WON: {
        subject: `A chargeback was won on a ticket order for ${event.name}`,
        title: 'A chargeback was won',
        lines: ['The bank decided in your favour. The tickets stay valid.'],
      },
    };
    await notifyOrganisation(event, { ...copy[kind], facts });
  },
};
