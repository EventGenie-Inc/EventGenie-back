import { type EventPassTier, type EventPassTierConfig } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { DEFAULT_TICKET_COMMISSION_BPS, parseTicketCommissionBps } from '../../shared/payments/ticket-commission.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { EVENT_PASS_GRANTED_TIER, EVENT_PASS_GUEST_CAP, EVENT_PASS_PRICES_CENTS, EVENT_PASS_TIER_RANK } from './event-pass-plans.config.js';
import { eventPassTierConfigRepository } from './event-pass-tier-config.repository.js';

// ─────────────────────────────────────────
//  EVENT PASS TIER SETTINGS (Ticket 9, Round A2; super admin only)
//
//  GET /api/admin/event-pass-tiers            every pass tier: its own
//      settings (ticketCommissionBps) and, read only, what is fixed in code
//      (price, guest number, the standard tier its features come from).
//  PUT /api/admin/event-pass-tiers/:passTier  { ticketCommissionBps }
//      0 to 1000 basis points, 422 TICKET_COMMISSION_OUT_OF_RANGE otherwise.
//      Applies to new checkouts on events with that pass active; an order
//      already started keeps its rate. Audit-logged (TICKET_COMMISSION_CHANGED)
//      in the same transaction.
// ─────────────────────────────────────────

const PASS_TIERS = Object.keys(EVENT_PASS_TIER_RANK) as EventPassTier[];

export interface EventPassTierView {
  passTier: EventPassTier;
  ticketCommissionBps: number;
  priceCents: number;
  guestCap: number;
  featuresFromTier: string;
  updatedAt: Date | null;
}

const viewOf = (passTier: EventPassTier, row: EventPassTierConfig | null): EventPassTierView => ({
  passTier,
  ticketCommissionBps: row?.ticketCommissionBps ?? DEFAULT_TICKET_COMMISSION_BPS,
  priceCents: EVENT_PASS_PRICES_CENTS[passTier],
  guestCap: EVENT_PASS_GUEST_CAP[passTier],
  featuresFromTier: EVENT_PASS_GRANTED_TIER[passTier],
  updatedAt: row?.updatedAt ?? null,
});

const parsePassTier = (raw: string): EventPassTier => {
  if (!(PASS_TIERS as string[]).includes(raw)) throw new HttpError(404, 'Event Pass tier not found', 'EVENT_PASS_TIER_NOT_FOUND');
  return raw as EventPassTier;
};

export const eventPassTierConfigService = {
  list: async (): Promise<EventPassTierView[]> => {
    const rows = await eventPassTierConfigRepository.findAll();
    return [...PASS_TIERS]
      .sort((a, b) => EVENT_PASS_TIER_RANK[a] - EVENT_PASS_TIER_RANK[b])
      .map((tier) => viewOf(tier, rows.find((r) => r.passTier === tier) ?? null));
  },

  update: async (rawTier: string, body: unknown, actorUserId: string): Promise<EventPassTierView> => {
    const passTier = parsePassTier(rawTier);
    if (body === null || typeof body !== 'object' || Array.isArray(body) || (body as { ticketCommissionBps?: unknown }).ticketCommissionBps === undefined) {
      throw new HttpError(400, 'Send ticketCommissionBps.');
    }
    const ticketCommissionBps = parseTicketCommissionBps((body as { ticketCommissionBps: unknown }).ticketCommissionBps);

    return prisma.$transaction(async (tx) => {
      const before = await eventPassTierConfigRepository.findByPassTier(passTier, tx);
      const from = before?.ticketCommissionBps ?? DEFAULT_TICKET_COMMISSION_BPS;
      const after = await eventPassTierConfigRepository.setTicketCommission(passTier, ticketCommissionBps, tx);
      if (from !== after.ticketCommissionBps) {
        await adminAuditService.record(
          {
            actorUserId,
            tenantId: null,
            action: ADMIN_AUDIT_ACTIONS.TICKET_COMMISSION_CHANGED,
            details: { plan: { kind: 'EVENT_PASS', id: passTier }, from, to: after.ticketCommissionBps },
          },
          tx
        );
      }
      return viewOf(passTier, after);
    });
  },
};
