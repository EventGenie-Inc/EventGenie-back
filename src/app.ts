import express, { type Application, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { HttpError } from './shared/errors/http-error.js';
import { waitAtTheDoor, sendBusy } from './shared/middleware/database-busy.middleware.js';
import { isNoConnectionError } from './shared/prisma/database-pool.js';
import { captureRawBody } from './shared/middleware/raw-body.middleware.js';
import { rejectBodyParseErrors, REQUEST_BODY_LIMIT_MB } from './shared/middleware/body-parse-errors.middleware.js';
import { assertFeatureConfigValid } from './shared/features/feature-flags.js';
import { ROUTE_NOT_FOUND_BODY } from './shared/middleware/feature.middleware.js';
import { assertFrontendUrlConfigured } from './shared/utils/frontend-url.util.js';
import { isAllowedOrigin } from './shared/utils/allowed-origins.util.js';
import { reportError, reportUnreportedServerErrors } from './shared/monitoring/error-reporting.js';

// ─────────────────────────────────────────
//  ROUTERS
// ─────────────────────────────────────────
import tenantRouter from './modules/tenant/tenant.router.js';
import userRouter from './modules/user/user.router.js';
import userInvitePublicRouter from './modules/user/user-invite-public.router.js';
import eventRouter from './modules/event/event.router.js';
import eventCalendarRouter from './modules/event-calendar/event-calendar.router.js';
import { activityRouter, calendarRouter } from './modules/activity/activity.router.js';
import { activityTodoRouter, todoListsRouter } from './modules/activity/activity-todo.router.js';
import { activityBudgetRouter, moneyRouter } from './modules/activity/activity-budget.router.js';
import eventDayRouter from './modules/event-day/event-day.router.js';
import eventFullUpdateRouter from './modules/event-full-update/event-full-update.router.js';
import eventDraftRouter from './modules/event-draft/event-draft.router.js';
import guestRouter from './modules/guest/guest.router.js';
import guestEventRouter from './modules/guest/guest-event.router.js';
import inviteRouter from './modules/invite/invite.router.js';
import reminderScheduleRouter from './modules/reminder-schedule/reminder-schedule.router.js';
import attendanceRouter from './modules/attendance/attendance.router.js';
import checkInRouter from './modules/check-in/check-in.router.js';
import authRouter from './modules/auth/auth.router.js';
import memoryHubRouter from './modules/memory-hub/memory-hub.router.js';
import memoryHubDownloadRouter from './modules/memory-hub/memory-hub-download.router.js';
import memoryHubPublicRouter from './modules/memory-hub/memory-hub-public.router.js';
import vendorRouter from './modules/vendor/vendor.router.js';
import vendorAdminRouter from './modules/vendor/vendor-admin.router.js';
import apiKeyAdminRouter from './modules/api-key/api-key.router.js';
import publicApiRouter from './modules/api-key/public-api.router.js';
import subscriptionTierConfigRouter from './modules/subscription-tier-config/subscription-tier-config.router.js';
import rsvpFieldRouter from './modules/rsvp-field/rsvp-field.router.js';
import rsvpResponseRouter from './modules/rsvp-response/rsvp-response.router.js';
import eventProgramRouter from './modules/event-program/event-program.router.js';
import programItemRouter from './modules/program-item/program-item.router.js';
import ticketRouter from './modules/ticket/ticket.router.js';
import ticketSalesRouter from './modules/ticket-sales/ticket-sales.router.js';
import ticketOrderRouter from './modules/ticket-order/ticket-order.router.js';
import ticketingTermsRouter from './modules/ticketing-terms/ticketing-terms.router.js';
import ticketingControlRouter from './modules/ticketing-control/ticketing-control.router.js';
import ticketPurchaseRouter from './modules/ticket-purchase/ticket-purchase.router.js';
import rsvpRouter from './modules/rsvp/rsvp.router.js';
import eventPublicRouter from './modules/event-public/event-public.router.js';
import registrationSettingsRouter from './modules/registration-settings/registration-settings.router.js';
import registrationApprovalRouter from './modules/registration-approval/registration-approval.router.js';
import registrationEmailRouter from './modules/registration-email/registration-email.router.js';
import announcementRouter from './modules/announcement/announcement.router.js';
import geocodingRouter from './modules/geocoding/geocoding.router.js';
import uploadRouter from './modules/upload/upload.router.js';
import paymentAccountRouter from './modules/payment-account/payment-account.router.js';
import paymentWebhookRouter from './modules/payment-webhook/payment-webhook.router.js';
import paymentReconciliationRouter from './modules/payment-reconciliation/payment-reconciliation.router.js';
import subscriptionRouter from './modules/subscription/subscription.router.js';
import paymentLedgerRouter from './modules/payment-ledger/payment-ledger.router.js';
import eventPassRouter from './modules/event-pass/event-pass.router.js';
import eventPassSignalRouter from './modules/event-pass/event-pass-signal.router.js';
import messageCreditRouter from './modules/message-credit/message-credit.router.js';
import invitationDesignRouter from './modules/invitation-design/invitation-design.router.js';
import { adminInvitationStarterRouter, invitationStarterRouter } from './modules/invitation-starter/invitation-starter.router.js';
import featureConfigRouter from './modules/feature-config/feature-config.router.js';
import termsRouter from './modules/terms/terms.router.js';
import systemHealthRouter from './modules/system-health/system-health.router.js';
import feedbackRouter from './modules/feedback/feedback.router.js';
import feedbackAdminRouter from './modules/feedback/feedback-admin.router.js';
import mediaRetentionRouter from './modules/media-retention/media-retention.router.js';
import storageRouter from './modules/storage/storage.router.js';
import storageAdminRouter from './modules/storage/storage-admin.router.js';
import guestDocumentRouter from './modules/guest-document/guest-document.router.js';
import smsDeliveryRouter from './modules/sms-delivery/sms-delivery.router.js';
import { recordSuperAdminWrites } from './modules/admin-audit/admin-audit.middleware.js';
import adminConsoleRouter from './modules/admin-console/admin-console.router.js';
import fulfilmentRequestRouter from './modules/fulfilment-request/fulfilment-request.router.js';
import { auditLogRouter, tenantAuditLogRouter } from './modules/admin-audit/admin-audit.router.js';
import { customTierRouter, tenantCustomTierRouter } from './modules/custom-tier/custom-tier.router.js';
import eventPassTierConfigRouter from './modules/event-pass/event-pass-tier-config.router.js';
import creditPurchaseRouter from './modules/credit-purchase/credit-purchase.router.js';
import creditPriceSettingsRouter from './modules/credit-purchase/credit-price-settings.router.js';
import onceOffRouter from './modules/once-off/once-off.router.js';
import { customTierRequestRouter, adminCustomTierRequestRouter } from './modules/custom-tier/custom-tier-request.router.js';
import { customPlanQuoteRouter, adminCustomPlanPriceRouter, adminCustomPlanQuoteRouter } from './modules/custom-plan-quote/custom-plan-quote.router.js';
import {
  customPlanInvoiceRouter,
  adminCustomPlanBillingSettingsRouter,
  adminCustomPlanInvoiceRouter,
  adminTenantCustomPlanInvoiceRouter,
} from './modules/custom-plan-invoice/custom-plan-invoice.router.js';
import { eventTemplateRouter, eventGrantRouter } from './modules/event-grant/event-grant.router.js';
import { assertSmsProviderConfigValid } from './shared/messaging/sms-provider.js';
import { assertShareUrlConfigValid } from './shared/utils/share-url.util.js';
import { analyticsAdminRouter, analyticsRouter } from './modules/analytics/analytics.router.js';
import dashboardRouter from './modules/dashboard/dashboard.router.js';
import sharePreviewRouter from './modules/share-preview/share-preview.router.js';
import sitemapRouter from './modules/public-website/sitemap.router.js';
import { adminGuideRouter } from './modules/guide/guide.router.js';

// ─────────────────────────────────────────
//  FEATURE FLAGS
//  An unknown name in FEATURES_DISABLED stops the app here, at load,
//  before it can serve a single request with a flag nobody meant to set.
//  See shared/features/feature-flags.ts.
// ─────────────────────────────────────────
assertFeatureConfigValid();

// ─────────────────────────────────────────
//  FRONTEND_BASE_URL
//  Every link this server sends (emails, share links, payment callbacks)
//  is built from it. Missing or not an absolute URL stops the app here,
//  instead of sending "undefined/…" links. See frontend-url.util.ts.
// ─────────────────────────────────────────
assertFrontendUrlConfigured();

// ─────────────────────────────────────────
//  SMS_PROVIDER
//  Unset means no texts are sent; "smsportal" is the one provider. Any
//  other value stops the app here. See shared/messaging/sms-provider.ts.
// ─────────────────────────────────────────
assertSmsProviderConfigValid();

// ─────────────────────────────────────────
//  SHARE_BASE_URL
//  Optional: the share host's origin (share-url.util.ts). Unset or blank
//  keeps today's frontend links; set to anything but an origin stops the
//  app here, before a text carries a broken link.
// ─────────────────────────────────────────
assertShareUrlConfigValid();

const app: Application = express();

// ─────────────────────────────────────────
//  TRUST PROXY
//  Render terminates TLS and proxies every
//  request through one hop before it reaches
//  this app, so Express doesn't see the real
//  client IP by default. `1` trusts exactly
//  that one hop when resolving X-Forwarded-For
//  into req.ip — must be set before any
//  middleware that reads req.ip (rate limiters
//  included). `true` is deliberately avoided:
//  it trusts the entire X-Forwarded-For chain,
//  which a client could pad with spoofed
//  entries.
// ─────────────────────────────────────────
app.set('trust proxy', 1);

// ─────────────────────────────────────────
//  ERROR MONITORING
//  Reports any 5xx a handler sent itself, without the error reaching the
//  global handler below (which reports its own). First, so it sees every
//  response. A no-op without SENTRY_DSN. See shared/monitoring/.
// ─────────────────────────────────────────
app.use(reportUnreportedServerErrors);

// ─────────────────────────────────────────
//  CORS
//  Env-driven allowlist: the frontend's own
//  origin (FRONTEND_BASE_URL's, so each
//  environment's site — dev, staging, prod —
//  is allowed without repeating it) plus
//  ALLOWED_ORIGINS (localhost, extra sites).
//  Both read per request, like frontendUrl().
//  Requests with no Origin header (Postman,
//  curl, server-to-server) are always allowed
//  through — only browser cross-origin
//  requests carry Origin. Any other origin is
//  a 403 (an HttpError, so never a 500 and
//  never reported to Sentry).
// ─────────────────────────────────────────
export const CORS_REFUSED_MESSAGE = "Requests from this website aren't allowed.";

// The rule itself (shared/utils/allowed-origins.util.ts) is shared with the
// public API's keys: a publishable key may only name these origins.
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      callback(new HttpError(403, CORS_REFUSED_MESSAGE));
    }
  },
  credentials: false,
  // Without this, the browser can't read Content-Disposition on a
  // cross-origin response — the guest-import template download falls
  // back to a generic filename instead of the event-specific one the
  // backend actually sets.
  // Retry-After: when a busy server's 503 says to try again.
  exposedHeaders: ['Content-Disposition', 'Retry-After'],
  // How long a browser remembers that it may send a request, instead of
  // asking (an OPTIONS) before nearly every one: 5 seconds unless we say.
  // Ten minutes is the longest Safari allows. The request itself still has
  // its origin checked, every time.
  maxAge: 600,
}));

