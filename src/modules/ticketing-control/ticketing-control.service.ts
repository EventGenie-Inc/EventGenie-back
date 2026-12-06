import { type Prisma, type TenantTicketingControl } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, sendEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { paymentAccountRepository } from '../payment-account/payment-account.repository.js';

// ─────────────────────────────────────────
//  THE SUPER ADMIN'S TICKETING CONTROLS (Ticket 9, Round B;
//  docs/changelog/2026-12-06-1529-ticket-9-round-b.md)
//
//  Recovery tools on one organisation, each switched on or off by the super
//  admin with a reason; every change is audited (TICKETING_CONTROL_CHANGED)
//  and emailed to the organisation's admins.
//
//   PAUSE_SALES        every event of the organisation stops selling at
//                      once: checkout and retry answer 409
//                      TICKET_ORDER_SALES_SUSPENDED, the public page shows
//                      paused, and the organiser can't resume an event (409
//                      TICKET_SALES_SUSPENDED). Tickets already sold stay
//                      valid; a payment already started still confirms.
//   BLOCK_PAID_EVENTS  no new paid event: switching sales on is refused (403
//                      TICKET_SALES_BLOCKED). The switch is the only way an
//                      event becomes paid (ticket-sales-rules.util.ts).
//                      Events already selling are left alone.
//   RESTRICT           both of the above while on, and the payout account
//                      can't be set up or changed (403 PAYOUT_ACCOUNT_RESTRICTED;
//                      a change already waiting is held, not applied, until
//                      the restriction ends). Events, guests, the guest page
//                      and check-in keep working: guests aren't harmed.
//
//  The three are independent: undoing RESTRICT leaves a pause or block set
//  on its own as it was. Effective state: ticketingControlsFor().
//
//  /api/admin/tenants/:tenantId/ticketing-controls        GET
//  /api/admin/tenants/:tenantId/ticketing-controls/:control  PUT { active, reason }
//  The tenant view (GET /api/tenants/:id) shows the same state.
// ─────────────────────────────────────────

export const TICKETING_CONTROLS = ['PAUSE_SALES', 'BLOCK_PAID_EVENTS', 'RESTRICT'] as const;
export type TicketingControlName = (typeof TICKETING_CONTROLS)[number];

export const TICKETING_CONTROL_CODES = {
  UNKNOWN: 'TICKETING_CONTROL_UNKNOWN',
  REASON_REQUIRED: 'TICKETING_CONTROL_REASON_REQUIRED',
  UNCHANGED: 'TICKETING_CONTROL_UNCHANGED',
  INVALID: 'TICKETING_CONTROL_REQUEST_INVALID',
} as const;

const MAX_REASON = 1000;

export interface TicketingControlEntry {
  active: boolean;
  since: Date | null;
  reason: string | null;
  byUserId: string | null;
}

export interface TicketingControlsView {
  // Each control as set.
  pauseSales: TicketingControlEntry;
  blockPaidEvents: TicketingControlEntry;
  restrict: TicketingControlEntry;
  // What is in force (restrict implies the other two).
  effective: { salesPaused: boolean; newPaidSalesBlocked: boolean; payoutChangesRefused: boolean };
}

type Db = Prisma.TransactionClient | typeof prisma;

const viewOf = (row: TenantTicketingControl | null): TicketingControlsView => {
  const entry = (at: Date | null | undefined, reason: string | null | undefined, by: string | null | undefined): TicketingControlEntry => ({
    active: !!at,
    since: at ?? null,
    reason: at ? (reason ?? null) : null,
    byUserId: at ? (by ?? null) : null,
  });
  const restricted = !!row?.restrictedAt;
  return {
    pauseSales: entry(row?.salesPausedAt, row?.salesPausedReason, row?.salesPausedByUserId),
    blockPaidEvents: entry(row?.paidEventsBlockedAt, row?.paidEventsBlockedReason, row?.paidEventsBlockedByUserId),
    restrict: entry(row?.restrictedAt, row?.restrictedReason, row?.restrictedByUserId),
    effective: {
      salesPaused: restricted || !!row?.salesPausedAt,
      newPaidSalesBlocked: restricted || !!row?.paidEventsBlockedAt,
      payoutChangesRefused: restricted,
    },
  };
};

