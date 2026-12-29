import { readFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { clearSentEmails, sentEmails } from '../helpers/sent-emails.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { buildTicketsPdf } from '../../src/modules/ticket-order/ticket-pdf.util.js';
import { checkoutNotice, ticketNotice } from '../../src/modules/ticketing-terms/ticketing-terms.config.js';
import { acceptTicketingTermsDirectly, cleanupTicketSalesFixtures, createOrg, createTicketedEvent, createType, givePayoutAccount, salesUrl, setSales, withoutTicketingTerms } from './helpers.js';
import { checkout, latestReference, pay, prisma, sellingEvent, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  THE TICKETING TERMS' TEXT AND THE BUYERS' NOTICES (EG-63)
//
//  Read from the source of record, docs/legal/ticketing-terms-<version>.md:
//  what the app serves must be its words exactly. New terms: point VERSION at
//  the new file.
// ─────────────────────────────────────────

const VERSION = '2026-12-29-draft';
const PLACEHOLDER = '2026-12-06-placeholder';
const doc = readFileSync(`docs/legal/ticketing-terms-${VERSION}.md`, 'utf8').replace(/\r\n/g, '\n');
const section = (heading: string): string => {
  const level = heading.split(' ')[0]!;
  const after = doc.split(`\n${heading}\n`)[1]!;
  return after.split(level === '##' ? '\n## ' : /\n###? /)[0]!.trim();
};
const quotes = (heading: string) => section(heading).split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2));
const bullets = (heading: string) => section(heading).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
const [guestsPayNotice, organiserPaysNotice] = quotes('### At checkout, above the Pay button') as [string, string];
const [ticketNoticeText] = quotes('### On every ticket and in the confirmation email') as [string];

const DECLARATIONS = { bankingDetailsAccurate: true, responsibleForRefundsAndDisputes: true, meetsCpaAndPopiaDuties: true, keepsRefundRecords: true };
const terms = async (actor: Actor) => (await request(app).get('/api/ticketing-terms').set(headersFor(actor))).body.data;
const accept = (actor: Actor) => request(app).post('/api/ticketing-terms/accept').set(headersFor(actor)).send({ version: VERSION, declarations: DECLARATIONS });
const quoteOf = async (s: Selling, quantity = 1) =>
  (await request(app).post('/api/ticket-orders/quote').send({ shareToken: s.ev.shareToken, items: [{ ticketTypeId: s.general, quantity }] })).body.data;
const setPayer = (s: Selling, feePayer: string) => request(app).put(`${salesUrl(s.ev.eventId)}/fee-payer`).set(headersFor(s.org.admin)).send({ feePayer });
const nameOrg = (tenantId: string, name: string) => prisma.tenant.update({ where: { id: tenantId }, data: { name } });
const filled = (template: string, name: string, fee = '') => template.split('{organiserName}').join(name).split('{bookingFee}').join(fee);

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});
afterEach(cleanupTicketSalesFixtures);

