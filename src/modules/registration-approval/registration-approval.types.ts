import { type rsvpResponseService } from '../rsvp-response/rsvp-response.service.js';
import { type CapacityWarning } from '../event-day/day-capacity.util.js';

// The answers exactly as the guest details get them (GET
// /api/invites/:inviteId/rsvp-responses): each row with its `rsvpField`, a
// MULTI_SELECT answer's `value` as its list of options, and `document`, a
// DOCUMENT answer's kept file ({ id, fileName, contentType, sizeBytes,
// uploadedAt }) or null. Never a link: the organiser asks GET
// /api/events/:eventId/documents/:documentId/link for one.
export type PendingRegistrationAnswers = Awaited<ReturnType<typeof rsvpResponseService.getAll>>;

// GET /api/events/:eventId/registrations/pending: one per registrant
// awaiting approval (their plus-ones listed under them), oldest first.
export interface PendingRegistration {
  guestId: string;
  // Their invite, for the guest details' own reads; null only if an
  // organiser archived the invite alone.
  inviteId: string | null;
  firstName: string | null;
  surname: string | null;
  email: string | null;
  phoneNumber: string | null;
  registeredAt: Date | null;
  plusOnes: { guestId: string; firstName: string | null; surname: string | null }[];
  // The live days they said they'll attend, earliest first.
  attendingDays: { id: string; label: string; date: Date }[];
  answers: PendingRegistrationAnswers;
}

export interface PendingRegistrationList {
  registrations: PendingRegistration[];
}

// POST .../registrations/:guestId/approve and .../decline.
export interface RegistrationDecision {
  guestId: string;
  decision: 'APPROVED' | 'DECLINED';
  // Approve: the invitation email; decline: the "wasn't accepted" email.
  // false = it couldn't be sent; the decision stands either way.
  emailSent: boolean;
}

// POST .../approve: the decision, plus each of the registrant's days now
// over its venue capacity (day-capacity.util.ts), for the organiser to see
// as they approve. Empty when none is. Approval is never refused for it.
export interface RegistrationApproval extends RegistrationDecision {
  capacityWarnings: CapacityWarning[];
  // Ticket 14, Round 5: set when the invitation email wasn't sent because
  // the organisation is out of email credits (emailSent is false). The
  // approval stands; resending once there are credits sends it.
  emailSkipped?: 'NO_CREDITS';
}