// Too busy for another request: it waits its turn, or gets a quick 503,
// before its body is even read.
app.use(waitAtTheDoor);

// ─────────────────────────────────────────
//  BODY PARSERS
// ─────────────────────────────────────────
// `verify` stashes the exact raw bytes of every request body onto
// req.rawBody as it parses — needed so payment-webhook.router.ts can
// verify Paystack's HMAC signature against the real bytes sent, not a
// re-serialised copy. See raw-body.middleware.ts.
app.use(express.json({ limit: `${REQUEST_BODY_LIMIT_MB}mb`, verify: captureRawBody }));
app.use(express.urlencoded({ extended: true, limit: `${REQUEST_BODY_LIMIT_MB}mb` }));
// A body that isn't valid JSON is a coded 400, one over the limit a coded
// 413; neither is a 500.
app.use(rejectBodyParseErrors);

// The super admin audit log's catch-all: every SUPER_ADMIN write that
// succeeds and wasn't already recorded by its service is recorded after the
// response (admin-audit.middleware.ts). Before every router, so it sees them
// all.
app.use('/api', recordSuperAdminWrites);

// ─────────────────────────────────────────
//  HEALTH CHECK
// ─────────────────────────────────────────
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'e-velope API',
    timestamp: new Date().toISOString(),
  });
});