describe('GET /api/ticketing-terms serves the document, word for word', () => {
  it('the version, clauses 1 to 11, the declarations, the hosting confirmation and the notices', async () => {
    const org = await createOrg();
    const data = await terms(org.admin);
    expect(data.currentVersion).toBe(VERSION);
    expect(doc).toContain(`Version: ${VERSION}`);
    expect(data.title).toBe('Ticketing Terms for Organisers');
    expect(data.text).toBe(section('## Ticketing Terms for Organisers').replace(/^### /gm, ''));
    const headings = (data.text as string).split('\n\n').filter((p) => /^\d+\. /.test(p)).map((p) => Number.parseInt(p, 10));
    expect(headings).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

    expect(data.declarationsIntro).toBe('An admin of the organisation ticks all four when accepting the terms.');
    expect(data.declarations).toEqual(Object.keys(DECLARATIONS).map((key, i) => ({ key, text: bullets('## Organiser declarations')[i] })));
    expect(data.hostingConfirmation).toEqual({
      version: VERSION,
      intro: 'Ticked once per event before its ticket sales are switched on.',
      text: bullets('## Event hosting confirmation')[0],
    });
    expect(data.buyerNotices).toEqual({
      checkout: { GUESTS: guestsPayNotice, ORGANISER: organiserPaysNotice },
      ticket: ticketNoticeText,
      termsOfService: quotes('### Addition to the public e-velope Terms of Service')[0],
    });
    // Nothing left for the lawyer, or from the placeholder.
    expect(JSON.stringify(data)).not.toMatch(/placeholder|\[See question|square brackets|\[organiser name\]|\[amount\]/i);
  }, 60_000);

  it('the wording Levy set for clauses 3.5, 9 and 10', async () => {
    const paragraphs = ((await terms((await createOrg()).admin)).text as string).split('\n\n');
    expect(paragraphs.find((p) => p.startsWith('3.5 '))).toMatch(/they remain payable and will not be refunded unless applicable law requires it\.$/);
    expect(paragraphs[paragraphs.indexOf('9. Records') + 1]).toBe('You must keep records of refunds you issue to guests for at least five (5) years.');
    expect(paragraphs[paragraphs.indexOf("10. Guests' personal information") + 1]).toBe(
      "Buyers' names and contact details are collected to issue tickets, manage attendance and give each buyer access to the event's guest portal. They are shared with you as the organiser so you can run your event, and you must use them only for that purpose and in line with the Protection of Personal Information Act. MashWare processes them to provide the ticketing service, as described in the e-velope Privacy Policy."
    );
  }, 60_000);

  it("the event's ticket sales page has the same hosting confirmation and version", async () => {
    const org = await createOrg();
    const ev = await createTicketedEvent(org);
    const view = (await request(app).get(salesUrl(ev.eventId)).set(headersFor(org.admin))).body.data;
    expect(view.hostingConfirmationText).toEqual((await terms(org.admin)).hostingConfirmation);
    expect(view.ticketingTermsVersion).toBe(VERSION);
  }, 60_000);
});

describe('the notice at checkout, by who pays the fees', () => {
  it("guests pay: the booking fee, this cart's; organiser pays: no booking fee", async () => {
    const s = await sellingEvent();
    await nameOrg(s.org.tenantId, 'Wits Events');
    expect((await quoteOf(s)).checkoutNotice).toBe(filled(guestsPayNotice, 'Wits Events', 'R12.24'));
    const two = await quoteOf(s, 2);
    expect(two.checkoutNotice).toBe(filled(guestsPayNotice, 'Wits Events', `R${(two.amounts.feesCents / 100).toFixed(2)}`));

    expect((await setPayer(s, 'ORGANISER')).status).toBe(200);
    expect((await quoteOf(s)).checkoutNotice).toBe(filled(organiserPaysNotice, 'Wits Events'));
  }, 60_000);

  it('an order keeps the notice of its own option after the event changes', async () => {
    const s = await sellingEvent();
    await nameOrg(s.org.tenantId, 'Wits Events');
    const buy = async () => (await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer: { name: 'Lerato Mokoena', email: `n-${randomUUID()}@test.invalid` } })).body.data;
    const status = async (token: string) => (await request(app).post('/api/ticket-orders/status').send({ token })).body.data;

    const first = await buy();
    expect(first.checkoutNotice).toBe(filled(guestsPayNotice, 'Wits Events', 'R12.24'));
    expect((await setPayer(s, 'ORGANISER')).status).toBe(200);
    const second = await buy();
    expect(second.checkoutNotice).toBe(filled(organiserPaysNotice, 'Wits Events'));
    expect((await status(first.orderToken)).checkoutNotice).toBe(filled(guestsPayNotice, 'Wits Events', 'R12.24'));
  }, 60_000);

  it('a name is only ever text, and thousands are grouped', () => {
    expect(checkoutNotice('A $& {bookingFee} Co', 'GUESTS', 122_405)).toBe(
      'Sold by A $& {bookingFee} Co. e-velope provides the ticketing. The total includes a booking fee of R1,224.05, which isn’t refundable. Refunds are handled by A $& {bookingFee} Co under their refund policy. [View the refund policy]'
    );
    expect(`${ticketNotice('$1 Club')} [Refund policy]`).toBe(filled(ticketNoticeText, '$1 Club'));
  });
});

describe('the notice on every ticket and in the confirmation email', () => {
  it('both have the whole notice, with the policy linked', async () => {
    const s = await sellingEvent();
    await nameOrg(s.org.tenantId, 'Wits Events');
    const email = `t-${randomUUID()}@test.invalid`;
    const order = (await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer: { name: 'Lerato Mokoena', email } })).body.data;
    await pay(await latestReference(order.orderId));
    const words = filled(ticketNoticeText, 'Wits Events').replace(' [Refund policy]', '');
    const sent = sentEmails().find((e) => e.to === email)! as unknown as { html: string; text: string; attachments: { content: string }[] };
    expect(sent.text).toContain(words);
    expect(sent.html).toContain(words);
    expect(sent.text).toMatch(/Refund policy:\n\S+\/tickets\/refund-policy\?ref=RP-/);
    const [page] = await pdfPagesOf(Buffer.from(sent.attachments[0]!.content, 'base64'));
    expect(page!.text.join(' ')).toContain(words);
    expect(page!.text.join('\n')).toMatch(/Refund policy: \S+\/tickets\/refund-policy\?ref=RP-/);
  }, 60_000);

  it("a very long name is cut, never the notice's own words", async () => {
    const pdf = await buildTicketsPdf({
      eventName: 'Gala', hostName: null, buyerName: 'Lerato', sellerName: 'The Extraordinarily Long Organisation Name '.repeat(6).trim(), policyUrl: 'https://e-velope.test/tickets/refund-policy?ref=RP-AAAA-BBBB-CCCC',
      tickets: [{ number: 'TK-1', typeName: 'General', label: 'Ticket 1 of 1', payload: null, days: [] }],
    });
    const text = (await pdfPagesOf(pdf))[0]!.text;
    expect(text.some((l) => /^Sold by The Extra.+\. e-velope provides the ticketing\.$/.test(l))).toBe(true);
    expect(text.some((l) => /^Questions about this event or refunds: contact The Extra.+\.$/.test(l))).toBe(true);
  });
});

