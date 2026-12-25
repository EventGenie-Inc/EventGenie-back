import { type CustomPlanInvoice } from '@prisma/client';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { escapeHtml } from '../../shared/utils/html.util.js';
import { formatSastDate } from '../../shared/utils/sast-date.util.js';
import { pdfSafe } from '../ticket-order/ticket-pdf.util.js';
import { formatZar } from '../custom-plan-quote/custom-plan-quote-email.util.js';
import { type InvoiceCustomer, type InvoiceIssuer, type InvoiceItem } from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  THE INVOICE DOCUMENT (Ticket 22, Round 3)
//
//  One model (invoiceDocument), drawn two ways that always agree: a PDF
//  (pdf-lib, already the ticket PDFs' library; A4, the standard Helvetica
//  fonts, attached to the invoice and receipt emails) and a plain HTML page
//  (the in-app view). A plain invoice: "Invoice", never "Tax invoice", and
//  no VAT line: MashWare (Pty) Ltd is not VAT-registered. The issuer is the
//  copy the invoice holds (as it was when issued); dates are South African.
//  The period runs from its start to its end (the moment the next one
//  starts), printed as two dates.
// ─────────────────────────────────────────

export interface InvoiceDocument {
  number: string;
  status: 'ISSUED' | 'PAID' | 'VOID';
  // "Due 25 December 2026", "Paid on 24 December 2026", "Void: <reason>"
  statusLine: string;
  issuer: InvoiceIssuer;
  customer: InvoiceCustomer;
  issued: string;
  due: string;
  period: string;
  items: { description: string; amount: string }[];
  total: string;
  payUrl: string | null;
}

type InvoiceRow = Pick<
  CustomPlanInvoice,
  'number' | 'status' | 'issuer' | 'customer' | 'items' | 'amountCents' | 'periodStart' | 'periodEnd' | 'issuedAt' | 'dueAt' | 'paidAt' | 'voidReason'
>;

export const invoiceDocument = (invoice: InvoiceRow, payUrl: string | null): InvoiceDocument => {
  const statusLine =
    invoice.status === 'PAID'
      ? `Paid on ${formatSastDate(invoice.paidAt ?? invoice.issuedAt)}`
      : invoice.status === 'VOID'
        ? `Void${invoice.voidReason ? `: ${invoice.voidReason}` : ''}`
        : `Due ${formatSastDate(invoice.dueAt)}`;
  return {
    number: invoice.number,
    status: invoice.status,
    statusLine,
    issuer: invoice.issuer as unknown as InvoiceIssuer,
    customer: invoice.customer as unknown as InvoiceCustomer,
    issued: formatSastDate(invoice.issuedAt),
    due: formatSastDate(invoice.dueAt),
    period: `${formatSastDate(invoice.periodStart)} to ${formatSastDate(invoice.periodEnd)}`,
    items: (invoice.items as unknown as InvoiceItem[]).map((i) => ({ description: i.description, amount: formatZar(i.amountCents) })),
    total: formatZar(invoice.amountCents),
    payUrl: invoice.status === 'ISSUED' ? payUrl : null,
  };
};

const issuerLines = (issuer: InvoiceIssuer): string[] => [
  ...(issuer.legalName ? [issuer.legalName] : []),
  ...(issuer.registrationNumber ? [`Registration number: ${issuer.registrationNumber}`] : []),
  ...(issuer.address ? issuer.address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []),
  ...(issuer.contactEmail ? [issuer.contactEmail] : []),
];

const customerLines = (customer: InvoiceCustomer): string[] => [
  customer.organisationName,
  ...(customer.contactName ? [customer.contactName] : []),
  customer.contactEmail,
];

// ── The PDF ──

const A4: [number, number] = [595, 842];
const MARGIN = 50;
const INK = rgb(0.13, 0.13, 0.16);
const MUTED = rgb(0.42, 0.42, 0.47);

const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (!line || font.widthOfTextAtSize(next, size) <= width) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
};