// ─────────────────────────────────────────
//  ROUTES
//
//  Nested routers (event-day, invite) are
//  mounted under their parent event route
//  so that :eventId is available via
//  mergeParams in the child router.
//
//  Route structure:
//  /api/tenants
//  /api/users
//  /api/events
//  /api/events/:eventId/full (the wizard's edit mode — the whole event at once)
//  /api/events/:eventId/days
//  /api/events/:eventId/guests
//  /api/events/:eventId/invites
//  /api/events/:eventId/reminder-schedules (reminders sent on a schedule)
//  /api/events/:eventId/check-in (day-of check-in — per event day)
//  /api/events/:eventId/rsvp-fields
//  /api/events/:eventId/program
//  /api/events/:eventId/program/:programId/items
//  /api/events/:eventId/tickets
//  /api/events/:eventId/memory-hub
//  /api/events/:eventId/memory-hub/download (zip links for every approved item)
//  /api/events/:eventId/registration-settings (public events' registration rules)
//  /api/events/:eventId/registrations (approving public registrations)
//  /api/event-drafts/current
//  /api/invites/:inviteId/rsvp-responses
//  /api/ticket-purchases
//  /api/memory-hub (public view by shareToken)
//  /api/rsvp (public — validate/:token, submit)
//  /api/public-events (public — view + register by shareToken)
//  /api/guests
//  /api/events/calendar (the organisation's events by date, eventCalendar)
//  /api/calendar (every activity the caller sees, by date, eventCalendar)
//  /api/activities (one activity: custom ones made and changed, members, its budget)
//  /api/activities/:activityId/todos (its to-do list)
//  /api/todos (to-dos across activities: the caller's, and those they manage)
//  /api/money (money across activities: the summary, the export, categories)
//  /api/attendance
//  /api/vendors
//  /api/geocoding (address search — HERE proxy)
//  /api/payments/subaccount (tenant admin — Paystack subaccount onboarding)
//  /api/payments/webhook (public — Paystack calls this)
//  /api/config/features (public — which optional features are on)
//  /api/config/ticket-commission (public — the public plans' ticket commission)
//  /api/config/plans (public — the standard plans' prices and which are sold)
//  /api/config/credit-prices (public — the prices of extra credits)
//
//  A switched-off feature's routes 404 through requireFeature
//  (shared/middleware/feature.middleware.ts), applied inside each
//  feature's own router.
// ─────────────────────────────────────────
app.use('/api/tenants', tenantRouter);
app.use('/api/users', userRouter);
// Team invitation lookup/accept — public, token-authenticated (user-invite-public.router.ts)
app.use('/api/team-invites', userInvitePublicRouter);
app.use('/api/guests', guestRouter);
app.use('/api/attendance', attendanceRouter);

