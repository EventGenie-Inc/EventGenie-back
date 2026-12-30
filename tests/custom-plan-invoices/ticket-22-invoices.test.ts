import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type CustomPlanBillingSettings, type CustomPlanPrice } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, acceptAllEmails, type SentEmail } from '../helpers/sent-emails.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { withPaymentContext } from '../../src/modules/payment-webhook/payment-context.util.js';
import { customPlanQuotePaymentService } from '../../src/modules/custom-plan-quote/custom-plan-quote-payment.service.js';
import { customPlanInvoiceService } from '../../src/modules/custom-plan-invoice/custom-plan-invoice.service.js';
import { customPlanBillingNoticeService } from '../../src/modules/custom-plan-invoice/custom-plan-billing-notice.service.js';
import { nextDocumentNumber, sastYearOf } from '../../src/shared/utils/document-number.util.js';
import { resolvePlanIdentity, resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { addCalendarMonths } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { vendorPageService } from '../../src/modules/vendor-page/vendor-page.service.js';
import { discoverVendor } from '../../src/modules/vendor/vendor-discovery.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { seatLockoutService } from '../../src/modules/user/seat-lockout.service.js';
import { expectSafeToRepeat } from '../payments/safe-to-repeat.js';

// ─────────────────────────────────────────
//  Ticket 22, Round 3: MONTHLY INVOICES, GRACE AND FALLING BACK
//
//  - the invoice settings (required before sending, audited) and the
//    numbers (EVL-INV-YYYY-NNNN, gap-free: concurrency, a rollback, the
//    counter's lock);
//  - Send invoice: the next period exactly, one open per organisation, an
//    amount change needing a reason, roles refused, the email with its PDF;
//  - paying on time, in grace and after falling back (the same tier
//    extended, or restored for a month from the payment), a duplicate and a
//    void invoice's payment (refund needed);
//  - the sweep: due soon, grace started, last day, fell back, each once;
//  - every plan-gated read following the fallback at once and back on
//    payment, nothing deleted;
//  - vendor-only plans (no events); the Round 1 invoice backfill.
// ─────────────────────────────────────────

const ADMIN_ADDRESS = 'admin@e-velope.co.za';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const tenantIds: string[] = [];
const extraUsers: string[] = [];
let superAdmin: Actor;
let savedPrices: CustomPlanPrice[] = [];
let savedSettings: CustomPlanBillingSettings | null = null;
let restoreTiers: () => Promise<void>;

const ISSUER = {
  legalName: 'MashWare (Pty) Ltd',
  registrationNumber: '2020/123456/07',
  address: '1 Test Road, Cape Town, 8001',
  contactEmail: 'billing@test.invalid',
  bankingDetails: 'Test Bank, account 000111222',
  footerNote: 'Thank you for your business.',
};

interface Org {
  tenantId: string;
  admin: Actor;
  eventAdmin: Actor;
  vendorAdmin: Actor;
}

const org = async (name = `Invoices ${randomUUID().slice(0, 8)}`): Promise<Org> => {
  const tenant = await createTenant(name);
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id, subscriptionTier: 'FREE' } });
  return { tenantId: tenant.id, admin, eventAdmin: await createActor('EVENT_ADMIN', tenant.id), vendorAdmin: await createActor('EVENT_VENDOR', tenant.id) };
};

const as = (actor: Actor) => headersFor(actor);
const tenantRow = (o: Org) => prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
const auditOf = (tenantId: string, action: string) => prisma.adminAuditEntry.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
const invoicesOf = (o: Org) => prisma.customPlanInvoice.findMany({ where: { tenantId: o.tenantId }, orderBy: { issuedAt: 'asc' } });
const valueOf = (n: string) => Number(n.split('-').pop());
const actorOf = (a: Actor) => ({ id: a.id, role: a.role, tenantId: a.tenantId });

interface Billed extends Org {
  quote: { id: string; number: string };
  customTierId: string;
}

// An organisation on a custom plan from a paid quote (R1,500 a month).
// `paidAt`: when the first payment is confirmed (real time if left out).
const billedOrg = async (opts: { paidAt?: Date; features?: string[]; limits?: Record<string, number | null> } = {}): Promise<Billed> => {
  const o = await org();
  const sent = await request(app)
    .post('/api/admin/custom-plan-quotes')
    .set(as(superAdmin))
    .send({
      tenantId: o.tenantId,
      features: opts.features ?? ['emailEnabled'],
      limits: opts.limits ?? { maxSeats: 5, maxEvents: 3 },
      finalCents: 150_000,
      adjustmentReason: 'Launch price',
    });
  expect(sent.status, JSON.stringify(sent.body)).toBe(201);
  const accepted = await request(app).post(`/api/custom-plan-quotes/${sent.body.data.id}/accept`).set(as(o.admin)).send({});
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: accepted.body.data.paymentId } });
  const data = fakePaystack.pay(payment.paymentRef!);
  if (opts.paidAt) {
    const at = opts.paidAt;
    expect((await withPaymentContext('webhook', data, (ctx) => customPlanQuotePaymentService.confirmWithinTransaction(ctx, payment.paymentRef!, at))).outcome).toBe('confirmed');
  } else {
    expect((await sendWebhook('charge.success', data)).status).toBe(200);
  }
  const quote = await prisma.customPlanQuote.findUniqueOrThrow({ where: { id: sent.body.data.id } });
  expect(quote.status).toBe('PAID');
  return { ...o, quote: { id: quote.id, number: quote.number }, customTierId: quote.customTierId! };
};

const sendInvoice = (o: Org, body: object = {}, actor: Actor = superAdmin) =>
  request(app).post(`/api/admin/tenants/${o.tenantId}/custom-plan-invoices`).set(as(actor)).send(body);

// Starts the invoice's checkout (as its tenant admin) and confirms it at
// `now` (the webhook's real time if left out).
const payInvoice = async (o: Org, invoiceId: string, now?: Date) => {
  const started = await request(app).post(`/api/custom-plan-invoices/${invoiceId}/pay`).set(as(o.admin)).send({});
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return confirm(started.body.data.paymentId as string, now);
};
const confirm = async (paymentId: string, now?: Date) => {
  const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: paymentId } });
  const data = fakePaystack.pay(payment.paymentRef!);
  if (now) {
    await withPaymentContext('webhook', data, (ctx) => customPlanQuotePaymentService.confirmWithinTransaction(ctx, payment.paymentRef!, now));
  } else {
    expect((await sendWebhook('charge.success', data)).status).toBe(200);
  }
  return prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: paymentId } });
};

const refundAlerts = (number: string) => sentEmails().filter((m) => m.to === ADMIN_ADDRESS && m.subject.includes(`Refund needed: invoice ${number}`));
const billingAdminEmails = (subject: string) => sentEmails().filter((m) => m.to === ADMIN_ADDRESS && m.subject === `[e-velope billing] ${subject}`);
const to = (address: string) => sentEmails().filter((m) => m.to === address);
const pdfText = async (bytes: Buffer) => (await pdfPagesOf(bytes)).flatMap((p) => p.text).join('\n');
const attachedPdf = (mail: SentEmail) => Buffer.from(mail.attachments!.find((a) => a.filename.endsWith('.pdf'))!.content, 'base64');

