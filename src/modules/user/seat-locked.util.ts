import { HttpError } from '../../shared/errors/http-error.js';

// ─────────────────────────────────────────
//  A team member locked out by a drop in their organisation's seat limit
//  (Ticket 14, Round 4; seat-lockout.service.ts). Kept apart from the
//  lockout service so the sign-in checks (auth.middleware.ts,
//  auth.service.ts) import only this.
//
//  Refused with 403 SEAT_LOCKED and this message at every sign-in step
//  (password + code, trusted device, session refresh) and on every request.
//  A suspended member gets the suspension refusal instead (checked first).
// ─────────────────────────────────────────

export const SEAT_LOCKED = 'SEAT_LOCKED';
export const SEAT_LOCKED_MESSAGE =
  "Your account is paused because your organisation's plan changed. Ask your account admin to reinstate you.";
export const seatLockedError = (): HttpError => new HttpError(403, SEAT_LOCKED_MESSAGE, SEAT_LOCKED);

export const isSeatLocked = (user: { lockedAt: Date | null }): boolean => user.lockedAt !== null;
