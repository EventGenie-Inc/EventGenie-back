// ─────────────────────────────────────────
//  ADMIN AUDIT LOG (STEERING "Super admin audit log")
//
//  Every super admin action that changes a tenant's account, or the
//  platform's tiers. The action names are stable strings: the frontend
//  shows a label per name, and an unknown one as it is.
// ─────────────────────────────────────────

export const ADMIN_AUDIT_ACTIONS = {
  // Tenants
  TENANT_SUSPENDED: 'TENANT_SUSPENDED',
  TENANT_REACTIVATED: 'TENANT_REACTIVATED',
  // Ticket 14, Round 4: a super admin's change (a tier's seat limit lowered,
  // a custom tier assigned or taken off) put an organisation over its seat
  // limit, and its team was locked out (seat-lockout.service.ts). A drop
  // nobody triggered (the hourly job, a webhook) has no actor and isn't
  // recorded here; the members' lockedAt and lockedReason record it.
  TEAM_LOCKED_SEAT_DROP: 'TEAM_LOCKED_SEAT_DROP',
  // Ticket 14, Round 9: the release script (prisma/release-ticket-14.ts)
  // moved an organisation to Free, by the super admin named with --actor.
  // Details: { release, before: the billing state, after, planBefore,
  // planAfter }; never a Paystack code or token.
  RELEASE_MOVED_TO_FREE: 'RELEASE_MOVED_TO_FREE',
  // Ticket 14, Round 9b: the release script's --end-now ended an
  // organisation's subscription at once on our side (no refund, no Paystack
  // call) and settled it on Free. Details: { release, before: the billing
  // state, after, planBefore, planAfter, paystackStillActive }; never a
  // Paystack code or token.
  RELEASE_SUBSCRIPTION_ENDED: 'RELEASE_SUBSCRIPTION_ENDED',
  // Custom tiers on a tenant
  CUSTOM_TIER_ASSIGNED: 'CUSTOM_TIER_ASSIGNED',
  CUSTOM_TIER_REMOVED: 'CUSTOM_TIER_REMOVED',
  // Events
  EVENT_RESTORED: 'EVENT_RESTORED',
  EVENT_MEDIA_PURGED: 'EVENT_MEDIA_PURGED',
  // A super admin's decisions on vendor spaces only: a tenant's own image
  // edits and refusals are never logged here (Levy, 2026-12-13).
  // The two request decisions are no longer written (Ticket 16, Round 1: the
  // restore request is gone); kept so entries already in the log still read.
  VENDOR_RESTORE_REQUEST_APPROVED: 'VENDOR_RESTORE_REQUEST_APPROVED',
  VENDOR_RESTORE_REQUEST_REJECTED: 'VENDOR_RESTORE_REQUEST_REJECTED',
  // A super admin restored an archived vendor space (vendor-admin.service.ts).
  // Details: { vendorSpaceId, vendorSpaceName, activeCountBefore } (null for
  // a platform-level space).
  VENDOR_SPACE_RESTORED: 'VENDOR_SPACE_RESTORED',
  EVENT_GRANTED: 'EVENT_GRANTED',
  // A grant made (platform-wide; each tenant's copy is its own EVENT_GRANTED).
  EVENT_GRANT_CREATED: 'EVENT_GRANT_CREATED',
  // A grant's apply-design action (platform-wide: the grant now includes
  // designs, with the counts), and each copy it gave the template's design
  // to (against that copy's tenant).
  EVENT_GRANT_DESIGN_APPLIED: 'EVENT_GRANT_DESIGN_APPLIED',
  EVENT_GRANT_DESIGN_ADDED: 'EVENT_GRANT_DESIGN_ADDED',
  EVENT_TEMPLATE_CREATED: 'EVENT_TEMPLATE_CREATED',
  // Requests for a custom tier
  CUSTOM_TIER_REQUEST_UPDATED: 'CUSTOM_TIER_REQUEST_UPDATED',
  // Platform-wide (no tenant)
  CUSTOM_TIER_CREATED: 'CUSTOM_TIER_CREATED',
  CUSTOM_TIER_UPDATED: 'CUSTOM_TIER_UPDATED',
  TIER_CONFIG_CREATED: 'TIER_CONFIG_CREATED',
  TIER_CONFIG_UPDATED: 'TIER_CONFIG_UPDATED',
  TIER_AVAILABILITY_CHANGED: 'TIER_AVAILABILITY_CHANGED',
  // A plan's ticket commission changed (Ticket 9, Round A2), platform-wide.
  // Details: { plan: { kind: STANDARD | CUSTOM | EVENT_PASS, id }, from, to }
  // in basis points (a custom tier's null: its base plan's rate). Written
  // beside the tier's own update entry, if it has one.
  TICKET_COMMISSION_CHANGED: 'TICKET_COMMISSION_CHANGED',
  // Ticket 14, Round 7: the prices and minimums of extra credits
  // (credit-price-settings.service.ts), platform-wide. Details: { changed:
  // field names, before, after } in cents (quantities for the minimums).
  CREDIT_PRICES_CHANGED: 'CREDIT_PRICES_CHANGED',
  // Ticket 14, Round 7b: a super admin marked an SMS fulfilment request
  // replenished (fulfilment-request.service.ts), releasing its held SMS.
  // Details: { requestId, kind, smsQuantity, note }.
  FULFILMENT_REQUEST_FULFILLED: 'FULFILMENT_REQUEST_FULFILLED',
  // Starter designs (invitation-starter.service.ts), platform-wide. Details:
  // the starter's id and name, and what changed (field names, statuses,
  // files released); never the document itself.
  INVITATION_STARTER_CREATED: 'INVITATION_STARTER_CREATED',
  INVITATION_STARTER_UPDATED: 'INVITATION_STARTER_UPDATED',
  INVITATION_STARTER_PUBLISHED: 'INVITATION_STARTER_PUBLISHED',
  INVITATION_STARTER_UNPUBLISHED: 'INVITATION_STARTER_UNPUBLISHED',
  INVITATION_STARTER_RETIRED: 'INVITATION_STARTER_RETIRED',
  INVITATION_STARTER_DELETED: 'INVITATION_STARTER_DELETED',
  INVITATION_STARTER_REORDERED: 'INVITATION_STARTER_REORDERED',
  // A read, recorded because it shows guests' personal information: the
  // super admin console's guest list for one event (admin-console.service.ts),
  // one entry per view, against the event's tenant.
  EVENT_GUEST_LIST_VIEWED: 'EVENT_GUEST_LIST_VIEWED',
  // The payout account (ticket sales Round A): every step of a setup or a
  // change, by the Tenant Admin who asked for it, or by the system
  // (PAYOUT_AUDIT_SYSTEM_ACTOR) when the worker confirms, applies or gives
  // up on one. Recorded so the super admin can see who sent an
  // organisation's ticket money where, and when. Details: the change's id,
  // kind, bank, last 4 digits and dates; never the account number.
  PAYOUT_ACCOUNT_SETUP_REQUESTED: 'PAYOUT_ACCOUNT_SETUP_REQUESTED',
  PAYOUT_ACCOUNT_CHANGE_REQUESTED: 'PAYOUT_ACCOUNT_CHANGE_REQUESTED',
  PAYOUT_ACCOUNT_SUBACCOUNT_CREATED: 'PAYOUT_ACCOUNT_SUBACCOUNT_CREATED',
  PAYOUT_ACCOUNT_APPLIED: 'PAYOUT_ACCOUNT_APPLIED',
  PAYOUT_ACCOUNT_CHANGE_CANCELLED: 'PAYOUT_ACCOUNT_CHANGE_CANCELLED',
  PAYOUT_ACCOUNT_CHANGE_FAILED: 'PAYOUT_ACCOUNT_CHANGE_FAILED',
  // An unused subaccount deactivated at Paystack: a cancelled or failed
  // change's own, or the one a change replaced (details.reason).
  PAYOUT_ACCOUNT_SUBACCOUNT_DEACTIVATED: 'PAYOUT_ACCOUNT_SUBACCOUNT_DEACTIVATED',
  // Ticket sales Round B: an organiser cancelled tickets (details: the
  // event, the order, each ticket and whether it had been checked in, the
  // reason). No money moved.
  TICKETS_CANCELLED: 'TICKETS_CANCELLED',
  // EG-80: an organiser recorded that they refunded a payment that came after
  // its tickets had sold out.
  TICKET_ORDER_REFUND_RECORDED: 'TICKET_ORDER_REFUND_RECORDED',
  // Ticket 9, Round B (docs/changelog/2026-12-06-1529-ticket-9-round-b.md).
  // A Tenant Admin accepted a version of the Ticketing Terms (details: the
  // version, the four declarations, the IP).
  TICKETING_TERMS_ACCEPTED: 'TICKETING_TERMS_ACCEPTED',
  // An event's hosting confirmation (details: event, version, IP).
  EVENT_HOSTING_CONFIRMED: 'EVENT_HOSTING_CONFIRMED',
  // An event's refund and cancellation policy set or changed (details: the
  // event, the old and new text, whether sales were on).
  TICKET_REFUND_POLICY_CHANGED: 'TICKET_REFUND_POLICY_CHANGED',
  // EG-63: who pays an event's ticket fees changed (details: the event, from,
  // to, whether sales were on). Applies to orders started after it.
  TICKET_FEE_PAYER_CHANGED: 'TICKET_FEE_PAYER_CHANGED',
  // The super admin's ticketing controls on an organisation (details: the
  // control, on or off, the reason, the state after).
  TICKETING_CONTROL_CHANGED: 'TICKETING_CONTROL_CHANGED',
  // Ticket 18: the public API's keys (api-key.service.ts), platform-wide.
  // Details: { apiKeyId, name, kind, keyPrefix, allowedOrigins,
  // rateLimitPerMinute } (created), { apiKeyId, keyPrefix, changes: { field:
  // { from, to } } } (updated: name, rateLimitPerMinute) or { apiKeyId,
  // name, keyPrefix } (revoked). Never the key or its hash.
  API_KEY_CREATED: 'API_KEY_CREATED',
  API_KEY_UPDATED: 'API_KEY_UPDATED',
  API_KEY_REVOKED: 'API_KEY_REVOKED',
  // Ticket 21: a vendor space's public page switched on or off, or renamed
  // (vendor-page.service.ts), by a tenant admin, one of the space's vendor
  // admins or a super admin, against the space's tenant. Details: {
  // vendorSpaceId, vendorSpaceName, changes: { publicPageEnabled?: { from,
  // to }, pageSlug?: { from, to } } }.
  VENDOR_PAGE_UPDATED: 'VENDOR_PAGE_UPDATED',
  // Ticket 22, custom plan quotes. A request made, by its tenant admin
  // (details: { requestId, wantedFeatures, wantedLimits }). The price list
  // changed, platform-wide (details: { changed: [{ key, before, after }] },
  // { unitCents, unitSize } or null for unpriced). A quote's every state
  // change, against its tenant (details: { quoteId, number, from, to, ... }):
  // sent and withdrawn by a super admin, accepted and declined by a tenant
  // admin; paid, recorded against whoever started the payment, with the
  // custom tier it created and the month it runs (via: 'payment'). An
  // expiry has no actor: it is in the quote's own history
  // (CustomPlanQuoteEvent) only.
  CUSTOM_TIER_REQUEST_CREATED: 'CUSTOM_TIER_REQUEST_CREATED',
  CUSTOM_PLAN_PRICES_CHANGED: 'CUSTOM_PLAN_PRICES_CHANGED',
  CUSTOM_PLAN_QUOTE_SENT: 'CUSTOM_PLAN_QUOTE_SENT',
  CUSTOM_PLAN_QUOTE_WITHDRAWN: 'CUSTOM_PLAN_QUOTE_WITHDRAWN',
  CUSTOM_PLAN_QUOTE_ACCEPTED: 'CUSTOM_PLAN_QUOTE_ACCEPTED',
  CUSTOM_PLAN_QUOTE_DECLINED: 'CUSTOM_PLAN_QUOTE_DECLINED',
  CUSTOM_PLAN_QUOTE_PAID: 'CUSTOM_PLAN_QUOTE_PAID',
  // Ticket 22, Round 3: monthly invoices and the grace period
  // (custom-plan-invoice/). The billing settings (platform-wide: the
  // issuer's details and the grace days, each field's before and after);
  // an invoice sent, issued as paid for a quote's first month, paid, or
  // voided (with the reason); a billed custom plan entering its grace
  // period, and falling back to the plan underneath when it ends unpaid
  // (both by the system: actorUserId "system"). A payment made with the
  // invoice's pay link by nobody signed in is recorded against "system" too.
  CUSTOM_PLAN_BILLING_SETTINGS_CHANGED: 'CUSTOM_PLAN_BILLING_SETTINGS_CHANGED',
  CUSTOM_PLAN_INVOICE_SENT: 'CUSTOM_PLAN_INVOICE_SENT',
  CUSTOM_PLAN_INVOICE_ISSUED_PAID: 'CUSTOM_PLAN_INVOICE_ISSUED_PAID',
  CUSTOM_PLAN_INVOICE_PAID: 'CUSTOM_PLAN_INVOICE_PAID',
  CUSTOM_PLAN_INVOICE_VOIDED: 'CUSTOM_PLAN_INVOICE_VOIDED',
  CUSTOM_PLAN_GRACE_STARTED: 'CUSTOM_PLAN_GRACE_STARTED',
  CUSTOM_PLAN_FELL_BACK: 'CUSTOM_PLAN_FELL_BACK',
  // Members a custom plan's fallback locked (exactly which), and those an
  // invoice's payment reinstated.
  CUSTOM_PLAN_FALLBACK_SEATS_LOCKED: 'CUSTOM_PLAN_FALLBACK_SEATS_LOCKED',
  CUSTOM_PLAN_SEATS_REINSTATED: 'CUSTOM_PLAN_SEATS_REINSTATED',
  // Ticket 19: the Get Started Guide (guide.service.ts), platform-wide.
  // Details: the folder's or video's id and name or title; an update's
  // changes as { field: { from, to } } (publishing: isPublished; a move:
  // folderId); an order's ids.
  GUIDE_FOLDER_CREATED: 'GUIDE_FOLDER_CREATED',
  GUIDE_FOLDER_UPDATED: 'GUIDE_FOLDER_UPDATED',
  GUIDE_FOLDER_DELETED: 'GUIDE_FOLDER_DELETED',
  GUIDE_FOLDERS_REORDERED: 'GUIDE_FOLDERS_REORDERED',
  GUIDE_VIDEO_CREATED: 'GUIDE_VIDEO_CREATED',
  GUIDE_VIDEO_UPDATED: 'GUIDE_VIDEO_UPDATED',
  GUIDE_VIDEO_DELETED: 'GUIDE_VIDEO_DELETED',
  GUIDE_VIDEOS_REORDERED: 'GUIDE_VIDEOS_REORDERED',
  // Any other super admin write, recorded by admin-audit.middleware.ts from
  // the request itself (method, path, which fields were sent).
  API_WRITE: 'API_WRITE',
} as const;

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[keyof typeof ADMIN_AUDIT_ACTIONS];

export interface AdminAuditInput {
  actorUserId: string;
  // The tenant whose account changed; null for a platform-wide change.
  tenantId: string | null;
  action: AdminAuditAction;
  // What changed: ids, before and after. Never a secret (a token, a card).
  details: Record<string, unknown>;
}

// GET /api/admin/tenants/:tenantId/audit-log and /api/admin/audit-log.
export interface AdminAuditEntryView {
  id: string;
  actorUserId: string;
  actorEmail: string;
  tenantId: string | null;
  action: string;
  details: unknown;
  createdAt: Date;
}

// The paging cursor: the last entry seen (its createdAt, and its id).
export interface AuditCursor {
  createdAt: Date;
  id: string | null;
}

export const AUDIT_LOG_DEFAULT_LIMIT = 100;
export const AUDIT_LOG_MAX_LIMIT = 500;