// Splits a migration's statements, keeping a DO $$ … $$ block whole.
const statementsOf = (sql: string): string[] => {
  const out: string[] = [];
  let current = '';
  let inBlock = false;
  for (const line of sql.split(/\r?\n/)) {
    if (!inBlock && line.trim().startsWith('--')) continue;
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBlock = !inBlock;
    if (!inBlock && line.trim().endsWith(';')) {
      if (current.trim()) out.push(current.trim().replace(/;$/, ''));
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
};

const completeSettings = () =>
  prisma.customPlanBillingSettings.upsert({ where: { id: 'default' }, create: { id: 'default', ...ISSUER, graceDays: 5 }, update: { ...ISSUER, graceDays: 5 } });

beforeAll(async () => {
  acceptAllEmails();
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUsers.push(superAdmin.id);
  savedPrices = await prisma.customPlanPrice.findMany();
  savedSettings = await prisma.customPlanBillingSettings.findUnique({ where: { id: 'default' } });
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  clearSentEmails();
  restoreTiers = await saveTierConfigs(['FREE']);
  await writeTierConfig('FREE', {
    maxSeats: 3, maxEvents: 1, smsEnabled: false, maxSmsPerMonth: 0, emailCredits: 50,
    vendorMarketplace: false, vendorPublicPage: false, publicVendorListing: false,
  });
  await prisma.customPlanPrice.deleteMany();
  await completeSettings();
}, 60_000);

afterEach(async () => {
  acceptAllEmails();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await restoreTiers();
}, 60_000);

afterAll(async () => {
  await prisma.customPlanPrice.deleteMany();
  if (savedPrices.length) await prisma.customPlanPrice.createMany({ data: savedPrices });
  if (savedSettings) {
    const { id: _id, ...rest } = savedSettings;
    await prisma.customPlanBillingSettings.update({ where: { id: 'default' }, data: rest });
  } else {
    await prisma.customPlanBillingSettings.deleteMany({ where: { id: 'default' } });
  }
  const tiers = await prisma.customPlanQuote.findMany({ where: { tenantId: { in: tenantIds }, customTierId: { not: null } }, select: { customTierId: true } });
  await prisma.adminAuditEntry.deleteMany({ where: { OR: [{ actorUserId: { in: extraUsers } }, { tenantId: { in: tenantIds } }] } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await prisma.fulfilmentRequest.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.customPlanBillingNotice.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.customPlanQuote.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds: tiers.map((t) => t.customTierId!) });
  await deleteVendorOrgs(tenantIds);
  await deleteTenantsDeep(tenantIds);
  await prisma.termsAcceptance.deleteMany({ where: { userId: { in: extraUsers } } });
  await prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 180_000);

// ─────────────────────────────────────────

describe('the migrations', () => {
  it('the schema migration is additive only', () => {
    const sql = readFileSync('prisma/migrations/20261225164100_ticket_22_invoices/migration.sql', 'utf8');
    for (const line of sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'))) {
      expect(line).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|INSERT|UPDATE)\b|\b(DROP COLUMN|DROP TABLE|RENAME|ALTER COLUMN|DROP NOT NULL|SET NOT NULL)\b/i);
    }
    expect(sql).toContain('CREATE TABLE "CustomPlanInvoice"');
    expect(sql).toContain('"CustomPlanInvoice_open_per_tenant_key"');
    expect(sql).toContain('ADD COLUMN     "customTierGraceEndsAt"');
  });

  it('the backfill only inserts, and fills only what is empty', () => {
    const sql = readFileSync('prisma/migrations/20261225164200_ticket_22_invoice_backfill/migration.sql', 'utf8');
    for (const line of sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'))) {
      expect(line).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|ALTER)\b/i);
    }
    expect(sql).toContain('ON CONFLICT ("id") DO NOTHING');
    expect(sql).toContain('WHERE t."customTierGraceEndsAt" IS NULL');
  });
});

describe('the invoice settings', () => {
  const put = (body: object, actor: Actor = superAdmin) => request(app).put('/api/admin/custom-plan-billing-settings').set(as(actor)).send(body);

  it('lists what is missing; Send invoice is refused (409) until the required ones are set', async () => {
    const o = await billedOrg();
    await prisma.customPlanBillingSettings.update({ where: { id: 'default' }, data: { registrationNumber: null, address: '  ' } });
    const got = await request(app).get('/api/admin/custom-plan-billing-settings').set(as(superAdmin));
    expect(got.status).toBe(200);
    expect(got.body.data.missing).toEqual(['registrationNumber', 'address']);
    const preview = await request(app).get(`/api/admin/tenants/${o.tenantId}/custom-plan-invoices/next`).set(as(superAdmin));
    expect(preview.body.data).toMatchObject({ canSend: false, refusal: { code: 'CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED' } });
    const refused = await sendInvoice(o);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED');
    expect(refused.body.message).toMatch(/registration number, address/);
    expect(await prisma.customPlanInvoice.count({ where: { tenantId: o.tenantId, kind: 'MONTHLY' } })).toBe(0);

    expect((await put({ registrationNumber: '2020/1/07', address: '1 Road' })).status).toBe(200);
    expect((await sendInvoice(o)).status).toBe(201);
  }, 60_000);

  it('validates, audits before and after, and is the super admin\'s only', async () => {
    expect((await put({ contactEmail: 'not an email' })).body.code).toBe('CUSTOM_PLAN_BILLING_SETTINGS_INVALID');
    expect((await put({ graceDays: 31 })).status).toBe(422);
    expect((await put({ graceDays: 2.5 })).status).toBe(422);
    expect((await put({ legalName: 'x'.repeat(5000) })).status).toBe(422);
    const o = await org();
    for (const actor of [o.admin, o.eventAdmin]) {
      expect((await put({ legalName: 'Nope' }, actor)).status).toBe(404);
      expect((await request(app).get('/api/admin/custom-plan-billing-settings').set(as(actor))).status).toBe(404);
    }
    const res = await put({ footerNote: 'Paid with thanks.', legalName: ISSUER.legalName });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ footerNote: 'Paid with thanks.', missing: [] });
    const [audit] = await prisma.adminAuditEntry.findMany({ where: { actorUserId: superAdmin.id, action: 'CUSTOM_PLAN_BILLING_SETTINGS_CHANGED' }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(audit!.details).toEqual({ changed: ['footerNote'], before: { footerNote: ISSUER.footerNote }, after: { footerNote: 'Paid with thanks.' } });
  }, 60_000);

  it('a new grace length moves the grace of a plan not yet past its end date', async () => {
    const o = await billedOrg();
    const before = await tenantRow(o);
    expect(before.customTierGraceEndsAt!.getTime()).toBe(before.customTierEndsAt!.getTime() + 5 * DAY);
    try {
      expect((await put({ graceDays: 7 })).status).toBe(200);
      expect((await tenantRow(o)).customTierGraceEndsAt!.getTime()).toBe(before.customTierEndsAt!.getTime() + 7 * DAY);
    } finally {
      expect((await put({ graceDays: 5 })).status).toBe(200);
    }
    expect((await tenantRow(o)).customTierGraceEndsAt!.getTime()).toBe(before.customTierEndsAt!.getTime() + 5 * DAY);
  }, 60_000);
});

