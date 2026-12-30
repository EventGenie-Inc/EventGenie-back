import { readFileSync } from 'fs';
import { resolve } from 'path';
import { promisify } from 'util';
import { deflate } from 'zlib';
import QRCode from 'qrcode';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, StandardFonts, degrees, drawImage, rgb, type PDFFont, type PDFPage, type PDFRef, type RGB } from 'pdf-lib';
import { formatGuestDate, formatGuestTime } from '../../shared/utils/guest-date.util.js';
import { TICKET_NOTICE_LINES, TICKET_NOTICE_LINK } from '../ticketing-terms/ticketing-terms.config.js';

// ─────────────────────────────────────────
//  THE TICKETS PDF (ticket sales Round B)
//
//  One page per ticket, attached to the buyer's confirmation email: the
//  event, each admitted day with its venue or "Online", the ticket type, its
//  QR (only for a ticket that admits a venue day: online-only tickets have
//  none, their link is in the email), its number, the buyer's name and
//  "Ticket 2 of 3". The QR is the same payload the order page shows
//  (EVT1.…). Built in memory, never stored; never logged. Each page ends with
//  the e-velope logo (see "The logo" below).
//
//  A page never overflows (see "Fitting the page"): every block is measured
//  before anything is drawn, long text is cut to a set number of lines, and
//  more than 3 days (or a list that doesn't fit) is shown compactly. Nothing
//  is drawn below the footer's top edge.
// ─────────────────────────────────────────

export interface PdfTicket {
  number: string;
  typeName: string;
  label: string; // "Ticket 2 of 3"
  payload: string | null;
  days: PdfDay[];
}

export interface PdfDay {
  label: string;
  date: Date;
  startTime: Date | null;
  endTime: Date | null;
  online: boolean;
  location: string | null;
  address: string | null;
}

export interface PdfOrder {
  eventName: string;
  hostName: string | null;
  buyerName: string;
  // Ticket 9, Round B: the seller of record, printed in the footer beside
  // the logo (the ticket notice, ticketing-terms.config.ts), with the link
  // to the order's refund and cancellation policy (by the order's policy
  // reference, never a ticket's number). Left out (older callers, tests),
  // the footer has the logo only.
  sellerName?: string;
  policyUrl?: string | null;
  tickets: PdfTicket[];
}

const PAGE: [number, number] = [420, 595]; // A5, portrait
const MARGIN = 32;
const INK = rgb(0.13, 0.13, 0.16);
const MUTED = rgb(0.42, 0.42, 0.47);
const QR_SIZE = 190;
const LINE_GAP = 4; // added to the font size for each line's advance
const ELLIPSIS = '…'; // WinAnsi has it: the standard fonts draw it

// The standard fonts only draw Latin-1 (WinAnsi): typographic quotes and
// dashes are mapped, anything else outside it becomes "?". Applied to what
// the organiser and buyer typed (safeOrder); this file's own wording uses
// WinAnsi's "–" and "…" directly.
const MAPPED: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...' };
export const pdfSafe = (text: string): string =>
  [...text].map((ch) => MAPPED[ch] ?? (ch.charCodeAt(0) <= 0xff ? ch : '?')).join('');

// Words to lines no wider than `width`; a word wider than a whole line is
// broken by characters, so nothing runs off the page's side.
const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  const words = text.split(/\s+/).filter(Boolean).flatMap((word) => {
    if (fits(word)) return [word];
    const pieces: string[] = [];
    let piece = '';
    for (const ch of word) {
      if (piece && !fits(piece + ch)) {
        pieces.push(piece);
        piece = '';
      }
      piece += ch;
    }
    return piece ? [...pieces, piece] : pieces;
  });
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next) || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
};

// Wrapped, then cut to `maxLines`, the last ending with "…" when cut: at a
// word's end where one fits, by characters only when a single word doesn't.
const clamp = (text: string, font: PDFFont, size: number, width: number, maxLines: number): string[] => {
  const lines = wrap(text, font, size, width);
  if (lines.length <= maxLines) return lines;
  const fits = (s: string) => font.widthOfTextAtSize(s + ELLIPSIS, size) <= width;
  const words = lines[maxLines - 1]!.split(' ');
  while (words.length > 1 && !fits(words.join(' '))) words.pop();
  let last = words.join(' ').replace(/[\s,;:.–-]+$/, '');
  while (last && !fits(last)) last = last.slice(0, -1);
  return [...lines.slice(0, maxLines - 1), last + ELLIPSIS];
};