// Event router with nested children
// The events calendar, before the event router so /:id never takes "calendar".
app.use('/api/events/calendar', eventCalendarRouter);
// EG-84: activities, under the same feature switch and plan setting.
app.use('/api/calendar', calendarRouter);
app.use('/api/activities/:activityId/todos', activityTodoRouter);
app.use('/api/todos', todoListsRouter);
app.use('/api/activities', activityBudgetRouter);
app.use('/api/activities', activityRouter);
app.use('/api/money', moneyRouter);
// EG-87: the organisation dashboard's numbers, each role its own sections.
app.use('/api/dashboard', dashboardRouter);
app.use('/api/events', eventRouter);
app.use('/api/events/:eventId/full', eventFullUpdateRouter);
app.use('/api/events/:eventId/days', eventDayRouter);
app.use('/api/events/:eventId/guests', guestEventRouter);
app.use('/api/events/:eventId/invites', inviteRouter);
app.use('/api/events/:eventId/reminder-schedules', reminderScheduleRouter);
app.use('/api/events/:eventId/check-in', checkInRouter);
app.use('/api/events/:eventId/rsvp-fields', rsvpFieldRouter);
app.use('/api/events/:eventId/program', eventProgramRouter);
app.use('/api/events/:eventId/program/:programId/items', programItemRouter);
app.use('/api/events/:eventId/tickets', ticketRouter);
app.use('/api/events/:eventId/ticket-sales', ticketSalesRouter);
app.use('/api/events/:eventId/pass', eventPassRouter);
app.use('/api/events/:eventId/invitation-design', invitationDesignRouter);
// Starter designs: the published ones for organisers' pickers (STEERING
// "Invitation designs: starter designs"); the super admin's are below.
app.use('/api/invitation-starters', invitationStarterRouter);
app.use('/api/events/:eventId/registration-settings', registrationSettingsRouter);
app.use('/api/events/:eventId/registrations', registrationApprovalRouter);
app.use('/api/events/:eventId/registration-emails', registrationEmailRouter);
app.use('/api/events/:eventId/announcements', announcementRouter);
app.use('/api/events/:eventId/feedback', feedbackRouter);
app.use('/api/events/:eventId/documents', guestDocumentRouter);
app.use('/api/event-drafts', eventDraftRouter);
app.use('/api/invites/:inviteId/rsvp-responses', rsvpResponseRouter);
app.use('/api/ticket-purchases', ticketPurchaseRouter);
// Ticket sales Round B: public checkout and orders (no sign-in).
app.use('/api/ticket-orders', ticketOrderRouter);
// Ticket 9, Round B: the organisation's Ticketing Terms.
app.use('/api/ticketing-terms', ticketingTermsRouter);