describe('invoice numbers', () => {
  const year = () => sastYearOf(new Date());

  it('are EVL-INV-YYYY-NNNN, and gap-free when sent at once', async () => {
    const orgs = await Promise.all(Array.from({ length: 4 }, () => billedOrg()));
    const sent = await Promise.all(orgs.map((o) => sendInvoice(o)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const numbers = sent.map((r) => r.body.data.number as string);
    for (const n of numbers) expect(n).toMatch(new RegExp(`^EVL-INV-${year()}-\\d{4,}$`));
    const values = numbers.map(valueOf).sort((a, b) => a - b);
    expect(new Set(values).size).toBe(4);
    expect(values[3]! - values[0]!).toBe(3);
  }, 120_000);

  it('a rolled-back write gives its number back', async () => {
    const o = await billedOrg();
    let taken = 0;
    await expect(
      prisma.$transaction(async (tx) => {
        taken = (await nextDocumentNumber(tx, 'INVOICE', new Date())).value;
        throw new Error('rolled back');
      })
    ).rejects.toThrow('rolled back');
    expect(valueOf((await sendInvoice(o)).body.data.number)).toBe(taken);
  }, 60_000);

  it('waits for the counter row held by another transaction', async () => {
    const o = await billedOrg(); // its first-month invoice made the row
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "scope" FROM "DocumentNumberCounter" WHERE "scope" = ${`INVOICE:${year()}`} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await isLocked;
    const pending = sendInvoice(o).then((r) => r);
    await new Promise((r) => setTimeout(r, 700));
    expect(await prisma.customPlanInvoice.count({ where: { tenantId: o.tenantId, kind: 'MONTHLY' } })).toBe(0);
    release();
    await holder;
    expect((await pending).status).toBe(201);
  }, 60_000);

  it('quote and invoice numbers come from separate scopes of the same counter', async () => {
    const o = await billedOrg();
    const [first] = await invoicesOf(o);
    expect(first!.number).toMatch(/^EVL-INV-/);
    expect(await prisma.documentNumberCounter.findUnique({ where: { scope: `INVOICE:${year()}` } })).not.toBeNull();
    expect(await prisma.documentNumberCounter.findUnique({ where: { scope: `QUOTE:${year()}` } })).not.toBeNull();
  }, 60_000);
});

describe("Round 1's first month gets an invoice, issued as PAID", () => {
  it('numbered, with the issuer as it was, the customer, the item and the period; a receipt is emailed', async () => {
    const o = await billedOrg();
    const payment = await prisma.customPlanQuotePayment.findFirstOrThrow({ where: { quoteId: o.quote.id, status: 'PAID' } });
    const [invoice, ...rest] = await invoicesOf(o);
    expect(rest).toHaveLength(0);
    expect(invoice).toMatchObject({
      kind: 'FIRST_MONTH', status: 'PAID', amountCents: 150_000, paymentId: payment.id, customTierId: o.customTierId, quoteId: o.quote.id, payTokenHash: null,
      issuer: ISSUER,
      items: [{ description: `Custom plan (quote ${o.quote.number}), first month`, amountCents: 150_000 }],
    });
    expect(invoice!.periodStart.getTime()).toBe(payment.periodStart!.getTime());
    expect(invoice!.periodEnd.getTime()).toBe(payment.periodEnd!.getTime());
    expect(invoice!.dueAt.getTime()).toBe(payment.periodStart!.getTime());
    expect(invoice!.paidAt!.getTime()).toBe(payment.confirmedAt!.getTime());
    expect((invoice!.customer as { organisationName: string }).organisationName).toBe((await tenantRow(o)).name);
    const receipt = to(o.admin.email).find((m) => m.subject === `Receipt: invoice ${invoice!.number} paid`);
    expect(receipt).toBeDefined();
    expect(receipt!.attachments?.some((a) => a.filename === `${invoice!.number}.pdf`)).toBe(true);
    const [audit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_INVOICE_ISSUED_PAID');
    expect(audit).toMatchObject({ actorUserId: o.admin.id });

    // The issuer changes later: the invoice keeps what it was issued with.
    await prisma.customPlanBillingSettings.update({ where: { id: 'default' }, data: { address: '2 New Road' } });
    expect((await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: invoice!.id } })).issuer).toEqual(ISSUER);
  }, 60_000);
});

