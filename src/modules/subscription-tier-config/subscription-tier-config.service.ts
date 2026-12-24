import { subscriptionTierConfigRepository } from './subscription-tier-config.repository.js';
import{type CreateSubscriptionTierConfigDto, type UpdateSubscriptionTierConfigDto } from './subscription-tier-config.type.js';
import { normalizeTierLimits } from './tier-limit-validation.util.js';
import { resolveTierCapability, type TierCapability } from './tier-capabilities.util.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type SubscriptionTier } from '@prisma/client';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { parseTicketCommissionBps } from '../../shared/payments/ticket-commission.util.js';
import { parsePreviewMaxSeats, seatLockoutService } from '../user/seat-lockout.service.js';

const TIER_CAPABILITY_LABELS: Record<TierCapability, string> = {
  publicEventsEnabled: 'Public events',
  paidTicketingEnabled: 'Paid ticketing',
  customRsvpFieldsEnabled: 'Additional fields',
  qrCheckInEnabled: 'QR check-in',
  eventCalendarEnabled: 'Events calendar',
  publicEventsOnWebsite: "Events on e-velope's website",
};

// The capability settings (tier-capabilities.util.ts), guest export,
// invitation designs and the public vendor listing are booleans or absent;
// anything else is a 422 rather than a Prisma type error (a 500).
type SwitchField = TierCapability | 'guestExportEnabled' | 'invitationDesignsEnabled' | 'publicVendorListing' | 'vendorPublicPage';
const SWITCH_LABELS: Record<SwitchField, string> = {
  ...TIER_CAPABILITY_LABELS,
  guestExportEnabled: 'Guest list export',
  invitationDesignsEnabled: 'Invitation designs',
  publicVendorListing: "Vendors on e-velope's website",
  vendorPublicPage: 'Vendor public page',
};

const assertCapabilitySettings = (body: Partial<Record<SwitchField, unknown>>): void => {
  for (const [field, label] of Object.entries(SWITCH_LABELS) as [SwitchField, string][]) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') {
      throw new HttpError(422, `${label} must be switched on or off (true or false).`);
    }
  }
};

// The ticket commission (Round A2): 0 to 1000 basis points when sent, 422
// TICKET_COMMISSION_OUT_OF_RANGE otherwise. A standard tier always has one.
const withTicketCommission = <T extends { ticketCommissionBps?: unknown }>(data: T): T =>
  data.ticketCommissionBps === undefined ? data : { ...data, ticketCommissionBps: parseTicketCommissionBps(data.ticketCommissionBps) };

export const subscriptionTierConfigService = {

  getAll: () => subscriptionTierConfigRepository.findAll(),

  getByTier: async (tier: SubscriptionTier) => {
    const config = await subscriptionTierConfigRepository.findByTier(tier);
    if (!config) throw new Error(`No configuration found for tier: ${tier}`);
    return config;
  },

  create: async (body: CreateSubscriptionTierConfigDto, actorUserId?: string) => {
    assertCapabilitySettings(body);
    const data = withTicketCommission(normalizeTierLimits(body));
    // An omitted capability gets that tier's old in-code default, the same
    // value the migration that introduced it gave existing tiers.
    for (const field of Object.keys(TIER_CAPABILITY_LABELS) as TierCapability[]) {
      data[field] ??= resolveTierCapability(null, data.tier, field);
    }

    const existing = await subscriptionTierConfigRepository.findByTier(data.tier);
    if (existing) throw new Error(`Configuration for tier ${data.tier} already exists`);
    const created = await subscriptionTierConfigRepository.create(data);
    // Platform-wide (every tenant on the tier): audit-logged with no tenant.
    if (actorUserId) {
      await adminAuditService.record({ actorUserId, tenantId: null, action: ADMIN_AUDIT_ACTIONS.TIER_CONFIG_CREATED, details: { tier: data.tier, after: created } });
    }
    return created;
  },

  // A SUPER_ADMIN is the only writer of this table (subscription-tier-
  // config.router.ts is SUPER_ADMIN-only end to end), and maxVendorSpaces
  // is the exact number assertVendorSpaceCreatable/resolveVendorSpaceLimit
  // enforce/read at runtime (vendor-tier-enforcement.util.ts) — a change
  // here takes effect on the very next request, no redeploy needed.
  update: async (tier: SubscriptionTier, body: UpdateSubscriptionTierConfigDto, actorUserId?: string) => {
    assertCapabilitySettings(body);
    const data = withTicketCommission(normalizeTierLimits(body));

    const before = await subscriptionTierConfigService.getByTier(tier);
    const after = await subscriptionTierConfigRepository.update(tier, data);
    if (actorUserId) {
      await adminAuditService.record({ actorUserId, tenantId: null, action: ADMIN_AUDIT_ACTIONS.TIER_CONFIG_UPDATED, details: { tier, before, after } });
      if (before.ticketCommissionBps !== after.ticketCommissionBps) {
        await adminAuditService.record({
          actorUserId,
          tenantId: null,
          action: ADMIN_AUDIT_ACTIONS.TICKET_COMMISSION_CHANGED,
          details: { plan: { kind: 'STANDARD', id: tier }, from: before.ticketCommissionBps, to: after.ticketCommissionBps },
        });
      }
    }
    // Ticket 14, Round 4 (decision 7): a changed seat limit applies the drop
    // rule to every organisation on the tier now (nothing happens to those
    // still within it). The super admin saw how many first (previewSeatDrop).
    if (after.maxSeats !== before.maxSeats) {
      await seatLockoutService.applySeatDropToPlan({ tier }, actorUserId);
    }
    return after;
  },

  // GET /api/subscription-tiers/:tier/seat-drop-preview?maxSeats=N (Round 4):
  // how many organisations on the tier now would be over N seats, for the
  // super admin's warning before saving a lower limit. Empty: unlimited.
  previewSeatDrop: async (tier: SubscriptionTier, rawMaxSeats: unknown) => {
    await subscriptionTierConfigService.getByTier(tier);
    const maxSeats = parsePreviewMaxSeats(rawMaxSeats);
    return { tier, maxSeats, ...(await seatLockoutService.previewSeatDrop({ tier }, maxSeats)) };
  },

  setAvailability: async (tier: SubscriptionTier, isAvailable: boolean, actorUserId?: string) => {
    const before = await subscriptionTierConfigService.getByTier(tier);
    const after = await subscriptionTierConfigRepository.setAvailability(tier, isAvailable);
    if (actorUserId) {
      await adminAuditService.record({
        actorUserId,
        tenantId: null,
        action: ADMIN_AUDIT_ACTIONS.TIER_AVAILABILITY_CHANGED,
        details: { tier, before: before.isAvailable, after: after.isAvailable },
      });
    }
    return after;
  },
};