// The organisation's controls now (none set: everything off).
export const ticketingControlsFor = async (tenantId: string, db: Db = prisma): Promise<TicketingControlsView> =>
  viewOf(await db.tenantTicketingControl.findUnique({ where: { tenantId } }));

const COPY: Record<TicketingControlName, { on: { subject: string; title: string; lines: string[] }; off: { subject: string; title: string; lines: string[] } }> = {
  PAUSE_SALES: {
    on: {
      subject: 'Ticket sales paused by e-velope',
      title: "e-velope has paused your organisation's ticket sales",
      lines: [
        'None of your events can sell tickets until this is lifted. Tickets already sold stay valid, and your events, guests and check-in keep working.',
      ],
    },
    off: {
      subject: 'Ticket sales no longer paused',
      title: "e-velope has lifted the pause on your organisation's ticket sales",
      lines: ['Your events can sell tickets again (any event you paused yourself stays paused).'],
    },
  },
  BLOCK_PAID_EVENTS: {
    on: {
      subject: 'New paid events blocked by e-velope',
      title: 'e-velope has blocked new paid events for your organisation',
      lines: ["You can't switch on ticket sales for another event until this is lifted. Events already selling are not affected."],
    },
    off: {
      subject: 'New paid events no longer blocked',
      title: 'e-velope has lifted the block on new paid events',
      lines: ['You can switch on ticket sales for your events again.'],
    },
  },
  RESTRICT: {
    on: {
      subject: 'Your organisation has been restricted by e-velope',
      title: "e-velope has restricted your organisation's ticket sales and payouts",
      lines: [
        "None of your events can sell tickets, you can't switch on ticket sales for another event, and your payout account can't be set up or changed (a change already waiting is held) until this is lifted.",
        'Tickets already sold stay valid, and your events, guests, their guest pages and check-in keep working.',
      ],
    },
    off: {
      subject: 'The restriction on your organisation has been lifted',
      title: "e-velope has lifted the restriction on your organisation",
      lines: ['Ticket sales and payout account changes work again, unless a separate pause or block is still in place.'],
    },
  },
};

const notifyAdmins = async (tenantId: string, control: TicketingControlName, active: boolean, reason: string): Promise<number> => {
  const copy = COPY[control][active ? 'on' : 'off'];
  const recipients = await paymentAccountRepository.findTenantAdminEmails(tenantId);
  const { html, text } = renderEmail({
    subject: copy.subject,
    preheader: copy.lines[0] ?? copy.title,
    blocks: [
      { kind: 'eyebrow', text: 'Ticket sales' },
      { kind: 'title', text: copy.title },
      ...copy.lines.map((line) => ({ kind: 'paragraph' as const, text: line })),
      { kind: 'details', groups: [{ heading: 'Reason given', lines: [reason] }] },
      { kind: 'paragraph', text: 'If you have questions, reply to this email or contact e-velope support.' },
      { kind: 'button', label: 'Open e-velope', href: frontendUrl('/dashboard') },
    ],
    reason: "You received this because you're an admin of this organisation on e-velope.",
  });
  let sent = 0;
  for (const to of recipients) {
    try {
      const result = await sendEmail({ to, from: formatFromHeader('e-velope', eventSenderAddress()), subject: copy.subject, html, text });
      if (result.ok) sent++;
      else console.error(`[ticketing-control] email "${copy.subject}" not sent: ${result.reason}`);
    } catch (err) {
      console.error(`[ticketing-control] email "${copy.subject}" not sent:`, err instanceof Error ? err.message : err);
    }
  }
  return sent;
};