describe('Send invoice', () => {
  it('bills the next calendar month from the end date (SAST), prefilled from the quote; emails the contact and tenant admins with its PDF', async () => {
    // 31 January 12:00 SAST: paid up to 28 February 12:00 SAST.
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const secondAdmin = await createActor('TENANT_ADMIN', o.tenantId);
    const now = new Date('2027-02-20T08:00:00Z');
    const preview = await customPlanInvoiceService.preview(o.tenantId, now);
    expect(preview).toMatchObject({ canSend: true, refusal: null, amountCents: 150_000, description: `Custom plan (quote ${o.quote.number}), one month`, stage: 'PAID_UP' });
    expect(preview.periodStart!.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(preview.periodEnd!.toISOString()).toBe('2027-03-28T10:00:00.000Z');
    clearSentEmails();
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, now);
    expect(sent).toMatchObject({ kind: 'MONTHLY', status: 'ISSUED', amountCents: 150_000, adjustmentReason: null, issuedById: superAdmin.id });
    expect(sent.periodStart.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(sent.periodEnd.toISOString()).toBe('2027-03-28T10:00:00.000Z');
    expect(sent.dueAt.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    // The pay link this once: a 43-character secret, kept only as its hash.
    expect(sent.payUrl).toMatch(/\/pay\/invoice\/[A-Za-z0-9_-]{43}$/);
    const token = sent.payUrl.split('/').pop()!;
    const row = await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: sent.id } });
    expect(row.payTokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(row.payTokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(sent).toMatchObject({ payable: true });

    // One email each: the billing contact (the tenant's email here) and the
    // two tenant admins. Dates in SAST.
    const mails = sentEmails().filter((m) => m.subject === `Invoice ${sent.number} for your custom plan`);
    expect(mails.map((m) => m.to).sort()).toEqual([o.admin.email, secondAdmin.email, (await tenantRow(o)).email].sort());
    const mail = mails.find((m) => m.to === o.admin.email)!;
    expect(mail.text).toContain('R1,500.00');
    expect(mail.text).toContain('Pay invoice');
    expect(mail.text).toContain(sent.payUrl!);
    expect(mail.text).toMatch(/28 Feb(ruary)? 2027 to 28 Mar(ch)? 2027/);
    const text = await pdfText(attachedPdf(mail));
    for (const fact of ['Invoice', sent.number, ISSUER.legalName, ISSUER.registrationNumber, ISSUER.bankingDetails, 'R1,500.00']) expect(text).toContain(fact);
    expect(text).not.toMatch(/VAT|tax invoice/i);
    expect(mail.text).not.toMatch(/VAT|tax invoice/i);

    const [audit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_INVOICE_SENT');
    expect(audit).toMatchObject({ actorUserId: superAdmin.id, details: { invoiceId: sent.id, invoiceNumber: sent.number, amountCents: 150_000 } });
  }, 60_000);

  it('an amount that differs from the quote needs a reason; the description can change', async () => {
    const o = await billedOrg();
    const noReason = await sendInvoice(o, { amountCents: 120_000 });
    expect(noReason.status).toBe(422);
    expect(noReason.body.code).toBe('CUSTOM_PLAN_INVOICE_ADJUSTMENT_REASON_REQUIRED');
    expect((await sendInvoice(o, { amountCents: 50 })).body.code).toBe('CUSTOM_PLAN_INVOICE_AMOUNT_INVALID');
    expect((await sendInvoice(o, { amountCents: '1000' })).status).toBe(422);
    expect((await sendInvoice(o, { description: '' })).body.code).toBe('CUSTOM_PLAN_INVOICE_DESCRIPTION_INVALID');
    expect(await prisma.customPlanInvoice.count({ where: { tenantId: o.tenantId, kind: 'MONTHLY' } })).toBe(0);
    const ok = await sendInvoice(o, { amountCents: 120_000, adjustmentReason: 'Loyalty discount', description: 'Custom plan, March' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.data).toMatchObject({ amountCents: 120_000, adjustmentReason: 'Loyalty discount', items: [{ description: 'Custom plan, March', amountCents: 120_000 }] });
  }, 60_000);

  it('one open invoice per organisation, even sent at once; voiding it (with a reason) allows the next', async () => {
    const o = await billedOrg();
    const both = await Promise.all([sendInvoice(o), sendInvoice(o)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('CUSTOM_PLAN_INVOICE_OPEN_EXISTS');
    const open = both.find((r) => r.status === 201)!.body.data;
    expect((await sendInvoice(o)).body.code).toBe('CUSTOM_PLAN_INVOICE_OPEN_EXISTS');

    const voidIt = (body: object) => request(app).post(`/api/admin/custom-plan-invoices/${open.id}/void`).set(as(superAdmin)).send(body);
    expect((await voidIt({})).body.code).toBe('CUSTOM_PLAN_INVOICE_VOID_REASON_REQUIRED');
    const voided = await voidIt({ reason: 'Sent with the wrong amount' });
    expect(voided.status).toBe(200);
    expect(voided.body.data).toMatchObject({ status: 'VOID', voidReason: 'Sent with the wrong amount', payable: false });
    expect((await voidIt({ reason: 'again' })).body.code).toBe('CUSTOM_PLAN_INVOICE_NOT_OPEN');
    const [audit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_INVOICE_VOIDED');
    expect(audit).toMatchObject({ actorUserId: superAdmin.id });
    expect((await sendInvoice(o)).status).toBe(201);
    // A paid invoice can't be voided.
    const [first] = await invoicesOf(o);
    expect((await request(app).post(`/api/admin/custom-plan-invoices/${first!.id}/void`).set(as(superAdmin)).send({ reason: 'x' })).body.code).toBe('CUSTOM_PLAN_INVOICE_NOT_OPEN');
  }, 60_000);

  it("waits for the organisation's invoice lock held by another transaction", async () => {
    const o = await billedOrg();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`custom-plan-invoice:tenant:${o.tenantId}`}, 0))`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await isLocked;
    const pending = sendInvoice(o).then((r) => r);
    await new Promise((r) => setTimeout(r, 700));
    expect(await prisma.customPlanInvoice.count({ where: { tenantId: o.tenantId, kind: 'MONTHLY' } })).toBe(0);
    release();
    await holder;
    expect((await pending).status).toBe(201);
  }, 60_000);

  it('roles: only a super admin sends (others get 404); an organisation without a quote\'s plan is refused', async () => {
    const o = await billedOrg();
    for (const actor of [o.admin, o.eventAdmin, o.vendorAdmin]) {
      expect((await sendInvoice(o, {}, actor)).status).toBe(404);
      expect((await request(app).get(`/api/admin/tenants/${o.tenantId}/custom-plan-invoices/next`).set(as(actor))).status).toBe(404);
      expect((await request(app).get('/api/admin/custom-plan-invoices').set(as(actor))).status).toBe(404);
    }
    expect(await prisma.customPlanInvoice.count({ where: { tenantId: o.tenantId, kind: 'MONTHLY' } })).toBe(0);
    const plain = await org();
    const refused = await sendInvoice(plain);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('CUSTOM_PLAN_INVOICE_NO_CUSTOM_PLAN');
  }, 60_000);
});

describe('the customer\'s invoices (tenant admins only)', () => {
  it('lists and shows them, with the PDF, the HTML and the pay link while open', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o, { amountCents: 140_000, adjustmentReason: 'internal note' })).body.data;
    const list = await request(app).get('/api/custom-plan-invoices').set(as(o.admin));
    expect(list.status).toBe(200);
    expect(list.body.data.map((i: { kind: string }) => i.kind).sort()).toEqual(['FIRST_MONTH', 'MONTHLY']);
    const one = await request(app).get(`/api/custom-plan-invoices/${sent.id}`).set(as(o.admin));
    expect(one.body.data).toMatchObject({ number: sent.number, status: 'ISSUED', payable: true });
    // The emailed link's secret is never shown again.
    expect(JSON.stringify(one.body)).not.toContain(sent.payUrl.split('/').pop());
    expect(JSON.stringify(list.body)).not.toContain(sent.payUrl.split('/').pop());
    expect(one.body.data).not.toHaveProperty('adjustmentReason');
    expect(list.body.data.find((i: { kind: string }) => i.kind === 'FIRST_MONTH').payable).toBe(false);

    const pdf = await request(app).get(`/api/custom-plan-invoices/${sent.id}/pdf`).set(as(o.admin)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(await pdfText(pdf.body as Buffer)).toContain(sent.number);
    const html = await request(app).get(`/api/custom-plan-invoices/${sent.id}/html`).set(as(o.admin));
    expect(html.status).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.text).toContain(sent.number);
    expect(html.text).not.toMatch(/VAT|tax invoice/i);

    for (const actor of [o.eventAdmin, o.vendorAdmin]) {
      expect((await request(app).get('/api/custom-plan-invoices').set(as(actor))).status).toBe(403);
      expect((await request(app).get(`/api/custom-plan-invoices/${sent.id}`).set(as(actor))).status).toBe(403);
    }
    const other = await org();
    expect((await request(app).get(`/api/custom-plan-invoices/${sent.id}`).set(as(other.admin))).status).toBe(404);
    expect((await request(app).get(`/api/custom-plan-invoices/${sent.id}/pdf`).set(as(other.admin))).status).toBe(404);
    expect((await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(other.admin))).status).toBe(404);
  }, 60_000);

  const NO_LONGER = { status: 'error', message: 'This invoice is no longer payable.', code: 'CUSTOM_PLAN_INVOICE_NOT_PAYABLE' };

  it('paying, signed in or by the link, is safe to repeat (EG-80)', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    const token = (sent.payUrl as string).split('/').pop()!;
    let turn = 0;
    await expectSafeToRepeat({
      start: () => (turn++ % 2 ? request(app).post(`/api/custom-plan-invoices/pay/${token}`).send({}) : request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({})),
      idOf: (data) => data['paymentId']!,
      count: () => prisma.customPlanQuotePayment.count({ where: { invoiceId: sent.id } }),
      change: (id, data) => prisma.customPlanQuotePayment.update({ where: { id }, data }),
    });
  }, 60_000);

  it('the pay link: shows only the organisation, number, period and amount; starts the checkout; stops once PAID', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    const token = (sent.payUrl as string).split('/').pop()!;
    const shown = await request(app).get(`/api/custom-plan-invoices/pay/${token}`);
    expect(shown.status).toBe(200);
    expect(shown.body.data).toEqual({
      organisationName: (await tenantRow(o)).name, number: sent.number, periodStart: sent.periodStart, periodEnd: sent.periodEnd, amountCents: 150_000,
    });
    // Only the secret itself opens it: not its hash, not a near miss.
    const row = await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: sent.id } });
    for (const wrong of [row.payTokenHash!, `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, 'x'.repeat(43)]) {
      expect((await request(app).get(`/api/custom-plan-invoices/pay/${wrong}`)).status).toBe(404);
    }
    const started = await request(app).post(`/api/custom-plan-invoices/pay/${token}`).send({});
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const payment = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: started.body.data.paymentId } });
    expect(payment).toMatchObject({ invoiceId: sent.id, createdById: null, amountCents: 150_000, status: 'PENDING' });
    // Paystack is sent back to a page without the secret.
    const init = fakePaystack.callsTo('POST', '/transaction/initialize').find((c) => c.body?.['reference'] === payment.paymentRef)!;
    expect(String(init.body?.['callback_url'])).toMatch(/\/pay\/invoice\/callback$/);
    expect(JSON.stringify(init)).not.toContain(token);
    await confirm(payment.id);
    // The callback page settles by Paystack's reference, and learns only that.
    const settled = await request(app).post('/api/custom-plan-invoices/pay/reconcile').send({ reference: payment.paymentRef });
    expect(settled.body.data).toEqual({ number: sent.number, invoiceStatus: 'PAID', paymentStatus: 'PAID' });
    expect((await request(app).post('/api/custom-plan-invoices/pay/reconcile').send({ reference: 'cpq_nope' })).status).toBe(404);
    // PAID: the link no longer works.
    for (const res of [await request(app).get(`/api/custom-plan-invoices/pay/${token}`), await request(app).post(`/api/custom-plan-invoices/pay/${token}`).send({})]) {
      expect(res.status).toBe(410);
      expect(res.body).toEqual(NO_LONGER);
    }
  }, 60_000);

  it('the pay link stops once the invoice is VOID', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    const token = (sent.payUrl as string).split('/').pop()!;
    expect((await request(app).get(`/api/custom-plan-invoices/pay/${token}`)).status).toBe(200);
    expect((await request(app).post(`/api/admin/custom-plan-invoices/${sent.id}/void`).set(as(superAdmin)).send({ reason: 'Wrong amount' })).status).toBe(200);
    for (const res of [await request(app).get(`/api/custom-plan-invoices/pay/${token}`), await request(app).post(`/api/custom-plan-invoices/pay/${token}`).send({})]) {
      expect(res.status).toBe(410);
      expect(res.body).toEqual(NO_LONGER);
    }
  }, 60_000);
});

