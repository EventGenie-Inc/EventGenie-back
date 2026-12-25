import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { sendEmail, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { seatLockoutService } from '../user/seat-lockout.service.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { planDisplayName } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { recordQuoteChange } from '../custom-plan-quote/custom-plan-quote.service.js';
import { QUOTE_EVENT_ACTIONS } from '../custom-plan-quote/custom-plan-quote.types.js';
import { customPlanInvoiceService, tenantAdminEmails } from './custom-plan-invoice.service.js';
import {
  buildAdminFellBackEmail,
  buildAdminInvoiceNotSentEmail,
  buildAdminGraceStartedEmail,
  buildDueSoonEmail,
  buildGraceLastDayEmail,
  buildGraceStartedEmail,
  type OpenInvoiceFacts,
} from './custom-plan-invoice-email.util.js';
import { BILLING_NOTICE_KINDS as KINDS, BILLING_SYSTEM_ACTOR, DUE_SOON_DAYS, LAST_DAY_HOURS } from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  GRACE AND FALLING BACK (Ticket 22, Round 3)
//
//  The plan itself needs no job: a billed custom plan is the organisation's
//  plan until its grace end (effective-plan.util.ts's isCustomTierCurrent),
//  and from that moment every plan-gated read gives the plan underneath
//  (its subscription, or Free): the website listings, the vendor public
//  page, the limits. Nothing is deleted; a payment moves the dates on and
//  everything comes back.
//
//  This sweep (run hourly with the custom tier sweep, startCustomTierSweeps)
//  sends what people need to hear and records what happened, each once per
//  organisation and end date (CustomPlanBillingNotice, claimed BEFORE
//  sending, so two sweeps at once never both send; safe to run twice):
//   - INVOICE_DUE_SOON, within 3 days before the end date: the tenant admins
//     (the open invoice and its pay link, if one was sent);
//   - GRACE_STARTED, from the end date: audited (CUSTOM_PLAN_GRACE_STARTED,
//     by the system) and, while still in grace, the tenant admins and the
//     admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC);
//   - GRACE_LAST_DAY, in the last 24 hours of grace: the tenant admins;
//   - FELL_BACK, from the grace end: audited (CUSTOM_PLAN_FELL_BACK, the
//     plan it fell back to), the admin addresses told, then the seat drop
//     rule (members over the plan's seats locked out, the creator emailed).
//  A sweep that runs late skips the emails whose moment has passed (no
//  "due soon" after the end date), never the records. A payment moves the
//  end date, so the next month gets its own notices.
// ─────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// A plan that fell back longer ago than this is left alone (already
// recorded, or the sweep was off for a month).
const LOOK_BACK_MS = 30 * DAY_MS;

type Kind = (typeof KINDS)[keyof typeof KINDS];

// Claimed once per organisation, kind and end date: whether this sweep won.
const claim = async (tenantId: string, kind: Kind, endsAt: Date, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<boolean> =>
  (await db.customPlanBillingNotice.createMany({ data: [{ tenantId, kind, endsAt }], skipDuplicates: true })).count === 1;

const sendAll = async (emails: (OutgoingEmail | null)[], label: string): Promise<number> => {
  let sent = 0;
  for (const email of emails) {
    if (!email) continue;
    const result = await sendEmail(email);
    if (result.ok) sent++;
    else console.error(`[custom plan billing] the ${label} email failed: ${result.reason}`);
  }
  return sent;
};

export interface BillingSweepResult {
  dueSoon: number;
  invoiceNotSent: number;
  graceStarted: number;
  lastDay: number;
  fellBack: number;
}

export const customPlanBillingNoticeService = {
  // `tenantIds`: only these (tests run it scoped to their own tenants).
  sweep: async (now: Date = new Date(), { tenantIds }: { tenantIds?: string[] } = {}): Promise<BillingSweepResult> => {
    const result: BillingSweepResult = { dueSoon: 0, invoiceNotSent: 0, graceStarted: 0, lastDay: 0, fellBack: 0 };
    const tenants = await prisma.tenant.findMany({
      where: {
        customTierId: { not: null },
        customTierEndsAt: { not: null, lte: new Date(now.getTime() + DUE_SOON_DAYS * DAY_MS) },
        customTierGraceEndsAt: { not: null, gt: new Date(now.getTime() - LOOK_BACK_MS) },
        isInternal: false,
        ...(tenantIds && { id: { in: tenantIds } }),
      },
      select: { id: true },
    });
    for (const { id } of tenants) {
      try {
        await customPlanBillingNoticeService.sweepOne(id, now, result);
      } catch (err) {
        console.error(`[custom plan billing] sweep failed for tenant ${id}:`, err);
        reportError(err);
      }
    }
    return result;
  },

  sweepOne: async (tenantId: string, now: Date, result: BillingSweepResult): Promise<void> => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const endsAt = tenant.customTierEndsAt;
    const graceEndsAt = tenant.customTierGraceEndsAt;
    if (!tenant.customTierId || !endsAt || !graceEndsAt) return;
    const tier = await prisma.customTier.findUniqueOrThrow({ where: { id: tenant.customTierId }, select: { name: true } });
    const quote = await prisma.customPlanQuote.findFirst({ where: { tenantId, customTierId: tenant.customTierId, status: 'PAID' }, select: { id: true, number: true, tenantId: true } });
    const open = await customPlanInvoiceService.openInvoiceOf(tenantId, tenant.customTierId);
    const invoice: OpenInvoiceFacts | null = open;
    const toAdmins = async (build: (to: string) => OutgoingEmail) => (await tenantAdminEmails(tenantId)).map(build);
    const facts = { endsAt, graceEndsAt, customTierId: tenant.customTierId, customTierName: tier.name, openInvoice: open ? { id: open.id, number: open.number } : null };
    // Claimed, audited (by the system) and in the quote's history, together.
    const claimAndRecord = (
      kind: Kind,
      audit: (typeof ADMIN_AUDIT_ACTIONS)['CUSTOM_PLAN_GRACE_STARTED' | 'CUSTOM_PLAN_FELL_BACK'],
      action: (typeof QUOTE_EVENT_ACTIONS)['GRACE_STARTED' | 'FELL_BACK'],
      details: Record<string, unknown>
    ): Promise<boolean> =>
      prisma.$transaction(async (tx) => {
        if (!(await claim(tenantId, kind, endsAt, tx))) return false;
        await adminAuditService.record({ actorUserId: BILLING_SYSTEM_ACTOR, tenantId, action: audit, details }, tx);
        if (quote) await recordQuoteChange(tx, quote, { from: null, to: null, action, actorUserId: null, details });
        return true;
      });

    // 3 days before the end date, unpaid.
    if (now < endsAt && now.getTime() >= endsAt.getTime() - DUE_SOON_DAYS * DAY_MS && (await claim(tenantId, KINDS.DUE_SOON, endsAt))) {
      await sendAll(await toAdmins((to) => buildDueSoonEmail({ to, organisationName: tenant.name, endsAt, invoice })), 'due soon');
      result.dueSoon++;
    }
    // When it runs with no invoice sent for the next period: the admin
    // addresses, once per period (Levy, 25 Dec).
    if (
      !open &&
      now < endsAt &&
      now.getTime() >= endsAt.getTime() - DUE_SOON_DAYS * DAY_MS &&
      (await claim(tenantId, KINDS.INVOICE_NOT_SENT, endsAt))
    ) {
      await sendAll([buildAdminInvoiceNotSentEmail({ organisationName: tenant.name, tenantId, tierName: tier.name, endsAt })], 'invoice not sent');
      result.invoiceNotSent++;
    }

    // The grace period starts at the end date.
    if (
      now >= endsAt &&
      (await claimAndRecord(KINDS.GRACE_STARTED, ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_GRACE_STARTED, QUOTE_EVENT_ACTIONS.GRACE_STARTED, { ...facts, recordedLate: now >= graceEndsAt }))
    ) {
      if (now < graceEndsAt) {
        await sendAll(
          [
            ...(await toAdmins((to) => buildGraceStartedEmail({ to, organisationName: tenant.name, graceEndsAt, invoice }))),
            buildAdminGraceStartedEmail({ organisationName: tenant.name, tenantId, tierName: tier.name, endsAt, graceEndsAt, invoice: open }),
          ],
          'grace started'
        );
      }
      result.graceStarted++;
    }

    // Its last day.
    if (now < graceEndsAt && now.getTime() >= graceEndsAt.getTime() - LAST_DAY_HOURS * HOUR_MS && (await claim(tenantId, KINDS.GRACE_LAST_DAY, endsAt))) {
      await sendAll(await toAdmins((to) => buildGraceLastDayEmail({ to, organisationName: tenant.name, graceEndsAt, invoice })), 'last day');
      result.lastDay++;
    }

    // The grace period over, unpaid: on the plan underneath (as every read
    // already says).
    const underneath = now >= graceEndsAt ? await resolveTenantPlan(tenant, now) : null;
    if (
      underneath &&
      (await claimAndRecord(KINDS.FELL_BACK, ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_FELL_BACK, QUOTE_EVENT_ACTIONS.FELL_BACK, { ...facts, planUnderneath: planDisplayName(underneath.name) }))
    ) {
      await sendAll([buildAdminFellBackEmail({ organisationName: tenant.name, tenantId, tierName: tier.name, graceEndsAt, planUnderneath: planDisplayName(underneath.name), invoice: open })], 'fell back');
      await seatLockoutService.applySeatDropSafely(tenantId, { notifyCreator: true });
      result.fellBack++;
    }
  },
};
