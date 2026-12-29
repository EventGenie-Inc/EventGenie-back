import { type PlatformRole } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isUniqueViolationOfIndex } from '../../shared/utils/prisma-error.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import {
  BUYING_TICKETS_PARAGRAPH,
  CHECKOUT_NOTICES,
  HOSTING_CONFIRMATION_INTRO,
  HOSTING_CONFIRMATION_TEXT,
  HOSTING_CONFIRMATION_VERSION,
  TICKET_NOTICE,
  TICKETING_DECLARATIONS,
  TICKETING_DECLARATIONS_INTRO,
  TICKETING_TERMS_TEXT,
  TICKETING_TERMS_TITLE,
  TICKETING_TERMS_VERSION,
  type TicketingDeclarationKey,
} from './ticketing-terms.config.js';

// ─────────────────────────────────────────
//  THE TICKETING TERMS (Ticket 9, Round B;
//  docs/changelog/2026-12-06-1529-ticket-9-round-b.md)
//
//  Per organisation, not per person: one of its Tenant Admins (the
//  organisation's owner or admin; there is no separate owner role) accepts
//  the current version once, ticking the four declarations. Stored with who,
//  their role, the version, the time and the IP (TicketingTermsAcceptance,
//  append-only: accepting again keeps the first).
//
//  GET  /api/ticketing-terms         anyone in the organisation: the current
//                                    version, its text, the declarations, the
//                                    hosting confirmation, the buyers' notices
//                                    and whether it is accepted.
//  POST /api/ticketing-terms/accept  Tenant Admins only (403
//                                    TICKETING_TERMS_ROLE otherwise):
//                                    { version, declarations: { <key>: true ×4 } }.
//
//  Switching ticket sales on needs the current version accepted
//  (ticket-sales.service.ts, requirements.hasAcceptedTicketingTerms). A new
//  version never stops an event already selling, nor resuming its pause.
// ─────────────────────────────────────────

export const TICKETING_TERMS_CODES = {
  ROLE: 'TICKETING_TERMS_ROLE',
  NO_ORGANISATION: 'TICKETING_TERMS_NO_ORGANISATION',
  VERSION_MISMATCH: 'TICKETING_TERMS_VERSION_MISMATCH',
  DECLARATION_REQUIRED: 'TICKETING_TERMS_DECLARATION_REQUIRED',
  INVALID: 'TICKETING_TERMS_REQUEST_INVALID',
} as const;

export interface TicketingTermsAcceptanceView {
  version: string;
  acceptedAt: Date;
  userEmail: string;
  role: PlatformRole;
}

export interface TicketingTermsStatus {
  currentVersion: string;
  title: string;
  text: string;
  declarationsIntro: string;
  declarations: { key: TicketingDeclarationKey; text: string }[];
  // Ticked once per event (the event's own ticket sales page has it too).
  hostingConfirmation: { version: string; intro: string; text: string };
  // What buyers are told, as templates ({organiserName}, {bookingFee}): the
  // quote and the order carry the checkout's, chosen and filled in.
  buyerNotices: { checkout: { GUESTS: string; ORGANISER: string }; ticket: string; termsOfService: string };
  // The current version is accepted.
  accepted: boolean;
  // The acceptance of the current version, else the latest earlier one.
  acceptance: TicketingTermsAcceptanceView | null;
  // Only a Tenant Admin can accept: whether the caller can.
  canAccept: boolean;
}

export const hasAcceptedCurrentTicketingTerms = async (tenantId: string): Promise<boolean> =>
  (await prisma.ticketingTermsAcceptance.count({ where: { tenantId, version: TICKETING_TERMS_VERSION } })) > 0;