describe('paying', () => {
  it('on time: the same tier extended to the end of the invoiced period, PAID, a receipt, billing history', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const before = await tenantRow(o);
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, new Date('2027-02-20T08:00:00Z'));
    const tiersBefore = await prisma.customTier.count();
    clearSentEmails();
    const payment = await payInvoice(o, sent.id, new Date('2027-02-25T08:00:00Z'));
    expect(payment.status).toBe('PAID');
    expect(payment.periodStart!.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(payment.periodEnd!.toISOString()).toBe('2027-03-28T10:00:00.000Z');
    const after = await tenantRow(o);
    expect(after.customTierId).toBe(o.customTierId);
    expect(after.customTierEndsAt!.toISOString()).toBe('2027-03-28T10:00:00.000Z');
    expect(after.customTierGraceEndsAt!.toISOString()).toBe('2027-04-02T10:00:00.000Z');
    // Extended, not restarted: the credit periods keep their anchor.
    expect(after.creditPeriodAnchorAt!.getTime()).toBe(before.creditPeriodAnchorAt!.getTime());
    expect(await prisma.customTier.count()).toBe(tiersBefore);
    expect(await prisma.fulfilmentRequest.count({ where: { customPlanPaymentId: payment.id } })).toBe(0);
    expect(await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({ status: 'PAID', paymentId: payment.id });
    const receipt = to(o.admin.email).find((m) => m.subject === `Receipt: invoice ${sent.number} paid`)!;
    expect(receipt.text).toMatch(/28 Mar(ch)? 2027/);
    const [audit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_INVOICE_PAID');
    expect(audit).toMatchObject({ actorUserId: o.admin.id, details: { invoiceNumber: sent.number, restored: false } });
    const history = await request(app).get('/api/billing-history').set(as(o.admin));
    expect(JSON.stringify(history.body)).toContain(`Invoice ${sent.number} paid`);
    expect(JSON.stringify(history.body)).toContain(`Custom plan paid: quote ${o.quote.number}`);
    // Paid up: the sweep finds nothing to remind about.
    expect(await customPlanBillingNoticeService.sweep(new Date('2027-02-28T11:00:00Z'), { tenantIds: [o.tenantId] })).toEqual({ dueSoon: 0, invoiceNotSent: 0, graceStarted: 0, lastDay: 0, fellBack: 0 });
  }, 60_000);

  it('during grace: still extended from the end date, not from the payment', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, new Date('2027-02-20T08:00:00Z'));
    const inGrace = new Date('2027-03-03T08:00:00Z');
    expect(resolvePlanIdentity(await tenantRow(o), inGrace).kind).toBe('CUSTOM');
    const payment = await payInvoice(o, sent.id, inGrace);
    expect(payment.periodStart!.toISOString()).toBe('2027-02-28T10:00:00.000Z');
    const after = await tenantRow(o);
    expect(after.customTierEndsAt!.toISOString()).toBe('2027-03-28T10:00:00.000Z');
    expect(after.customTierGraceEndsAt!.toISOString()).toBe('2027-04-02T10:00:00.000Z');
    expect(after.customTierId).toBe(o.customTierId);
  }, 60_000);

  it('after falling back: the same tier restored for one month from the payment, its settings unchanged', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const tier = await prisma.customTier.findUniqueOrThrow({ where: { id: o.customTierId } });
    const fellBack = new Date('2027-03-10T10:00:00Z');
    expect(resolvePlanIdentity(await tenantRow(o), fellBack)).toMatchObject({ kind: 'STANDARD', tier: 'FREE' });
    // Sent after the fall back: the period starts now.
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, fellBack);
    expect(sent.periodStart.toISOString()).toBe(fellBack.toISOString());
    const paidAt = new Date('2027-03-12T09:30:00Z');
    const payment = await payInvoice(o, sent.id, paidAt);
    expect(payment.periodStart!.toISOString()).toBe(paidAt.toISOString());
    expect(payment.periodEnd!.toISOString()).toBe('2027-04-12T09:30:00.000Z');
    const after = await tenantRow(o);
    expect(after.customTierId).toBe(o.customTierId);
    expect(after.customTierEndsAt!.toISOString()).toBe('2027-04-12T09:30:00.000Z');
    expect(after.customTierGraceEndsAt!.toISOString()).toBe('2027-04-17T09:30:00.000Z');
    expect(after.creditPeriodAnchorAt!.toISOString()).toBe(paidAt.toISOString());
    expect(resolvePlanIdentity(after, new Date('2027-03-12T10:00:00Z')).kind).toBe('CUSTOM');
    const { updatedAt: _u, ...settings } = tier;
    expect(await prisma.customTier.findUniqueOrThrow({ where: { id: o.customTierId } })).toMatchObject(settings);
    expect(await prisma.fulfilmentRequest.findUniqueOrThrow({ where: { customPlanPaymentId: payment.id } })).toMatchObject({ kind: 'CUSTOM_PLAN' });
    const [audit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_INVOICE_PAID');
    expect(audit!.details).toMatchObject({ restored: true });
  }, 60_000);

  it('a duplicate payment grants nothing more and asks for a refund (ADMIN_EMAIL with the CC)', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'ops@test.invalid');
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    const first = await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({});
    await prisma.customPlanQuotePayment.update({ where: { id: first.body.data.paymentId }, data: { purchasedAt: new Date(Date.now() - 40 * 60 * 1000) } });
    const second = await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({});
    expect(second.body.data.paymentId).not.toBe(first.body.data.paymentId);
    const paid = await confirm(second.body.data.paymentId);
    const endsAt = (await tenantRow(o)).customTierEndsAt!;
    clearSentEmails();
    const dup = await confirm(first.body.data.paymentId);
    expect(dup.status).toBe('UNDER_REVIEW');
    expect((await tenantRow(o)).customTierEndsAt!.getTime()).toBe(endsAt.getTime());
    const [alert, ...more] = refundAlerts(sent.number);
    expect(more).toHaveLength(0);
    expect((alert as unknown as { cc?: string[] }).cc).toEqual(['ops@test.invalid']);
    for (const fact of ['Refund needed', sent.number, 'R1,500.00', dup.paymentRef!, paid.paymentRef!]) expect(alert!.text).toContain(fact);
    // Redelivered: nothing more.
    clearSentEmails();
    expect((await sendWebhook('charge.success', fakePaystack.pay(dup.paymentRef!))).status).toBe(200);
    expect(sentEmails()).toHaveLength(0);
  }, 60_000);

  it('a payment on a void invoice grants nothing and asks for a refund', async () => {
    const o = await billedOrg();
    const endsAt = (await tenantRow(o)).customTierEndsAt!;
    const sent = (await sendInvoice(o)).body.data;
    const started = await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({});
    expect((await request(app).post(`/api/admin/custom-plan-invoices/${sent.id}/void`).set(as(superAdmin)).send({ reason: 'Wrong amount' })).status).toBe(200);
    expect((await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({})).body.code).toBe('CUSTOM_PLAN_INVOICE_NOT_OPEN');
    clearSentEmails();
    const payment = await confirm(started.body.data.paymentId);
    expect(payment.status).toBe('UNDER_REVIEW');
    expect((await tenantRow(o)).customTierEndsAt!.getTime()).toBe(endsAt.getTime());
    expect((await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: sent.id } })).status).toBe('VOID');
    const [alert] = refundAlerts(sent.number);
    expect(alert!.text).toMatch(/void/i);
  }, 60_000);

  it('a new quote paid voids the old plan\'s open invoice; a late payment on it asks for a refund', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    const started = await request(app).post(`/api/custom-plan-invoices/${sent.id}/pay`).set(as(o.admin)).send({});
    const q2 = await request(app).post('/api/admin/custom-plan-quotes').set(as(superAdmin)).send({ tenantId: o.tenantId, features: ['emailEnabled'], limits: { maxSeats: 9 }, finalCents: 90_000, adjustmentReason: 'x' });
    const acc = await request(app).post(`/api/custom-plan-quotes/${q2.body.data.id}/accept`).set(as(o.admin)).send({});
    await confirm(acc.body.data.paymentId);
    expect((await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: sent.id } })).status).toBe('VOID');
    clearSentEmails();
    expect((await confirm(started.body.data.paymentId)).status).toBe('UNDER_REVIEW');
    expect(refundAlerts(sent.number)).toHaveLength(1);
    expect((await tenantRow(o)).customTierId).not.toBe(o.customTierId);
  }, 60_000);
});

