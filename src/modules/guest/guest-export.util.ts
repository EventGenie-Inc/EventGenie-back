import { type Writable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import ExcelJS from 'exceljs';
import { answerValue } from '../rsvp/rsvp-answers.util.js';
import { namedTicket } from '../ticket-order/ticket-order-view.js';

// ── Ticket labels (Ticket 9, Round B, D12) ──
// A buyer-guest's tickets, each named as everywhere else ("Lerato Mokoena ·
// Ticket 2 of 3") with its type, and "(cancelled)" once voided. Shared by
// the guest export and the admin console's guest list.
export interface GuestTicketOrder {
  buyerName: string;
  items: { id: string; typeName: string }[];
  tickets: { id: string; number: string; indexInOrder: number; status: string; orderItemId: string }[];
}

export interface GuestTicketLabel {
  ticketId: string;
  number: string;
  name: string;
  typeName: string;
  status: string;
}

export const guestTicketLabels = (orders: GuestTicketOrder[] | undefined): GuestTicketLabel[] =>
  (orders ?? []).flatMap((o) =>
    [...o.tickets]
      .sort((a, b) => a.indexInOrder - b.indexInOrder)
      .map((t) => ({
        ticketId: t.id,
        number: t.number,
        name: namedTicket(o.buyerName, t.indexInOrder, o.tickets.length),
        typeName: o.items.find((i) => i.id === t.orderItemId)?.typeName ?? '',
        status: t.status,
      }))
  );

const ticketsCell = (labels: GuestTicketLabel[]): string =>
  labels.map((l) => `${l.name} · ${l.typeName}${l.status === 'VALID' ? '' : ' (cancelled)'}`).join('; ');

// The orders a guest's tickets came from. One that issued none has no labels;
// asking the database to leave it out made the guest list slow just after a
// big sale (set-join.util.ts).
export const GUEST_TICKET_ORDERS_INCLUDE = {
  orderBy: { createdAt: 'asc' },
  select: {
    buyerName: true,
    items: { select: { id: true, typeName: true } },
    tickets: { select: { id: true, number: true, indexInOrder: true, status: true, orderItemId: true } },
  },
} as const;

interface TemplateEvent {
  id: string;
  name: string;
}

interface ExportEventDay {
  id: string;
  label: string;
}

interface ExportRsvpField {
  id: string;
  label: string;
  fieldType: string;
}

// A DOCUMENT answer is a document id: the cell says "Received" while the
// file is kept, else blank. Never a link (it would outlive its 5 minutes
// and carry the file's name into a spreadsheet passed around), never the id.
export const DOCUMENT_RECEIVED_LABEL = 'Received';

// A MULTI_SELECT answer is a stored list of choices: the cell joins them
// with "; " (an option can hold a comma), blank for none chosen.
export const MULTI_SELECT_SEPARATOR = '; ';

// A registration awaiting the organiser's approval (the registrant and
// their plus-ones): its invite reads ACCEPTED, but the organiser hasn't
// accepted them, so the status column says so instead.
export const PENDING_APPROVAL_STATUS_LABEL = 'Pending approval';

const multiSelectCell = (answer: string): string => {
  const choices = answerValue('MULTI_SELECT', answer);
  return Array.isArray(choices) ? choices.join(MULTI_SELECT_SEPARATOR) : choices;
};

interface ExportInvite {
  status: string;
  inviteEventDay: { eventDay: { id: string; label: string } }[];
  attendances: { eventDayId: string }[];
  rsvpResponses: { rsvpFieldId: string; value: string }[];
}

export interface ExportGuest {
  id: string;
  firstName: string | null;
  surname: string | null;
  email: string | null;
  phoneNumber: string | null;
  hostGuestId: string | null;
  pendingApproval: boolean;
  hostGuest: { firstName: string | null; surname: string | null } | null;
  invites: ExportInvite[];
  // A buyer-guest's orders (Ticket 9, Round B, D12).
  ticketOrders?: GuestTicketOrder[];
}

const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

const displayName = (guest: { firstName: string | null; surname: string | null }): string =>
  [guest.firstName, guest.surname].filter(Boolean).join(' ').trim() || 'Guest';

// A batch is a flat list of primaries and their own plus-ones. For an export
// a caterer scans for seating, a plus-one belongs directly under the host
// they're attached to, so this re-groups into [primary, primary's
// plus-ones..., primary, ...] before any row is built.
const groupByHost = (guests: ExportGuest[]): ExportGuest[] => {
  const primaries = guests.filter((g) => !g.hostGuestId);
  const plusOnesByHost = new Map<string, ExportGuest[]>();
  for (const guest of guests) {
    if (!guest.hostGuestId) continue;
    const list = plusOnesByHost.get(guest.hostGuestId) ?? [];
    list.push(guest);
    plusOnesByHost.set(guest.hostGuestId, list);
  }
  return primaries.flatMap((host) => [host, ...(plusOnesByHost.get(host.id) ?? [])]);
};

export const guestExportFilename = (event: TemplateEvent): string => `guest-export-${slugify(event.name) || event.id}.xlsx`;

// Writes the guest-list export as an .xlsx, event-specific like the import
// template: one column per this event's OWN days, and one per this event's
// OWN custom RSVP fields — built fresh per call since both can change
// between exports. Written to `out` as the batches arrive (EG-80, Round 3):
// a big list neither fills memory nor keeps other requests waiting.
export const writeGuestExport = async (
  out: Writable,
  { eventDays, rsvpFields, withTickets, receivedDocumentIds }: {
    eventDays: ExportEventDay[];
    rsvpFields: ExportRsvpField[];
    // Any guest of the event has bought tickets.
    withTickets: boolean;
    receivedDocumentIds: ReadonlySet<string>;
  },
  batches: AsyncIterable<ExportGuest[]>
): Promise<void> => {
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true });
  const sheet = workbook.addWorksheet('Guests');

  let written = 0;
  const dayColumns = eventDays.map((day) => ({ header: day.label, key: `day_${day.id}`, width: 16 }));
  const fieldColumns = rsvpFields.map((field) => ({ header: field.label, key: `field_${field.id}`, width: 24 }));

  sheet.columns = [
    { header: 'First Name', key: 'firstName', width: 20 },
    { header: 'Surname', key: 'surname', width: 20 },
    { header: 'Contact', key: 'contact', width: 32 },
    { header: 'Invited Days', key: 'invitedDays', width: 28 },
    { header: 'Invite Status', key: 'inviteStatus', width: 16 },
    ...dayColumns,
    ...fieldColumns,
    { header: 'Plus-One Of', key: 'plusOneOf', width: 24 },
    // Only on an event that has sold tickets: a free event's export is
    // unchanged (Ticket 9, Round B, D12).
    ...(withTickets ? [{ header: 'Tickets', key: 'tickets', width: 60 }] : []),
  ];
  sheet.getRow(1).font = { bold: true };

  // Known limitation, called out where an organiser will actually see it:
  // plus-ones have no custom RSVP field answers of their own (v1 captures
  // name only), so every field column is blank on their rows — this is
  // expected, not a fallback to invent.
  const lastFieldColumnLetter = fieldColumns.length > 0
    ? sheet.getColumn(fieldColumns[fieldColumns.length - 1]!.key).letter
    : null;
  if (lastFieldColumnLetter) {
    sheet.getCell(`${lastFieldColumnLetter}1`).note =
      "Plus-ones have no answers of their own for these fields, only a name. " +
      "Ask them directly about anything else, such as dietary needs.";
  }

  sheet.getRow(1).commit();

  for await (const guests of batches) for (const guest of groupByHost(guests)) {
    const invite = guest.invites[0] ?? null;
    const attendedDayIds = new Set((invite?.attendances ?? []).map((a) => a.eventDayId));
    const invitedDayLabels = (invite?.inviteEventDay ?? []).map((d) => d.eventDay.label);
    const responseByField = new Map((invite?.rsvpResponses ?? []).map((r) => [r.rsvpFieldId, r.value]));

    const row: Record<string, string> = {
      firstName: guest.firstName ?? '',
      surname: guest.surname ?? '',
      // Joined rather than "email ?? phone" — a guest who added the
      // channel they weren't imported with at RSVP (rsvp.service.ts's
      // submit()) can hold both, and silently dropping one here would put
      // the organiser right back in the dark this export exists to fix.
      contact: [guest.email, guest.phoneNumber].filter(Boolean).join(' / '),
      invitedDays: invitedDayLabels.join(', '),
      inviteStatus: guest.pendingApproval ? PENDING_APPROVAL_STATUS_LABEL : (invite?.status ?? ''),
      plusOneOf: guest.hostGuest ? displayName(guest.hostGuest) : '',
      tickets: ticketsCell(guestTicketLabels(guest.ticketOrders)),
    };
    for (const day of eventDays) {
      row[`day_${day.id}`] = attendedDayIds.has(day.id) ? 'Yes' : '';
    }
    for (const field of rsvpFields) {
      const answer = responseByField.get(field.id) ?? '';
      row[`field_${field.id}`] = field.fieldType === 'DOCUMENT'
        ? (receivedDocumentIds.has(answer) ? DOCUMENT_RECEIVED_LABEL : '')
        : field.fieldType === 'MULTI_SELECT'
          ? multiSelectCell(answer)
          : answer;
    }

    sheet.addRow(row).commit();
    if (++written % 100 === 0) await nextTurn();
  }

  await workbook.commit();
};