// ─────────────────────────────────────────
//  AUTH ROUTES
// ─────────────────────────────────────────
app.use('/api/auth', authRouter);

// ─────────────────────────────────────────
//  TERMS OF SERVICE (authenticated; reachable before the current Terms
//  are accepted, which every other authenticated route requires)
//  /api/terms/status  GET
//  /api/terms/accept  POST
// ─────────────────────────────────────────
app.use('/api/terms', termsRouter);

// ─────────────────────────────────────────
//  MEMORY HUB ROUTES
// ─────────────────────────────────────────
app.use('/api/events/:eventId/memory-hub/download', memoryHubDownloadRouter);
app.use('/api/events/:eventId/memory-hub', memoryHubRouter);
app.use('/api/memory-hub', memoryHubPublicRouter);

// ─────────────────────────────────────────
//  VENDOR ROUTES
// ─────────────────────────────────────────
app.use('/api/vendors', vendorRouter);
//  ────────────────────────────────────────
//  SUBSCRIPTION TIER CONFIG ROUTES
//  ────────────────────────────────────────
app.use('/api/subscription-tiers', subscriptionTierConfigRouter);

// ─────────────────────────────────────────
//  RSVP ROUTES (public — no auth)
// ─────────────────────────────────────────
app.use('/api/rsvp', rsvpRouter);

// ─────────────────────────────────────────
//  PUBLIC EVENT REGISTRATION (public — no auth)
//  /api/public-events/:shareToken           GET  — public event view
//  /api/public-events/:shareToken/register  POST — self-register a guest
// ─────────────────────────────────────────
app.use('/api/public-events', eventPublicRouter);

// ─────────────────────────────────────────
//  GEOCODING ROUTES (authenticated, not tenant-scoped)
// ─────────────────────────────────────────
app.use('/api/geocoding', geocodingRouter);

// ─────────────────────────────────────────
//  UPLOAD ROUTES (signed direct-to-Cloudinary uploads)
// ─────────────────────────────────────────
app.use('/api/uploads', uploadRouter);

