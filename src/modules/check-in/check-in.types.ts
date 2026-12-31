// What the guest said about THIS day — derived from the invite's overall
// answer plus its per-day RSVP rows (Attendance), never stored:
//   YES          accepted, and ticked this day
//   NO           declined, or accepted but did not tick this day
//   NO_RESPONSE  never answered
export type RsvpForDay = 'YES' | 'NO' | 'NO_RESPONSE';

export interface DayRosterRow {
  guestId: string;
  inviteId: string;
  name: string;
  // email, else phone — so two guests both showing as "Guest" (imported by
  // phone, no name yet) can still be told apart at the door.
  contact: string | null;
  isPlusOne: boolean;
  // Who a plus-one is with, so they can be found next to their host.
  hostName: string | null;
  rsvp: RsvpForDay;
  checkedIn: boolean;
  checkedInAt: string | null;
}

// All counts are PEOPLE, plus-ones included, and every one is of the whole
// day by the rule `guests` lists them by, whatever the search or the page.
export interface DayRosterCounts {
  // Everyone invited to this day — the length of the whole list.
  invited: number;
  // Said YES to this day: the forecast "expected vs arrived" is measured against.
  expected: number;
  // Invited but never answered / said no or didn't tick this day.
  noResponse: number;
  notAttending: number;
  // Everyone checked in today, however they were expected.
  arrived: number;
  arrivedExpected: number;
  // Turned up without having said YES (non-responders, decliners, other-day
  // ticks) — the walk-ins.
  arrivedUnexpected: number;
  // Said YES and not here yet.
  stillExpected: number;
}

// GET …/days/:dayId/counts (EG-80, Round 3c): what the scanner shows, guests
// and tickets together. The day's own numbers from the door list, shared
// between scanners (door-counts.ts).
export interface DoorCounts {
  // Everyone checked in for the day, walk-ins included: the list's
  // counts.arrived + ticketCounts.arrived. (The dashboard's checkedIn is
  // narrower: it leaves walk-ins out.)
  arrived: number;
  // Said yes to the day, or hold a valid ticket for it: counts.expected +
  // ticketCounts.valid.
  expected: number;
  // How many of `arrived` are guests who hadn't said yes:
  // counts.arrivedUnexpected.
  walkIns: number;
}

// A ticket on the door list (ticket sales Round B): found by the buyer's
// name or the ticket's number, checked in and undone like a guest.
export interface DayRosterTicketRow {
  ticketId: string;
  ticketNumber: string;
  buyerName: string;
  typeName: string;
  // "Ticket 2 of 3"
  label: string;
  // "Lerato Mokoena · Ticket 2 of 3" (Ticket 9, Round A: named tickets).
  name: string;
  checkedIn: boolean;
  checkedInAt: string | null;
}

// GET …/days/:dayId?search&status&list&limit&guestsAfter&ticketsAfter
// (EG-80, Round 3), as they arrive.
export interface DayRosterQuery {
  search?: unknown;
  status?: unknown;
  list?: unknown;
  limit?: unknown;
  guestsAfter?: unknown;
  ticketsAfter?: unknown;
}

export interface DayRoster {
  day: { id: string; label: string; date: Date; locationType: 'VENUE' | 'ONLINE'; location: string | null; address: string | null; onlineUrl: string | null };
  counts: DayRosterCounts;
  guests: DayRosterRow[];
  // The valid tickets that admit the day, this page's; [] for a free event.
  tickets: DayRosterTicketRow[];
  ticketCounts: { valid: number; arrived: number };
  // guestsNext and ticketsNext: what to send as guestsAfter and ticketsAfter
  // for the next page; null when there is none.
  paging: { limit: number; guestsNext: string | null; ticketsNext: string | null };
}

// Exactly one of the two. inviteToken is the invitation's own token — what a
// QR code on the invitation will carry — so scanning later is a second way
// to name the same guest, not a second endpoint.
export interface CheckInInput {
  guestId?: string;
  inviteToken?: string;
  // A ticket (ticket sales Round B), from the door list.
  ticketId?: string;
}

export interface CheckInResult {
  // false when the guest was already checked in for this day (see the
  // service: a repeat check-in is idempotent, not an error).
  created: boolean;
  // The guest's row; null for a ticket.
  guest: DayRosterRow | null;
  // The ticket's row; null for a guest.
  ticket: DayRosterTicketRow | null;
}

export interface UndoTicketCheckInResult {
  removed: boolean;
  ticket: DayRosterTicketRow | null;
}

export interface UndoCheckInResult {
  // false when there was nothing to undo.
  removed: boolean;
  guest: DayRosterRow | null;
}