describe('the sweep: grace and falling back', () => {
  // Paid 31 January 12:00 SAST: the end date 28 February 12:00 SAST, the
  // grace end 5 March 12:00 SAST.
  const END = new Date('2027-02-28T10:00:00Z');
  const GRACE = new Date('2027-03-05T10:00:00Z');
  const sweep = (o: Org, at: Date) => customPlanBillingNoticeService.sweep(at, { tenantIds: [o.tenantId] });
  const none = { dueSoon: 0, invoiceNotSent: 0, graceStarted: 0, lastDay: 0, fellBack: 0 };

  it('due soon, grace started, last day, fell back: each once, at the right time; safe to run twice', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'ops@test.invalid');
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const name = (await tenantRow(o)).name;
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, new Date('2027-02-20T08:00:00Z'));
    clearSentEmails();

    expect(await sweep(o, new Date(END.getTime() - 3 * DAY - 1))).toEqual(none);
    // The organisation's own check too, not only the sweep's query.
    const early = { ...none };
    await customPlanBillingNoticeService.sweepOne(o.tenantId, new Date(END.getTime() - 3 * DAY - 1), early);
    expect(early).toEqual(none);
    expect(await sweep(o, new Date(END.getTime() - 3 * DAY))).toEqual({ ...none, dueSoon: 1 });
    expect(await sweep(o, new Date(END.getTime() - 2 * DAY))).toEqual(none);
    const dueSoon = to(o.admin.email);
    expect(dueSoon.map((m) => m.subject)).toEqual([`Your custom plan's next month is due on 28 February 2027`]);
    expect(dueSoon[0]!.text).toContain(sent.number);
    expect(to(o.eventAdmin.email)).toHaveLength(0);
    // An invoice was sent: the admin addresses aren't told it wasn't.
    expect(billingAdminEmails(`Invoice not sent yet for ${name}`)).toHaveLength(0);

    clearSentEmails();
    expect(await sweep(o, new Date(END.getTime() - 1))).toEqual(none);
    expect(resolvePlanIdentity(await tenantRow(o), END).kind).toBe('CUSTOM');
    expect(await sweep(o, END)).toEqual({ ...none, graceStarted: 1 });
    expect(await sweep(o, new Date(END.getTime() + HOUR))).toEqual(none);
    expect(to(o.admin.email).map((m) => m.subject)).toEqual(['Your custom plan is unpaid']);
    const [graceAdmin] = billingAdminEmails(`Grace period started: ${name}`);
    expect((graceAdmin as unknown as { cc?: string[] }).cc).toEqual(['ops@test.invalid']);
    const [graceAudit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_GRACE_STARTED');
    expect(graceAudit).toMatchObject({ actorUserId: 'system' });

    clearSentEmails();
    expect(await sweep(o, new Date(GRACE.getTime() - 24 * HOUR - 1))).toEqual(none);
    expect(await sweep(o, new Date(GRACE.getTime() - 12 * HOUR))).toEqual({ ...none, lastDay: 1 });
    expect(await sweep(o, new Date(GRACE.getTime() - 1))).toEqual(none);
    expect(to(o.admin.email).map((m) => m.subject)).toEqual(['Last day to pay for your custom plan']);
    expect(resolvePlanIdentity(await tenantRow(o), new Date(GRACE.getTime() - 1)).kind).toBe('CUSTOM');

    clearSentEmails();
    expect(resolvePlanIdentity(await tenantRow(o), GRACE)).toMatchObject({ kind: 'STANDARD', tier: 'FREE' });
    expect(await sweep(o, GRACE)).toEqual({ ...none, fellBack: 1 });
    expect(await sweep(o, new Date(GRACE.getTime() + DAY))).toEqual(none);
    const fell = billingAdminEmails(`Custom plan ended: ${name}`);
    expect(fell).toHaveLength(1);
    expect(fell[0]!.text).toContain('Free');
    const [fellAudit] = await auditOf(o.tenantId, 'CUSTOM_PLAN_FELL_BACK');
    expect(fellAudit).toMatchObject({ actorUserId: 'system' });
    // Nothing deleted: the tier stays linked for paying later.
    const t = await tenantRow(o);
    expect(t.customTierId).toBe(o.customTierId);
    expect(await prisma.customTier.count({ where: { id: o.customTierId } })).toBe(1);
  }, 90_000);

  it('no invoice sent by the 3-day reminder: ADMIN_EMAIL with the CC is told, once per period', async () => {
    vi.stubEnv('ADMIN_CC_EMAILS', 'ops@test.invalid');
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    const name = (await tenantRow(o)).name;
    clearSentEmails();
    // Not before the 3-day reminder (the organisation's own check, too).
    const early = { ...none };
    await customPlanBillingNoticeService.sweepOne(o.tenantId, new Date(END.getTime() - 3 * DAY - 1), early);
    expect(early).toEqual(none);
    expect(await sweep(o, new Date(END.getTime() - 3 * DAY))).toEqual({ ...none, dueSoon: 1, invoiceNotSent: 1 });
    expect(await sweep(o, new Date(END.getTime() - 2 * DAY))).toEqual(none);
    expect(await sweep(o, new Date(END.getTime() - HOUR))).toEqual(none);
    const mails = billingAdminEmails(`Invoice not sent yet for ${name}`);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain(`Invoice not sent yet for ${name}; its custom plan ends on 28 February 2027 (SAST).`);
    expect((mails[0] as unknown as { cc?: string[] }).cc).toEqual(['ops@test.invalid']);
    expect(to(o.admin.email).map((m) => m.subject)).toEqual([`Your custom plan's next month is due on 28 February 2027`]);
  }, 60_000);

  it('a sweep that runs late records what was missed, without the grace emails once grace is over', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    clearSentEmails();
    expect(await sweep(o, new Date(GRACE.getTime() + HOUR))).toEqual({ ...none, graceStarted: 1, fellBack: 1 });
    expect(to(o.admin.email)).toHaveLength(0);
    expect(await sweep(o, new Date(GRACE.getTime() + 2 * HOUR))).toEqual(none);
  }, 60_000);

  it('runs twice at once without sending twice', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    clearSentEmails();
    const [a, b] = await Promise.all([sweep(o, END), sweep(o, END)]);
    expect(a.graceStarted + b.graceStarted).toBe(1);
    expect(to(o.admin.email)).toHaveLength(1);
    expect(await auditOf(o.tenantId, 'CUSTOM_PLAN_GRACE_STARTED')).toHaveLength(1);
  }, 60_000);

  it('after paying, the next end date gets its own reminders', async () => {
    const o = await billedOrg({ paidAt: new Date('2027-01-31T10:00:00Z') });
    expect((await sweep(o, END)).graceStarted).toBe(1);
    const sent = await customPlanInvoiceService.send(o.tenantId, {}, superAdmin.id, new Date('2027-03-01T08:00:00Z'));
    await payInvoice(o, sent.id, new Date('2027-03-01T09:00:00Z'));
    // No invoice sent for that period yet: the admin addresses are told too.
    expect(await sweep(o, new Date('2027-03-25T10:00:00Z'))).toEqual({ ...none, dueSoon: 1, invoiceNotSent: 1 });
    expect(await sweep(o, new Date('2027-03-28T10:00:00Z'))).toEqual({ ...none, graceStarted: 1 });
  }, 60_000);
});