const PATH_NAMES: Record<string, TicketingControlName> = {
  'pause-sales': 'PAUSE_SALES',
  'block-paid-events': 'BLOCK_PAID_EVENTS',
  restrict: 'RESTRICT',
};

const COLUMNS: Record<TicketingControlName, { at: 'salesPausedAt' | 'paidEventsBlockedAt' | 'restrictedAt'; reason: 'salesPausedReason' | 'paidEventsBlockedReason' | 'restrictedReason'; by: 'salesPausedByUserId' | 'paidEventsBlockedByUserId' | 'restrictedByUserId' }> = {
  PAUSE_SALES: { at: 'salesPausedAt', reason: 'salesPausedReason', by: 'salesPausedByUserId' },
  BLOCK_PAID_EVENTS: { at: 'paidEventsBlockedAt', reason: 'paidEventsBlockedReason', by: 'paidEventsBlockedByUserId' },
  RESTRICT: { at: 'restrictedAt', reason: 'restrictedReason', by: 'restrictedByUserId' },
};

export const ticketingControlService = {
  get: async (tenantId: string): Promise<TicketingControlsView> => {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    return ticketingControlsFor(tenantId);
  },

  // PUT …/:control { active: boolean, reason }: on, or undone. The reason
  // is required both ways.
  set: async (tenantId: string, rawControl: string, body: unknown, actorUserId: string): Promise<TicketingControlsView & { emailsSent: number }> => {
    const control = PATH_NAMES[rawControl] ?? (TICKETING_CONTROLS as readonly string[]).find((c) => c === rawControl) as TicketingControlName | undefined;
    if (!control) {
      throw new HttpError(404, 'Unknown control: use pause-sales, block-paid-events or restrict.', TICKETING_CONTROL_CODES.UNKNOWN);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'The request body must be an object.', TICKETING_CONTROL_CODES.INVALID);
    const { active, reason: rawReason } = body as { active?: unknown; reason?: unknown };
    if (typeof active !== 'boolean') throw new HttpError(400, 'active must be true or false.', TICKETING_CONTROL_CODES.INVALID);
    const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
    if (!reason) throw new HttpError(422, 'Give a reason: it is recorded and sent to the organisation.', TICKETING_CONTROL_CODES.REASON_REQUIRED);
    if (reason.length > MAX_REASON) throw new HttpError(422, `The reason can be at most ${MAX_REASON} characters.`, TICKETING_CONTROL_CODES.REASON_REQUIRED);

    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true } });
    if (!tenant) throw new HttpError(404, 'Tenant not found');

    const cols = COLUMNS[control];
    const after = await prisma.$transaction(async (tx) => {
      // The row, locked (created empty if this is the first control).
      await tx.tenantTicketingControl.upsert({ where: { tenantId }, create: { tenantId }, update: {} });
      await tx.$queryRaw`SELECT "tenantId" FROM "TenantTicketingControl" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
      const row = await tx.tenantTicketingControl.findUniqueOrThrow({ where: { tenantId } });
      if (!!row[cols.at] === active) {
        throw new HttpError(409, active ? 'This control is already on.' : 'This control is already off.', TICKETING_CONTROL_CODES.UNCHANGED);
      }
      const updated = await tx.tenantTicketingControl.update({
        where: { tenantId },
        data: active
          ? { [cols.at]: new Date(), [cols.reason]: reason, [cols.by]: actorUserId }
          : { [cols.at]: null, [cols.reason]: null, [cols.by]: null },
      });
      const view = viewOf(updated);
      await adminAuditService.record(
        {
          actorUserId,
          tenantId,
          action: ADMIN_AUDIT_ACTIONS.TICKETING_CONTROL_CHANGED,
          details: { control, active, reason, effective: view.effective },
        },
        tx
      );
      return view;
    });

    const emailsSent = await notifyAdmins(tenantId, control, active, reason);
    return { ...after, emailsSent };
  },
};