describe('an organisation that accepted the placeholder', () => {
  it('keeps selling, must accept again to switch on another event, and its old acceptance stays as it was', async () => {
    const s = await sellingEvent();
    await withoutTicketingTerms(s.org.tenantId);
    await acceptTicketingTermsDirectly(s.org.tenantId, s.org.admin, PLACEHOLDER);
    const old = await prisma.ticketingTermsAcceptance.findFirstOrThrow({ where: { tenantId: s.org.tenantId } });
    expect(old.version).toBe(PLACEHOLDER);

    expect((await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }])).status).toBe(201);
    expect(await terms(s.org.admin)).toMatchObject({ currentVersion: VERSION, accepted: false, acceptance: { version: PLACEHOLDER } });

    await givePayoutAccount(s.org.tenantId);
    const second = await createTicketedEvent(s.org);
    expect((await createType(s.org.admin, second.eventId)).status).toBe(201);
    const refused = await setSales(s.org.admin, second.eventId, { enabled: true });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('TICKET_SALES_TERMS_REQUIRED');

    expect((await accept(s.org.admin)).status).toBe(200);
    expect((await setSales(s.org.admin, second.eventId, { enabled: true })).status).toBe(200);

    // Two records: the old one untouched (and the database lets nobody change it).
    const rows = await prisma.ticketingTermsAcceptance.findMany({ where: { tenantId: s.org.tenantId }, orderBy: { acceptedAt: 'asc' } });
    expect(rows.map((r) => r.version)).toEqual([PLACEHOLDER, VERSION]);
    expect(rows[0]).toEqual(old);
    await expect(prisma.ticketingTermsAcceptance.update({ where: { id: old.id }, data: { version: VERSION } })).rejects.toThrow();
  }, 90_000);
});