// ── The logo ──
// The email lockup PNG (400x90, a byte copy of the frontend's
// public/brand/e-velope-logo-email.png), read and unpacked once per
// process, embedded once per document, drawn on every page. Resolved from the project
// root, not this file: the built server runs from dist/, and the file is not
// copied there. Never fetched over the network. If it can't be read or
// embedded the page gets the word "e-velope" instead: a ticket is never lost
// over a logo.
export const TICKET_PDF_LOGO_PATH = resolve(process.cwd(), 'assets', 'brand', 'e-velope-logo-email.png');
const LOGO_HEIGHT = 24; // pt; the width keeps the PNG's proportions (~107pt, ~270 ppi)
const LOGO_Y = MARGIN / 2;
// The footer: the band at the bottom of the page holding the logo (16 to 40pt)
// and 8pt clear above it. Nothing else is ever drawn below its top edge.
export const FOOTER_TOP = LOGO_Y + LOGO_HEIGHT + 8;

// ── Images, ready made (EG-80, Round 3) ──
// pdf-lib unpacks a PNG and packs it again in JavaScript, for every document
// and every code: most of a payment's CPU. So the logo is unpacked once per
// process and its packed pixels reused, and a code's pixels are written
// straight into the document, packed by zlib off the main thread.
const pack = promisify(deflate);

interface PackedImage { width: number; height: number; bitsPerComponent: number; colorSpace: 'DeviceRGB' | 'DeviceGray'; pixels: Uint8Array; alpha: PackedImage | null }

const addImage = (pdf: PDFDocument, image: PackedImage): PDFRef => {
  const { width, height, bitsPerComponent, colorSpace, pixels, alpha } = image;
  const dict = pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: bitsPerComponent, ColorSpace: colorSpace, Filter: 'FlateDecode',
    ...(alpha && { SMask: addImage(pdf, alpha) }),
  });
  return pdf.context.register(PDFRawStream.of(dict, pixels));
};

const placeImage = (page: PDFPage, image: PDFRef, at: { x: number; y: number; width: number; height: number }): void => {
  page.pushOperators(...drawImage(page.node.newXObject('Image', image), { ...at, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) }));
};

// About 360 pixels across: 180 to the inch at the size it is printed.
const QR_PIXELS = 360;
const QR_QUIET_MODULES = 2;
const qrImage = async (payload: string): Promise<PackedImage> => {
  const { modules } = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const across = modules.size + 2 * QR_QUIET_MODULES;
  const scale = Math.max(1, Math.floor(QR_PIXELS / across));
  const width = across * scale;
  const grey = Buffer.alloc(width * width, 255);
  for (let row = 0; row < modules.size; row++) {
    const top = (row + QR_QUIET_MODULES) * scale * width;
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) grey.fill(0, top + (col + QR_QUIET_MODULES) * scale, top + (col + QR_QUIET_MODULES + 1) * scale);
    }
    for (let line = 1; line < scale; line++) grey.copyWithin(top + line * width, top, top + width);
  }
  return { width, height: width, bitsPerComponent: 8, colorSpace: 'DeviceGray', pixels: await pack(grey), alpha: null };
};

let logoPath = TICKET_PDF_LOGO_PATH;
// undefined: not read yet; null: unusable (already logged).
let logoImage: PackedImage | null | undefined;

// The logo's packed pixels and transparency, as pdf-lib embeds them.
const readLogo = async (): Promise<PackedImage | null> => {
  let step = 'read';
  try {
    const bytes = readFileSync(logoPath);
    step = 'embedded';
    const pdf = await PDFDocument.create();
    const embedded = await pdf.embedPng(bytes);
    await pdf.flush();
    const packed = (ref: PDFRef): PackedImage => {
      const { dict, contents } = pdf.context.lookup(ref) as PDFRawStream;
      const number = (key: string): number => dict.lookup(PDFName.of(key), PDFNumber).asNumber();
      const alpha = dict.get(PDFName.of('SMask'));
      return {
        width: number('Width'), height: number('Height'), bitsPerComponent: number('BitsPerComponent'),
        colorSpace: dict.lookup(PDFName.of('ColorSpace'))?.toString() === '/DeviceGray' ? 'DeviceGray' : 'DeviceRGB',
        pixels: contents, alpha: alpha ? packed(alpha as PDFRef) : null,
      };
    };
    return packed(embedded.ref);
  } catch (err) {
    console.error(`[ticket-pdf] logo not ${step}, using text instead:`, err instanceof Error ? err.message : err);
    return null; // the same bytes would fail every time
  }
};

/** Tests only: read the logo from another path on the next PDF (none: the real one). */
export const setTicketPdfLogoPathForTests = (path?: string): void => {
  logoPath = path ?? TICKET_PDF_LOGO_PATH;
  logoImage = undefined;
};