describe('every plan-gated read follows the fall back at once, and comes back on payment', () => {
  it('seats, website listing and vendor page; nothing deleted', async () => {
    const o = await billedOrg({
      features: ['emailEnabled', 'vendorMarketplace', 'vendorPublicPage', 'publicVendorListing'],
      limits: { maxSeats: 5, maxEvents: 3, maxVendorSpaces: 2 },
    });
    // 5 seats in use (the creator doesn't count): the event and vendor
    // admins and three more.
    const more = await Promise.all([1, 2, 3].map(() => createActor('EVENT_ADMIN', o.tenantId)));
    const slug = `inv-${Date.now().toString(36)}`;
    const space = await prisma.vendorSpace.create({
      data: {
        tenantId: o.tenantId, name: `Invoice Vendor ${randomUUID().slice(0, 6)}`, email: `v-${randomUUID()}@test.invalid`,
        latitude: -33.98, longitude: 18.46, pageSlug: slug, publicPageEnabled: true, createdBy: o.admin.id, updatedBy: o.admin.id,
      },
    });
    const me = async () => (await request(app).get('/api/tenants/me').set(as(o.admin))).body.data;
    expect((await vendorPageService.resolvePublicPage(slug)).kind).toBe('PAGE');
    expect(await discoverVendor(space.id, undefined, { audience: 'WEBSITE' })).not.toBeNull();
    expect((await me()).planSettings).toMatchObject({ maxSeats: 5, vendorPublicPage: true });

    // Unpaid past its grace (real time): every read says Free at once.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: new Date(Date.now() - 6 * DAY), customTierGraceEndsAt: new Date(Date.now() - 60_000) } });
    expect((await vendorPageService.resolvePublicPage(slug)).kind).toBe('UNAVAILABLE');
    expect(await discoverVendor(space.id, undefined, { audience: 'WEBSITE' })).toBeNull();
    expect(await discoverVendor(space.id, undefined, { audience: 'APP' })).toBeNull();
    const fallen = await me();
    expect(fallen.planSettings).toMatchObject({ maxSeats: 3, vendorPublicPage: false });
    expect(fallen.customPlanBilling).toMatchObject({ stage: 'ENDED' });

    // The sweep applies the lockout rule (Ticket 14, Round 4): over Free's
    // 3 seats, every member but the creator is locked, to be reinstated one
    // at a time.
    expect((await customPlanBillingNoticeService.sweep(new Date(), { tenantIds: [o.tenantId] })).fellBack).toBe(1);
    const memberIds = [o.eventAdmin.id, o.vendorAdmin.id, ...more.map((m) => m.id)];
    expect(await prisma.user.count({ where: { id: { in: memberIds }, lockedAt: { not: null } } })).toBe(5);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: o.admin.id } })).lockedAt).toBeNull();
    // Nothing deleted.
    expect(await prisma.user.count({ where: { id: { in: memberIds }, isArchived: false } })).toBe(5);
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject({ pageSlug: slug, publicPageEnabled: true, isArchived: false });

    // Paid: the same plan back, and everything with it.
    const sent = (await sendInvoice(o)).body.data;
    expect(sent.periodStart).toBeDefined();
    await payInvoice(o, sent.id);
    const back = await me();
    expect(back.planSettings).toMatchObject({ maxSeats: 5, vendorPublicPage: true });
    expect(back.customPlanBilling).toMatchObject({ stage: 'PAID_UP', openInvoice: null });
    expect((await vendorPageService.resolvePublicPage(slug)).kind).toBe('PAGE');
    expect(await discoverVendor(space.id, undefined, { audience: 'WEBSITE' })).not.toBeNull();
    const t = await tenantRow(o);
    expect(t.customTierId).toBe(o.customTierId);
    expect(resolvePlanIdentity(t, new Date()).kind).toBe('CUSTOM');
    // Levy, 25 Dec: the members the fallback locked are reinstated by the
    // payment, within the plan's 5 seats: all five fit.
    expect(await prisma.user.count({ where: { id: { in: memberIds }, lockedAt: { not: null } } })).toBe(0);
  }, 90_000);

  it('paying reinstates exactly the members the fallback locked, oldest first, up to the seats; never others', async () => {
    await writeTierConfig('FREE', { maxSeats: 1, maxEvents: 1, vendorMarketplace: false, vendorPublicPage: false, publicVendorListing: false });
    const o = await billedOrg({ limits: { maxSeats: 3, maxEvents: 3 } });
    // Three seats in use, oldest first: the event admin, the vendor admin, a third.
    const third = await createActor('EVENT_ADMIN', o.tenantId);
    const base = Date.now() - 10 * DAY;
    const order = [o.eventAdmin.id, o.vendorAdmin.id, third.id];
    for (const [i, id] of order.entries()) await prisma.user.update({ where: { id }, data: { createdAt: new Date(base + i * HOUR) } });
    // A member locked for another reason (older than all of them).
    const other = await createActor('EVENT_ADMIN', o.tenantId);
    await prisma.user.update({ where: { id: other.id }, data: { createdAt: new Date(base - DAY), lockedAt: new Date(base), lockedReason: 'SEAT_LIMIT_DROP' } });

    // Fallen back (real time); the hourly safety net locks them this time.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: new Date(Date.now() - 6 * DAY), customTierGraceEndsAt: new Date(Date.now() - 60_000) } });
    const grace = (await tenantRow(o)).customTierGraceEndsAt!;
    await seatLockoutService.sweep({ tenantIds: [o.tenantId] });
    const reasonOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).lockedReason;
    const marker = `CUSTOM_PLAN_FALLBACK:${grace.toISOString()}`;
    for (const id of order) expect(await reasonOf(id)).toBe(marker);
    const [locked] = await auditOf(o.tenantId, 'CUSTOM_PLAN_FALLBACK_SEATS_LOCKED');
    expect(locked).toMatchObject({ actorUserId: 'system', details: { lockedReason: marker, customTierId: o.customTierId } });
    expect([...(locked!.details as { lockedUserIds: string[] }).lockedUserIds].sort()).toEqual([...order].sort());

    // Restored with 2 seats: the two oldest come back; the third and the
    // other-reason member stay locked.
    await prisma.customTier.update({ where: { id: o.customTierId }, data: { maxSeats: 2 } });
    const first = (await sendInvoice(o)).body.data;
    await payInvoice(o, first.id);
    const lockedNow = async () => (await prisma.user.findMany({ where: { tenantId: o.tenantId, lockedAt: { not: null } }, select: { id: true } })).map((u) => u.id).sort();
    expect(await lockedNow()).toEqual([third.id, other.id].sort());
    expect(await reasonOf(other.id)).toBe('SEAT_LIMIT_DROP');
    const [reinstated] = await auditOf(o.tenantId, 'CUSTOM_PLAN_SEATS_REINSTATED');
    expect(reinstated).toMatchObject({
      actorUserId: o.admin.id,
      details: { invoiceId: first.id, invoiceNumber: first.number, limit: 2, reinstatedUserIds: [o.eventAdmin.id, o.vendorAdmin.id], stillLockedUserIds: [third.id] },
    });

    // Next month, paid in grace with a seat more: the third comes back; the
    // other-reason member never does.
    await prisma.customTier.update({ where: { id: o.customTierId }, data: { maxSeats: 3 } });
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: new Date(Date.now() - HOUR), customTierGraceEndsAt: new Date(Date.now() + DAY) } });
    const second = (await sendInvoice(o)).body.data;
    await payInvoice(o, second.id);
    expect(await lockedNow()).toEqual([other.id]);
    expect(await auditOf(o.tenantId, 'CUSTOM_PLAN_SEATS_REINSTATED')).toHaveLength(2);
  }, 90_000);

  it('/api/tenants/me shows the grace period and the open invoice', async () => {
    const o = await billedOrg();
    const sent = (await sendInvoice(o)).body.data;
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: new Date(Date.now() - HOUR), customTierGraceEndsAt: new Date(Date.now() + DAY) } });
    const data = (await request(app).get('/api/tenants/me').set(as(o.admin))).body.data;
    expect(data.customPlanBilling).toMatchObject({ stage: 'GRACE', openInvoice: { id: sent.id, number: sent.number, amountCents: 150_000 } });
    expect((await resolveTenantPlan(await tenantRow(o))).customTier?.id).toBe(o.customTierId);
  }, 60_000);
});