// ─────────────────────────────────────────
//  STORAGE (storage module; STEERING "Storage")
//  /api/storage/files/release        — an organiser drops an unsaved upload
//  /api/storage/files/guest-release  — a guest drops theirs (invite token)
//  /api/storage/cloudinary/notifications — Cloudinary's signed upload
//    notification (public; the signature is the authentication)
// ─────────────────────────────────────────
app.use('/api/storage', storageRouter);

// ─────────────────────────────────────────
//  PAYMENTS ROUTES
//  /api/payments/subaccount         — tenant admin subaccount onboarding
//  /api/payments/subaccount/banks   — bank list for the onboarding form
//  /api/payments/webhook            — public, unauthenticated (Paystack calls this — both ticketing and subscription events)
//  /api/subscriptions               — tenant admin subscription billing (Subscription Billing batch)
//  /api/billing-history             — tenant admin read-only view of their subscription ledger entries
//  /api/events/:eventId/pass        — one-off Event Pass + per-event SMS bundle purchase/status (Event Pass batch)
//  /api/event-passes/signal         — tenant-wide repeat-purchase signal (Event Pass batch)
//  /api/admin/payments              — SUPER_ADMIN: ledger, mismatches, reconciliation runs (payments release 1)
// ─────────────────────────────────────────
app.use('/api/admin/payments', paymentReconciliationRouter);
app.use('/api/payments/subaccount', paymentAccountRouter);
app.use('/api/payments/webhook', paymentWebhookRouter);
// SMSPortal's delivery reports — public, signed (sms-delivery.service.ts)
app.use('/api/sms/delivery-reports', smsDeliveryRouter);
app.use('/api/subscriptions', subscriptionRouter);
app.use('/api/billing-history', paymentLedgerRouter);
app.use('/api/event-passes', eventPassSignalRouter);
// Ticket 14, Round 7: buying extra credits (tenant admins and the creator).
// Mounted before /api/credits, whose event-admin gate would let event
// admins this far; the purchase routes check the buyer themselves.
app.use('/api/credits/purchase', creditPurchaseRouter);
// Ticket 14, Round 5: the organisation's invitation credits.
app.use('/api/credits', messageCreditRouter);
// Ticket 14, Round 8: once-off plans (they replace Event Passes).
app.use('/api/once-offs', onceOffRouter);

// ─────────────────────────────────────────
//  PUBLIC CONFIG
//  /api/config/features — public, no auth; see feature-config.router.ts
// ─────────────────────────────────────────
app.use('/api/config', featureConfigRouter);

// ─────────────────────────────────────────
//  SYSTEM HEALTH (super admin only; anyone else gets the global 404)
//  /api/admin/system/errors — Sentry issues for both projects, plus health
// ─────────────────────────────────────────
app.use('/api/admin/system', systemHealthRouter);

// ─────────────────────────────────────────
//  FEEDBACK (super admin only; anyone else gets the global 404)
//  /api/admin/feedback — every event's feedback, shareable photos, CSV
// ─────────────────────────────────────────
app.use('/api/admin/feedback', feedbackAdminRouter);

// ─────────────────────────────────────────
//  THE SUPER ADMIN CONSOLE (read only; super admin only, anyone else gets
//  the global 404). STEERING "Super admin console".
//  /api/admin/stats, /api/admin/users, /api/admin/events,
//  /api/admin/events/:eventId, /api/admin/events/:eventId/guests
//  Guards are per route, so other /api/admin/* paths pass through.
// ─────────────────────────────────────────
app.use('/api/admin', adminConsoleRouter);
app.use('/api/admin', vendorAdminRouter);
// SMS fulfilment requests (Ticket 14, Round 7b): /api/admin/fulfilment-requests/processing,
// /api/admin/fulfilment-requests/:id/mark-replenished,
// /api/admin/tenants/:tenantId/fulfilment-requests. Per-route guards.
app.use('/api/admin', fulfilmentRequestRouter);

