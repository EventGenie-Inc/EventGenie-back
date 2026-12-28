// ─────────────────────────────────────────
//  SOUTH AFRICAN DATES (Ticket 22, Round 3)
//
//  Billing documents and their emails (quotes, invoices, receipts, the
//  grace reminders) date MOMENTS (a payment, the end of a paid month, a
//  valid-until) in South African time, UTC+2 all year (no daylight saving),
//  the calendar MashWare bills in: a month paid at 01:00 on 1 March SAST is
//  dated 1 March, not 28 February. Guest-facing dates an organiser picked
//  stay in guest-date.util.ts (UTC, the floating-date anchor).
// ─────────────────────────────────────────

const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const shifted = (date: Date): Date => new Date(date.getTime() + SAST_OFFSET_MS);

// "25 December 2026"
export const formatSastDate = (date: Date): string =>
  shifted(date).toLocaleDateString('en-ZA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

// "25 December 2026, 14:30"
export const formatSastDateTime = (date: Date): string => {
  const d = shifted(date);
  return `${formatSastDate(date)}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

// 'YYYY-MM-DD' read as that South African day: its last millisecond
// (23:59:59.999 SAST, 21:59:59.999Z).
export const endOfSastDay = (ymd: string): Date => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + DAY_MS - 1 - SAST_OFFSET_MS);

// A moment as the South African wall clock, a literal UTC clock: comparable
// with the times organisers enter (STEERING "Dates").
export const sastWallClock = (date: Date): Date => shifted(date);

// The South African day a moment is in, 'YYYY-MM-DD': 22:00Z on 25 December
// is already '2026-12-26'.
export const sastDay = (date: Date): string => shifted(date).toISOString().slice(0, 10);