describe('vendor-only plans (no events)', () => {
  it('event creation, duplicating, publishing and restoring are refused (403 EVENTS_NOT_ON_PLAN); existing events stay readable; Vendors works', async () => {
    const o = await billedOrg({ features: ['emailEnabled', 'vendorMarketplace'], limits: { maxSeats: 5, maxEvents: 0, maxVendorSpaces: 2 } });
    const mk = (status: 'DRAFT' | 'PUBLISHED', archived = false) =>
      prisma.event.create({
        data: {
          tenantId: o.tenantId, createdByUserId: o.admin.id, name: `Existing ${randomUUID().slice(0, 6)}`, hostName: 'Host', status,
          isArchived: archived, ...(archived && { archivedAt: new Date() }), createdBy: o.admin.id, updatedBy: o.admin.id,
          eventDays: { create: [{ label: 'Day 1', date: new Date('2030-01-10T00:00:00Z'), location: 'Venue', address: '1 Road', createdBy: o.admin.id, updatedBy: o.admin.id }] },
        },
      });
    const draft = await mk('DRAFT');
    const archived = await mk('PUBLISHED', true);
    const expect403 = (res: request.Response) => {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.code).toBe('EVENTS_NOT_ON_PLAN');
    };
    const eventsBefore = await prisma.event.count({ where: { tenantId: o.tenantId } });

    expect403(await request(app).post('/api/events').set(as(o.admin)).send({ name: 'New', hostName: 'Host' }));
    expect403(await request(app).post('/api/events').set(as(o.eventAdmin)).send({ name: 'New', hostName: 'Host' }));
    const saved = await request(app).put('/api/event-drafts/current').set(as(o.admin)).send({
      currentStep: 4,
      payload: { name: 'Wizard', hostName: 'Host', days: [{ label: 'Day 1', date: '2030-01-01T00:00:00', location: 'Somewhere', address: '1 Test Road' }] },
    });
    expect(saved.status).toBe(200);
    expect403(await request(app).post('/api/event-drafts/current/materialize').set(as(o.admin)));
    expect403(await request(app).post(`/api/events/${draft.id}/duplicate`).set(as(o.admin)).send({ name: 'Copy', firstDate: '2030-02-01' }));
    expect403(await request(app).post(`/api/events/${draft.id}/publish`).set(as(o.admin)));
    expect403(await request(app).post(`/api/events/${archived.id}/reactivate`).set(as(superAdmin)));
    expect(await prisma.event.count({ where: { tenantId: o.tenantId } })).toBe(eventsBefore);

    // Existing events stay readable, and nothing is deleted.
    expect((await request(app).get(`/api/events/${draft.id}`).set(as(o.admin))).status).toBe(200);
    expect((await request(app).get('/api/events').set(as(o.admin))).status).toBe(200);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);

    // The flag for the frontend.
    expect((await request(app).get('/api/tenants/me').set(as(o.admin))).body.data.eventsEnabled).toBe(false);

    // Vendors works on its own.
    const vendor = await request(app).post('/api/vendors').set(as(o.admin)).send({
      name: `Vendor only ${randomUUID().slice(0, 6)}`, email: `vo-${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, category: 'CATERING',
    });
    expect(vendor.status, JSON.stringify(vendor.body)).toBe(201);
    expect((await request(app).get(`/api/vendors/${vendor.body.data.id}`).set(as(o.admin))).status).toBe(200);

    // Fallen back to Free (one event): events come back.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierEndsAt: new Date(Date.now() - 6 * DAY), customTierGraceEndsAt: new Date(Date.now() - 60_000) } });
    expect((await request(app).get('/api/tenants/me').set(as(o.admin))).body.data.eventsEnabled).toBe(true);
    expect((await request(app).post('/api/events').set(as(o.admin)).send({ name: 'Back on Free', hostName: 'Host' })).status).toBe(201);
  }, 90_000);

  it('a plan with events is unaffected; the internal organisation is never refused', async () => {
    const o = await billedOrg({ limits: { maxSeats: 5, maxEvents: 2 } });
    expect((await request(app).get('/api/tenants/me').set(as(o.admin))).body.data.eventsEnabled).toBe(true);
    expect((await request(app).post('/api/events').set(as(o.admin)).send({ name: 'Fine', hostName: 'Host' })).status).toBe(201);
  }, 60_000);
});

describe('the Round 1 invoice backfill', () => {
  const runBackfill = async () => {
    const sql = readFileSync('prisma/migrations/20261225164200_ticket_22_invoice_backfill/migration.sql', 'utf8');
    for (const statement of statementsOf(sql)) await prisma.$executeRawUnsafe(statement);
  };

  it('a PAID first-month invoice for a payment without one, and the grace period; safe to run twice', async () => {
    const o = await billedOrg();
    // As on dev before Round 3: no invoice, no grace.
    const payment = await prisma.customPlanQuotePayment.findFirstOrThrow({ where: { quoteId: o.quote.id, status: 'PAID' } });
    await prisma.customPlanInvoice.deleteMany({ where: { tenantId: o.tenantId } });
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierGraceEndsAt: null } });
    const year = sastYearOf(payment.confirmedAt!);
    const counterBefore = (await prisma.documentNumberCounter.findUnique({ where: { scope: `INVOICE:${year}` } }))?.lastValue ?? 0;

    await runBackfill();
    const [invoice, ...rest] = await invoicesOf(o);
    expect(rest).toHaveLength(0);
    expect(invoice).toMatchObject({
      kind: 'FIRST_MONTH', status: 'PAID', paymentId: payment.id, amountCents: 150_000, customTierId: o.customTierId, issuer: ISSUER,
      items: [{ description: `Custom plan (quote ${o.quote.number}), first month`, amountCents: 150_000 }],
    });
    expect(valueOf(invoice!.number)).toBeGreaterThan(counterBefore);
    expect(invoice!.number).toMatch(new RegExp(`^EVL-INV-${year}-\\d{4,}$`));
    expect(invoice!.issuedAt.getTime()).toBe(payment.confirmedAt!.getTime());
    expect(invoice!.dueAt.getTime()).toBe(payment.periodStart!.getTime());
    const t = await tenantRow(o);
    expect(t.customTierGraceEndsAt!.getTime()).toBe(t.customTierEndsAt!.getTime() + 5 * DAY);

    // Again: nothing new.
    const counterAfter = (await prisma.documentNumberCounter.findUniqueOrThrow({ where: { scope: `INVOICE:${year}` } })).lastValue;
    await runBackfill();
    expect(await invoicesOf(o)).toHaveLength(1);
    expect((await prisma.documentNumberCounter.findUniqueOrThrow({ where: { scope: `INVOICE:${year}` } })).lastValue).toBe(counterAfter);
    // And the app's next invoice follows on.
    expect(valueOf((await sendInvoice(o)).body.data.number)).toBe(counterAfter + 1);
  }, 60_000);
});

describe('dates in SAST', () => {
  it("the quote email's Valid until is the South African date", async () => {
    const o = await org();
    clearSentEmails();
    const res = await request(app).post('/api/admin/custom-plan-quotes').set(as(superAdmin)).send({
      tenantId: o.tenantId, features: ['emailEnabled'], limits: { maxSeats: 2 }, finalCents: 100_000, adjustmentReason: 'x', validUntil: '2027-05-31',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.validUntil).toBe('2027-05-31T21:59:59.999Z');
    const mail = sentEmails().find((m) => m.subject.includes(res.body.data.number))!;
    expect(mail.text).toMatch(/31 May 2027/);
    expect(mail.text).not.toMatch(/1 June? 2027/);
  }, 60_000);
});