// ── Days ──
// Up to 3 days, each is listed in full: its label, date and time, then its
// venue or "Online". More than 3, or a full list that doesn't fit, is
// compact: the venue days' dates in one line ("5 days: Mon 1 – Fri 5 Dec",
// or "Mon 1, Wed 3, Fri 5 Dec" when they aren't consecutive), the venue once
// if every venue day shares it (otherwise a pointer to the email and order
// page, which list each day's venue), and "Plus online sessions" for online
// days. Dates are calendar dates, read in UTC (guest-date.util.ts).
const FULL_DAYS_MAX = 3;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

const whenOf = (d: PdfDay): string => {
  const start = d.startTime ? formatGuestTime(d.startTime) : null;
  const end = d.endTime ? formatGuestTime(d.endTime) : null;
  const time = start && end ? `${start} to ${end}` : start;
  return `${d.label}: ${formatGuestDate(d.date)}${time ? `, ${time}` : ''}`;
};

const venueOf = (d: PdfDay): string => [d.location, d.address].filter(Boolean).join(', ');

const dayStart = (date: Date): number => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
const weekdayDay = (t: number): string => `${WEEKDAYS[new Date(t).getUTCDay()]} ${new Date(t).getUTCDate()}`;
const monthOf = (t: number): string => MONTHS[new Date(t).getUTCMonth()]!;

// The distinct calendar dates, earliest first, in the compact forms.
const compactDates = (days: PdfDay[]): { list: string; range: string | null; span: string } => {
  const dates = [...new Set(days.map((d) => dayStart(d.date)))].sort((a, b) => a - b);
  const first = dates[0]!;
  const last = dates[dates.length - 1]!;
  const sameMonth = monthOf(first) === monthOf(last) && last - first < 31 * DAY_MS;
  const fromTo = `${weekdayDay(first)}${sameMonth ? '' : ` ${monthOf(first)}`} – ${weekdayDay(last)} ${monthOf(last)}`;
  const consecutive = dates.length > 1 && dates.every((t, i) => i === 0 || t - dates[i - 1]! === DAY_MS);
  // "Mon 29, Wed 31 Dec, Fri 2 Jan": each month named after its last date.
  const list = dates
    .map((t, i) => (i === dates.length - 1 || monthOf(dates[i + 1]!) !== monthOf(t) ? `${weekdayDay(t)} ${monthOf(t)}` : weekdayDay(t)))
    .join(', ');
  return {
    list,
    range: consecutive ? `${dates.length} days: ${fromTo}` : null,
    // The last resort when even the list is too long: one line, always.
    span: dates.length === 1 ? list : `${dates.length} days from ${fromTo}`,
  };
};

// ── Fitting the page ──
// A page is a list of blocks, measured before anything is drawn: lines of
// text (each advancing its font size plus 4pt) or the QR. The QR keeps its
// size (190pt) and place (centred, just below the details), as it always had.
interface TextLine {
  text: string;
  font: PDFFont;
  size: number;
  color: RGB;
}
type Block = { kind: 'text'; lines: TextLine[]; gap: number } | { kind: 'space'; height: number } | { kind: 'qr'; payload: string };

const descentOf = (line: TextLine): number => line.font.heightAtSize(line.size) - line.font.heightAtSize(line.size, { descender: false });

const TOP = PAGE[1] - MARGIN;

// The lowest point the blocks reach, walked exactly as they are drawn: a
// line's baseline less its font's descender (the lowest ink of its text),
// the QR's bottom edge.
const lowestPoint = (blocks: Block[]): number => {
  let y = TOP;
  let lowest = TOP;
  for (const b of blocks) {
    if (b.kind === 'space') y -= b.height;
    else if (b.kind === 'qr') lowest = Math.min(lowest, (y -= QR_SIZE));
    else {
      for (const line of b.lines) lowest = Math.min(lowest, (y -= line.size + LINE_GAP) - descentOf(line));
      y -= b.gap;
    }
  }
  return lowest;
};

const CONTENT_WIDTH = PAGE[0] - MARGIN * 2;

type DaysMode = 'full' | 'compact' | 'span';