export const renderInvoicePdf = async (doc: InvoiceDocument): Promise<Buffer> => {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(`Invoice ${doc.number}`));
  pdf.setAuthor(pdfSafe(doc.issuer.legalName ?? 'e-velope'));
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - MARGIN;
  const width = A4[0] - MARGIN * 2;

  const ensure = (needed: number) => {
    if (y - needed >= MARGIN) return;
    page = pdf.addPage(A4);
    y = A4[1] - MARGIN;
  };
  const text = (value: string, opts: { size?: number; font?: PDFFont; color?: typeof INK; x?: number; maxWidth?: number } = {}) => {
    const size = opts.size ?? 10;
    const font = opts.font ?? regular;
    for (const line of wrap(pdfSafe(value), font, size, opts.maxWidth ?? width)) {
      ensure(size + 4);
      page.drawText(line, { x: opts.x ?? MARGIN, y: y - size, size, font, color: opts.color ?? INK });
      y -= size + 4;
    }
  };
  const gap = (h: number) => {
    y -= h;
  };
  const block = (heading: string, lines: string[]) => {
    text(heading, { font: bold, size: 10 });
    for (const l of lines) text(l);
    gap(10);
  };

  text('Invoice', { font: bold, size: 22 });
  gap(2);
  text(doc.number, { font: bold, size: 12 });
  text(doc.statusLine, { size: 10, color: MUTED });
  gap(14);

  block('From', issuerLines(doc.issuer));
  block('Bill to', customerLines(doc.customer));
  block('Details', [`Issued: ${doc.issued}`, `Due: ${doc.due}`, `Period: ${doc.period}`]);

  // The items: description on the left, the amount right-aligned.
  ensure(40);
  text('Items', { font: bold, size: 10 });
  const amountRight = MARGIN + width;
  for (const item of doc.items) {
    const amount = pdfSafe(item.amount);
    const amountWidth = regular.widthOfTextAtSize(amount, 10);
    const lines = wrap(pdfSafe(item.description), regular, 10, width - amountWidth - 20);
    ensure(lines.length * 14);
    page.drawText(amount, { x: amountRight - amountWidth, y: y - 10, size: 10, font: regular, color: INK });
    for (const line of lines) {
      page.drawText(line, { x: MARGIN, y: y - 10, size: 10, font: regular, color: INK });
      y -= 14;
    }
  }
  gap(4);
  ensure(20);
  page.drawLine({ start: { x: MARGIN, y }, end: { x: amountRight, y }, thickness: 0.5, color: MUTED });
  gap(6);
  const total = pdfSafe(doc.total);
  const totalWidth = bold.widthOfTextAtSize(total, 12);
  page.drawText('Total', { x: MARGIN, y: y - 12, size: 12, font: bold, color: INK });
  page.drawText(total, { x: amountRight - totalWidth, y: y - 12, size: 12, font: bold, color: INK });
  y -= 30;

  if (doc.payUrl) block('Pay online', [doc.payUrl]);
  if (doc.issuer.bankingDetails) block('Banking details', [doc.issuer.bankingDetails]);
  if (doc.issuer.footerNote) text(doc.issuer.footerNote, { size: 9, color: MUTED });

  return Buffer.from(await pdf.save());
};

// ── The HTML page ──

const lines = (values: string[]): string => values.map((v) => escapeHtml(v)).join('<br>');

export const renderInvoiceHtml = (doc: InvoiceDocument): string => {
  const items = doc.items
    .map((i) => `<tr><td>${escapeHtml(i.description)}</td><td class="amount">${escapeHtml(i.amount)}</td></tr>`)
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Invoice ${escapeHtml(doc.number)}</title>
<style>
  body { font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #212129; max-width: 720px; margin: 40px auto; padding: 0 20px; line-height: 1.45; }
  h1 { font-size: 28px; margin: 0; }
  .number { font-weight: 700; font-size: 16px; margin-top: 4px; }
  .muted { color: #6b6b78; }
  .grid { display: flex; flex-wrap: wrap; gap: 24px 48px; margin: 28px 0; }
  .grid h2, section h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; margin: 0 0 6px; color: #6b6b78; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  td { padding: 8px 0; border-bottom: 1px solid #e4e4ea; vertical-align: top; }
  td.amount { text-align: right; white-space: nowrap; padding-left: 16px; }
  tr.total td { font-weight: 700; border-bottom: none; font-size: 16px; }
  section { margin-top: 24px; }
  .pay a { display: inline-block; background: #212129; color: #fff; padding: 10px 18px; border-radius: 6px; text-decoration: none; }
  footer { margin-top: 32px; font-size: 13px; }
</style>
</head>
<body>
<h1>Invoice</h1>
<div class="number">${escapeHtml(doc.number)}</div>
<div class="muted">${escapeHtml(doc.statusLine)}</div>
<div class="grid">
  <div><h2>From</h2>${lines(issuerLines(doc.issuer))}</div>
  <div><h2>Bill to</h2>${lines(customerLines(doc.customer))}</div>
  <div><h2>Details</h2>${lines([`Issued: ${doc.issued}`, `Due: ${doc.due}`, `Period: ${doc.period}`])}</div>
</div>
<table>
  <tbody>${items}<tr class="total"><td>Total</td><td class="amount">${escapeHtml(doc.total)}</td></tr></tbody>
</table>
${doc.payUrl ? `<section class="pay"><a href="${escapeHtml(doc.payUrl)}">Pay this invoice</a></section>` : ''}
${doc.issuer.bankingDetails ? `<section><h2>Banking details</h2>${lines(doc.issuer.bankingDetails.split(/\r?\n/))}</section>` : ''}
${doc.issuer.footerNote ? `<footer class="muted">${lines(doc.issuer.footerNote.split(/\r?\n/))}</footer>` : ''}
</body>
</html>`;
};