// ─────────────────────────────────────────
//  ARCHIVED-EVENT MEDIA (super admin only; anyone else gets the global 404)
//  /api/admin/events/:eventId/media-purge — delete an archived event's
//  Memory Hub media now (media-retention.service.ts)
// ─────────────────────────────────────────
app.use('/api/admin/events', mediaRetentionRouter);

// ─────────────────────────────────────────
//  STORAGE RECONCILIATION (super admin only; anyone else gets the global 404)
//  /api/admin/storage/reconciliations — the weekly report of this
//  environment's Cloudinary files against their records; never deletes
// ─────────────────────────────────────────
app.use('/api/admin/storage', storageAdminRouter);

// ─────────────────────────────────────────
//  CUSTOM TIERS (STEERING "Custom tiers")
//  /api/admin/custom-tiers                   — the super admin's own tiers
//  /api/admin/tenants/:tenantId/custom-tier  — assign one to a tenant, or take it off
//  /api/admin/tenants/:tenantId/audit-log    — the super admin audit log, per tenant
//  /api/admin/audit-log                      — the whole audit log
//  Behind customTiers:
//  /api/custom-tier-requests                 — a tenant asks for a custom tier
//  /api/admin/custom-tier-requests           — the super admin's list and replies
//  /api/custom-plan-quotes                   — a tenant's quotes: accept and pay, decline (Ticket 22)
//  /api/admin/custom-plan-prices             — the custom plan price list (Ticket 22)
//  /api/admin/custom-plan-quotes             — the calculator, sending and withdrawing quotes (Ticket 22)
//  /api/custom-plan-invoices                 — a tenant's invoices, and the pay link (Ticket 22, Round 3)
//  /api/admin/custom-plan-billing-settings   — the issuer's details and the grace days (Round 3)
//  /api/admin/custom-plan-invoices           — every invoice, void (Round 3)
//  /api/admin/tenants/:tenantId/custom-plan-invoices — Send invoice (Round 3)
//  /api/admin/event-templates                — event templates (internal organisation)
//  /api/admin/event-grants                   — granting a template to tenants
//  Super admin routes give anyone else the global 404.
// ─────────────────────────────────────────
app.use('/api/admin/custom-tiers', customTierRouter);
// Event Pass tiers' own settings (Ticket 9, Round A2): the ticket commission.
app.use('/api/admin/event-pass-tiers', eventPassTierConfigRouter);
// Ticket 14, Round 7: the prices and minimums of extra credits.
app.use('/api/admin/credit-prices', creditPriceSettingsRouter);
app.use('/api/admin/tenants/:tenantId/custom-tier', tenantCustomTierRouter);
app.use('/api/admin/tenants/:tenantId/audit-log', tenantAuditLogRouter);
// Ticket 9, Round B: pause sales, block paid events, restrict.
app.use('/api/admin/tenants/:tenantId/ticketing-controls', ticketingControlRouter);
app.use('/api/admin/audit-log', auditLogRouter);
app.use('/api/custom-tier-requests', customTierRequestRouter);
app.use('/api/admin/custom-tier-requests', adminCustomTierRequestRouter);
// Ticket 22: custom plan quotes, their price list, accept and pay.
app.use('/api/custom-plan-quotes', customPlanQuoteRouter);
app.use('/api/admin/custom-plan-prices', adminCustomPlanPriceRouter);
app.use('/api/admin/custom-plan-quotes', adminCustomPlanQuoteRouter);
// Round 3: monthly invoices, the pay link, the billing settings.
app.use('/api/custom-plan-invoices', customPlanInvoiceRouter);
app.use('/api/admin/custom-plan-billing-settings', adminCustomPlanBillingSettingsRouter);
app.use('/api/admin/custom-plan-invoices', adminCustomPlanInvoiceRouter);
app.use('/api/admin/tenants/:tenantId/custom-plan-invoices', adminTenantCustomPlanInvoiceRouter);
app.use('/api/admin/event-templates', eventTemplateRouter);
app.use('/api/admin/event-grants', eventGrantRouter);
// Starter designs, made and published by the super admin (global 404 for anyone else).
app.use('/api/admin/invitation-starters', adminInvitationStarterRouter);
// The public API's keys (Ticket 18): made, listed and revoked by the super
// admin, every change audited (global 404 for anyone else).
app.use('/api/admin/api-keys', apiKeyAdminRouter);
// The Get Started Guide's folders and videos (Ticket 19), super admin only;
// the website reads them at /public/v1/guide.
app.use('/api/admin/guide', adminGuideRouter);