const pageBlocks = (order: PdfOrder, ticket: PdfTicket, fonts: { regular: PDFFont; bold: PDFFont }, mode: DaysMode): Block[] => {
  const { regular, bold } = fonts;
  const lines = (text: string, size: number, font: PDFFont, color: RGB, maxLines: number): TextLine[] =>
    clamp(text, font, size, CONTENT_WIDTH, maxLines).map((t) => ({ text: t, font, size, color }));
  const text = (ls: TextLine[], gap = 0): Block => ({ kind: 'text', lines: ls, gap });

  const blocks: Block[] = [
    text(lines(ticket.label.toUpperCase(), 9, bold, MUTED, 1), 4),
    text(lines(order.eventName, 18, bold, INK, 2), 2),
  ];
  if (order.hostName) blocks.push(text(lines(`Hosted by ${order.hostName}`, 10, regular, MUTED, 1), 8));
  blocks.push(text(lines(ticket.typeName, 13, bold, INK, 1), 6));

  const days = [...ticket.days].sort((a, b) => a.date.getTime() - b.date.getTime());
  if (mode === 'full') {
    for (const day of days) {
      blocks.push(text(lines(whenOf(day), 10, bold, INK, 2)));
      blocks.push(text(lines(day.online ? 'Online (the link is in your email)' : venueOf(day), 10, regular, MUTED, 2), 4));
    }
  } else if (days.length > 0) {
    const venueDays = days.filter((d) => !d.online);
    const dated = venueDays.length ? venueDays : days;
    const forms = compactDates(dated);
    const datesLines =
      mode === 'span'
        ? lines(forms.span, 10, bold, INK, 1)
        : forms.range
          ? lines(forms.range, 10, bold, INK, 1)
          : wrap(forms.list, bold, 10, CONTENT_WIDTH).length <= 3
            ? lines(forms.list, 10, bold, INK, 3)
            : lines(forms.span, 10, bold, INK, 1);
    blocks.push(text(datesLines));
    if (venueDays.length) {
      const venues = new Set(venueDays.map(venueOf));
      const venue = venues.size === 1
        ? [...venues][0]!
        : 'Venue details for each day are in your confirmation email and on your order page.';
      if (venue) blocks.push(text(lines(venue, 10, regular, MUTED, 2)));
      if (venueDays.length < days.length) blocks.push(text(lines('Plus online sessions: the links are in your email.', 10, regular, MUTED, 2)));
    } else {
      blocks.push(text(lines('Online: the links are in your email.', 10, regular, MUTED, 1)));
    }
    (blocks[blocks.length - 1] as Extract<Block, { kind: 'text' }>).gap = 4;
  }

  blocks.push({ kind: 'space', height: 10 });
  if (ticket.payload) {
    blocks.push({ kind: 'qr', payload: ticket.payload });
    blocks.push({ kind: 'space', height: 6 });
    blocks.push(text(lines('Show this code at the door. It admits one person, once on each day above.', 9, regular, MUTED, 2), 6));
  } else {
    blocks.push(text(lines('This ticket is for online days only: join with the link in your email. No code is needed.', 10, regular, MUTED, 2), 6));
  }
  blocks.push(text(lines(`Ticket number: ${ticket.number}`, 11, bold, INK, 1)));
  // Named for its buyer (Ticket 9, Round A): "Lerato Mokoena · Ticket 2 of 3".
  // A long name is cut with "…", never the ticket's position after it.
  const position = ` · ${ticket.label}`;
  const [holder] = clamp(order.buyerName, regular, 10, CONTENT_WIDTH - regular.widthOfTextAtSize(position, 10), 1);
  blocks.push(text([{ text: `${holder ?? ''}${position}`, font: regular, size: 10, color: MUTED }]));
  return blocks;
};

// The fullest layout that fits: every day in full (up to 3), then compact,
// then the one-line span. Every block is capped in lines, so the span
// layout's depth has a fixed ceiling well inside the page (about 450 of the
// 515pt); the guard below only logs if that ever stops being true.
const layoutFor = (order: PdfOrder, ticket: PdfTicket, fonts: { regular: PDFFont; bold: PDFFont }): Block[] => {
  const modes: DaysMode[] = ticket.days.length <= FULL_DAYS_MAX ? ['full', 'compact', 'span'] : ['compact', 'span'];
  for (const mode of modes) {
    const blocks = pageBlocks(order, ticket, fonts, mode);
    if (lowestPoint(blocks) >= FOOTER_TOP) return blocks;
  }
  console.error('[ticket-pdf] a ticket page is taller than the space above the footer; lines below it are left out');
  return pageBlocks(order, ticket, fonts, 'span');
};

const safeText = (s: string | null): string | null => (s === null ? null : pdfSafe(s));
const safeOrder = (order: PdfOrder): PdfOrder => ({
  ...order,
  ...(order.sellerName !== undefined && { sellerName: pdfSafe(order.sellerName) }),
  eventName: pdfSafe(order.eventName),
  hostName: safeText(order.hostName),
  buyerName: pdfSafe(order.buyerName),
  tickets: order.tickets.map((t) => ({
    ...t,
    number: pdfSafe(t.number),
    typeName: pdfSafe(t.typeName),
    label: pdfSafe(t.label),
    days: t.days.map((d) => ({ ...d, label: pdfSafe(d.label), location: safeText(d.location), address: safeText(d.address) })),
  })),
});