const statusOf = async (tenantId: string, role: PlatformRole): Promise<TicketingTermsStatus> => {
  const rows = await prisma.ticketingTermsAcceptance.findMany({ where: { tenantId }, orderBy: { acceptedAt: 'desc' } });
  const current = rows.find((r) => r.version === TICKETING_TERMS_VERSION) ?? null;
  const shown = current ?? rows[0] ?? null;
  return {
    currentVersion: TICKETING_TERMS_VERSION,
    title: TICKETING_TERMS_TITLE,
    text: TICKETING_TERMS_TEXT,
    declarationsIntro: TICKETING_DECLARATIONS_INTRO,
    declarations: TICKETING_DECLARATIONS.map((d) => ({ key: d.key, text: d.text })),
    hostingConfirmation: { version: HOSTING_CONFIRMATION_VERSION, intro: HOSTING_CONFIRMATION_INTRO, text: HOSTING_CONFIRMATION_TEXT },
    buyerNotices: { checkout: CHECKOUT_NOTICES, ticket: TICKET_NOTICE, termsOfService: BUYING_TICKETS_PARAGRAPH },
    accepted: current !== null,
    acceptance: shown ? { version: shown.version, acceptedAt: shown.acceptedAt, userEmail: shown.userEmail, role: shown.role } : null,
    canAccept: role === 'TENANT_ADMIN',
  };
};

type Caller = { id: string; email: string; role: PlatformRole; tenantId: string | null };

const ownTenant = (user: Caller): string => {
  if (!user.tenantId) throw new HttpError(400, 'The Ticketing Terms are accepted by an organisation.', TICKETING_TERMS_CODES.NO_ORGANISATION);
  return user.tenantId;
};

export const ticketingTermsService = {
  get: async (user: Caller): Promise<TicketingTermsStatus> => statusOf(ownTenant(user), user.role),

  accept: async (user: Caller, body: unknown, ipAddress: string | null): Promise<TicketingTermsStatus> => {
    const tenantId = ownTenant(user);
    if (user.role !== 'TENANT_ADMIN') {
      throw new HttpError(403, "Only your organisation's admin can accept the Ticketing Terms.", TICKETING_TERMS_CODES.ROLE);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'The request body must be an object.', TICKETING_TERMS_CODES.INVALID);
    }
    const { version, declarations } = body as { version?: unknown; declarations?: unknown };
    if (typeof version !== 'string') throw new HttpError(400, 'version is required.', TICKETING_TERMS_CODES.INVALID);
    // Only the words on screen can be accepted: a page open across a new
    // version must reload first.
    if (version !== TICKETING_TERMS_VERSION) {
      throw new HttpError(
        409,
        'The Ticketing Terms have changed since this page loaded. Reload the page to read the current version.',
        TICKETING_TERMS_CODES.VERSION_MISMATCH
      );
    }
    const given = (declarations && typeof declarations === 'object' && !Array.isArray(declarations) ? declarations : {}) as Record<string, unknown>;
    const missing = TICKETING_DECLARATIONS.filter((d) => given[d.key] !== true).map((d) => d.key);
    if (missing.length > 0) {
      throw new HttpError(422, 'Tick each declaration to accept the Ticketing Terms.', TICKETING_TERMS_CODES.DECLARATION_REQUIRED, { missing });
    }

    try {
      await prisma.ticketingTermsAcceptance.create({
        data: {
          tenantId,
          version: TICKETING_TERMS_VERSION,
          userId: user.id,
          userEmail: user.email,
          role: user.role,
          bankingDetailsAccurate: true,
          responsibleForRefundsAndDisputes: true,
          meetsCpaAndPopiaDuties: true,
          keepsRefundRecords: true,
          ipAddress,
        },
      });
    } catch (err) {
      // Accepted already (by this admin or another): the first stands.
      if (isUniqueViolationOfIndex(err, 'TicketingTermsAcceptance_tenantId_version_key')) return statusOf(tenantId, user.role);
      throw err;
    }
    await adminAuditService
      .record({
        actorUserId: user.id,
        tenantId,
        action: ADMIN_AUDIT_ACTIONS.TICKETING_TERMS_ACCEPTED,
        details: { version: TICKETING_TERMS_VERSION, declarations: TICKETING_DECLARATIONS.map((d) => d.key), ipAddress },
      })
      .catch((err: unknown) => console.error('[ticketing-terms] audit entry for an acceptance not written:', err));
    return statusOf(tenantId, user.role);
  },
};