// ─────────────────────────────────────────
//  PUBLIC ANALYTICS (Ticket 18, Round 5; publicWebsite)
//  /api/analytics/{summary,events/:id,vendors/:id} — an organisation's own
//  numbers, scoped by role; /api/admin/analytics — every organisation's
//  (global 404 for anyone but a super admin). Counted by /public/v1, the
//  share links and vendor discovery: src/modules/analytics/.
// ─────────────────────────────────────────
app.use('/api/analytics', analyticsRouter);
app.use('/api/admin/analytics', analyticsAdminRouter);

// ─────────────────────────────────────────
//  THE PUBLIC API (Ticket 18; publicWebsite)
//  /public/v1/* — e-velope's public website reads public data here with an
//  API key (the X-Api-Key header), never by signing in. Every route is
//  behind api-key.middleware.ts: a valid, unrevoked key, a publishable key
//  only from its allowed origins, rate-limited per key. Browser calls also
//  pass the CORS check above, so only e-velope's own sites reach it.
//  POST /public/v1/track (the analytics beacon) alone writes, and has its
//  own gate. Before the share links' root router.
// ─────────────────────────────────────────
app.use('/public/v1', publicApiRouter);

// ─────────────────────────────────────────
//  THE WEBSITE'S SITEMAP (Ticket 19)
//  /sitemaps/website.xml — public, for search engines; the website's
//  robots.txt names it on the share host. Before the share links' root router.
// ─────────────────────────────────────────
app.use('/sitemaps', sitemapRouter);

// ─────────────────────────────────────────
//  SHARE LINKS (the share host, SHARE_BASE_URL)
//  /r/:code (a text's short link) and /e/:shareToken (a public event's
//  link): the event's link preview, then on to the frontend. /v/:name (a
//  vendor's public page, Ticket 21): the vendor's preview, likewise. At the root,
//  not under /api: these are the links people paste. STEERING "Link
//  previews".
// ─────────────────────────────────────────
app.use('/', sharePreviewRouter);

// ─────────────────────────────────────────
//  404 HANDLER
// ─────────────────────────────────────────
app.use((_req: Request, res: Response) => {
  res.status(404).json(ROUTE_NOT_FOUND_BODY);
});


// ─────────────────────────────────────────
//  GLOBAL ERROR HANDLER
//
//  An HttpError's message was written for the person reading it and is
//  sent as-is. ANYTHING else (a Prisma error, a TypeError, a bare Error)
//  gets one generic message in every environment: its text can carry
//  model and column names, query arguments, connection details or stack
//  fragments. This used to depend on NODE_ENV === 'production', which
//  leaked the raw text wherever NODE_ENV was anything else (dev, test,
//  or simply unset). The full error, stack included, is logged here,
//  server-side only.
// ─────────────────────────────────────────
export const GENERIC_ERROR_MESSAGE = 'Something went wrong on our side. Please try again in a moment.';

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  // Waited for a database connection and got none: busy, not broken.
  if (isNoConnectionError(err) && !res.headersSent) {
    sendBusy(res, 'gaveUp');
    return;
  }
  // Every unexpected error and every 5xx goes to Sentry; an HttpError
  // below 500 is an expected refusal and does not (error-reporting.ts).
  reportError(err, req, res);

  if (err instanceof HttpError) {
    console.error(`[ERROR] ${err.message}`);
    res.status(err.statusCode).json({
      status: 'error',
      message: err.message,
      ...(err.code !== undefined && { code: err.code }),
      ...(err.details !== undefined && { details: err.details }),
    });
    return;
  }

  console.error('[ERROR] unhandled', err);
  res.status(500).json({
    status: 'error',
    message: GENERIC_ERROR_MESSAGE,
  });
});

export default app;