// ── The seller footer (Ticket 9, Round B; the notice's words, EG-63) ──
// Inside the footer band, right of the logo, three lines: the ticket
// notice's two sentences (ticketing-terms.config.ts), then "Refund policy:"
// and the link. A line too wide is shrunk (never below 5pt; the link, never
// cut, below 4pt), and only then is a long name cut with "…", never the
// words around it. Three lines of 6.5pt fill the logo's 24pt height, so the
// page above is laid out exactly as before.
export const FOOTER_TEXT_SIZE = 6.5;
const FOOTER_NAME_MIN_SIZE = 5;
const FOOTER_LINK_MIN_SIZE = 4;
const drawSellerFooter = (page: PDFPage, order: PdfOrder, font: PDFFont, x: number): void => {
  const width = PAGE[0] - MARGIN - x;
  const shrink = (text: string, min: number): number => {
    let size = FOOTER_TEXT_SIZE;
    while (size > min && font.widthOfTextAtSize(text, size) > width) size -= 0.25;
    return size;
  };
  let y = LOGO_Y + LOGO_HEIGHT - FOOTER_TEXT_SIZE;
  const draw = (text: string, size: number): void => {
    page.drawText(text, { x, y, size, font, color: MUTED });
    y -= FOOTER_TEXT_SIZE + 1.5;
  };
  for (const template of TICKET_NOTICE_LINES) {
    const [before, after] = template.split('{organiserName}') as [string, string];
    const size = shrink(before + order.sellerName + after, FOOTER_NAME_MIN_SIZE);
    const [name] = clamp(order.sellerName ?? '', font, size, width - font.widthOfTextAtSize(before + after, size), 1);
    draw(before + (name ?? '') + after, size);
  }
  if (!order.policyUrl) return;
  const link = `${TICKET_NOTICE_LINK}: ${pdfSafe(order.policyUrl)}`;
  draw(link, shrink(link, FOOTER_LINK_MIN_SIZE));
};

// One at a time in this process: each page is some 10 ms of work during
// which nobody else is answered, so a rush of them takes turns with everything
// else instead of piling up.
let building: Promise<unknown> = Promise.resolve();
export const buildTicketsPdf = (input: PdfOrder): Promise<Buffer> => {
  const built = building.then(() => build(input));
  building = built.catch(() => undefined);
  return built;
};

const build = async (input: PdfOrder): Promise<Buffer> => {
  const order = safeOrder(input);
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(`Tickets: ${order.eventName}`));
  pdf.setCreator('e-velope');
  const fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  if (logoImage === undefined) logoImage = await readLogo();
  const logo = logoImage && { ...logoImage, ref: addImage(pdf, logoImage) };

  for (const ticket of order.tickets) {
    await new Promise((resolve) => setImmediate(resolve));
    const page: PDFPage = pdf.addPage(PAGE);
    let y = TOP;
    for (const block of layoutFor(order, ticket, fonts)) {
      if (block.kind === 'space') y -= block.height;
      else if (block.kind === 'qr') {
        y -= QR_SIZE;
        placeImage(page, addImage(pdf, await qrImage(block.payload)), { x: (PAGE[0] - QR_SIZE) / 2, y, width: QR_SIZE, height: QR_SIZE });
      } else {
        for (const line of block.lines) {
          y -= line.size + LINE_GAP;
          // Never below the footer, whatever the measuring said.
          if (y - descentOf(line) < FOOTER_TOP) continue;
          page.drawText(line.text, { x: MARGIN, y, size: line.size, font: line.font, color: line.color });
        }
        y -= block.gap;
      }
    }
    let logoRight: number;
    if (logo) {
      const width = (logo.width / logo.height) * LOGO_HEIGHT;
      placeImage(page, logo.ref, { x: MARGIN, y: LOGO_Y, width, height: LOGO_HEIGHT });
      logoRight = MARGIN + width;
    } else {
      page.drawText('e-velope', { x: MARGIN, y: LOGO_Y + 8, size: 10, font: fonts.bold, color: MUTED });
      logoRight = MARGIN + fonts.bold.widthOfTextAtSize('e-velope', 10);
    }
    if (order.sellerName) drawSellerFooter(page, order, fonts.regular, logoRight + 12);
  }
  return Buffer.from(await pdf.save());
};
