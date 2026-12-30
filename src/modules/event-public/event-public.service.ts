import { eventRepository } from '../event/event.repository.js';
import { resolveEffectiveStatus } from '../event/event-status.util.js';
import { inviteDispatchService } from '../invite/invite-dispatch.service.js';
import { checkInPassService } from '../check-in-pass/check-in-pass.service.js';
import { resolveGuestLimit } from '../subscription-tier-config/guest-tier-enforcement.util.js';
import {
  normalizeEmail,
  isValidEmail,
  normalizePhoneToE164,
  resolvePhoneCountry,
  CONTACT_ERROR_CODES,
  GUEST_EMAIL_REQUIRED_MESSAGE,
  isGuestEmailUniqueViolation,
} from '../guest/guest-validation.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { eventPublicRepository, type RegistrationSeats } from './event-public.repository.js';
import {
  assertAnswersValid,
  assertAnswersKnown,
  isValidRsvpResponseShape,
  answerableFields,
  type RsvpAnswer,
} from '../rsvp/rsvp-answers.util.js';
import { toDayVenueView } from '../event-day/event-day-venue.util.js';
import { guestDocumentService } from '../guest-document/guest-document.service.js';
import { createShortCache } from '../../shared/utils/short-cache.util.js';
import { resolveDocumentLimits } from '../guest-document/guest-document-allowance.util.js';
import { buildPublicTicketSales, loadPublicSales, publicEventCacheMs, type PublicTicketSales } from '../ticket-sales/ticket-public-view.js';
import {
  REGISTRATION_ERROR_CODES,
  resolveRegistrationState,
  assertRegistrationOpen,
  assertPartyFits,
  isEmailInAllowedDomains,
  emailDomainRefusal,
  type RegistrationRulesEvent,
} from './registration-rules.util.js';
import {
  type RegisterGuestDto,
  type PublicEventView,
  type RegistrationResult,
  type RegistrationState,
} from './event-public.types.js';

// Fully public/unauthenticated surface — a registrant holds nothing but
// the event's shareToken, never platform credentials. Same audience and
// same rule as rsvp.service.ts's own header comment: every message here
// is written for a reader with no account and no context, and never
// leaks tenant names, internal ids, guest counts, plan language, or
// anything about other guests.
//
// A registrant's personal link (their invite token) is only ever EMAILED,
// never returned: a response carrying it would let anyone register — or
// "register again" — as someone else's address and walk into their
// invitation, and would make the organiser's email-domain restriction
// mean nothing.

type ShareTokenEvent = NonNullable<Awaited<ReturnType<typeof eventRepository.findByShareToken>>>;

const INVALID_LINK_MESSAGE = "This registration link isn't valid. Check the link, or ask the organiser for a new one.";
const MALFORMED_MESSAGE = 'Something went wrong with your registration. Please refresh the page and try again.';
const UNKNOWN_QUESTION_MESSAGE = "One of your answers isn't for this event's questions. Please refresh the page and try again.";
const MAX_NAME_LENGTH = 100;
const NO_SEATS: RegistrationSeats = { primaryGuests: 0, registeredSeats: 0, totalGuests: 0 };

// A PRIVATE event's link is as dead as an unknown one: its old share token
// must not keep showing the event to whoever still has the link.
const findPublicEvent = async (shareToken: string): Promise<ShareTokenEvent> => {
  const event = await eventRepository.findByShareToken(shareToken);
  if (!event || event.visibility !== 'PUBLIC') throw new HttpError(404, INVALID_LINK_MESSAGE);
  return event;
};

const rulesFor = (event: ShareTokenEvent): RegistrationRulesEvent => ({
  status: resolveEffectiveStatus(event),
  // While ticketing is off, an event is never treated as selling tickets.
  ticketing: isFeatureEnabled('ticketing') ? event.ticketing : 'FREE',
  rsvpDeadline: event.rsvpDeadline,
  registrationClosesAt: event.registrationClosesAt,
  registrationCap: event.registrationCap,
  eventDays: event.eventDays,
});

// Deliberate, hand-picked projection — exactly what the registration page
// shows (PublicEventView). Built as an explicit allowlist, never a spread
// of the Prisma row, so a column added to Event or EventDay later can't
// start leaking by itself (STEERING "Guest-facing responses").
const toPublicView = (
  event: ShareTokenEvent,
  state: RegistrationState,
  maxDocumentBytes: number | null,
  ticketSales: PublicTicketSales | null
): PublicEventView => ({
  name: event.name,
  hostName: event.hostName,
  description: event.description,
  coverImageUrl: event.coverImageUrl,
  // Live days, earliest first (eventRepository.findByShareToken).
  // An online day reads "Online" with no address. Its link is never here:
  // only people invited or registered see it (event-day-venue.util.ts).
  days: event.eventDays.map((d) => {
    const venue = toDayVenueView(d);
    return {
      id: d.id,
      label: d.label,
      date: d.date,
      startTime: d.startTime,
      endTime: d.endTime,
      locationType: venue.locationType,
      location: venue.location,
      address: venue.address,
      openForRegistration: d.openForRegistration,
    };
  }),
  // Live questions in order (findByShareToken), the RSVP form's projection.
  // DOCUMENT questions only while documentFields is on (answerableFields).
  rsvpFields: answerableFields(event.rsvpFields).map((f) => ({
    id: f.id,
    label: f.label,
    description: f.description,
    fieldType: f.fieldType,
    isRequired: f.isRequired,
    options: f.options,
  })),
  registration: {
    isOpen: state.isOpen,
    reason: state.reason,
    code: state.code,
    message: state.message,
    closesAt: state.closesAt,
    plusOnesAllowed: event.registrationPlusOnesAllowed,
    allowedEmailDomains: event.registrationEmailDomains,
  },
  maxDocumentBytes,
  // An event selling tickets: its visible ticket types (ticket-public-view.ts),
  // in place of free registration. null otherwise.
  ticketSales,
});

// ─────────────────────────────────────────
//  THE REGISTRATION FORM, checked
//
//  Every field arrives from an unauthenticated POST body. A wrong TYPE is
//  a tampered or broken request (400, one generic message); a blank or
//  unacceptable VALUE is something the registrant can fix (422, saying
//  what to fix). Emails are normalised before every check that follows.
// ─────────────────────────────────────────
interface ParsedRegistration {
  firstName: string;
  surname: string | null;
  email: string;
  phoneNumber: string | null;
  dayIds: string[] | null;
  plusOneNames: string[];
  answers: RsvpAnswer[];
}

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

const optionalText = (value: unknown): string | null => {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') throw new HttpError(400, MALFORMED_MESSAGE);
  return value.trim();
};

const assertNameLength = (name: string, what: string, code: string): void => {
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(422, `${what} can be at most ${MAX_NAME_LENGTH} characters.`, code);
  }
};

// normalizePhoneToE164's 400s carry the contact codes; a registrant typing
// a wrong number is a value to fix (422), as at RSVP.
const parsePhone = (value: unknown, country: unknown): string | null => {
  const raw = optionalText(value);
  if (raw === null) return null;
  try {
    return normalizePhoneToE164(raw, resolvePhoneCountry(country));
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 400) throw new HttpError(422, err.message, err.code);
    throw err;
  }
};

const parseRegistration = (data: RegisterGuestDto): ParsedRegistration => {
  if (typeof data !== 'object' || data === null) throw new HttpError(400, MALFORMED_MESSAGE);

  const firstName = optionalText(data.firstName);
  if (firstName === null) {
    throw new HttpError(422, 'Please tell us your name to register.', REGISTRATION_ERROR_CODES.FIRST_NAME_REQUIRED);
  }
  assertNameLength(firstName, 'Your first name', REGISTRATION_ERROR_CODES.FIRST_NAME_TOO_LONG);
  const surname = optionalText(data.surname);
  if (surname !== null) assertNameLength(surname, 'Your surname', REGISTRATION_ERROR_CODES.SURNAME_TOO_LONG);

  // Required whatever the sms flag says: the personal link is emailed.
  const rawEmail = optionalText(data.email);
  if (rawEmail === null) {
    throw new HttpError(
      422,
      isFeatureEnabled('sms') ? 'Enter your email address: your personal link is sent there.' : GUEST_EMAIL_REQUIRED_MESSAGE,
      CONTACT_ERROR_CODES.EMAIL_REQUIRED
    );
  }
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    throw new HttpError(422, `'${rawEmail}' is not a valid email address`, REGISTRATION_ERROR_CODES.EMAIL_INVALID);
  }

  const phoneNumber = parsePhone(data.phoneNumber, data.phoneCountry);

  let dayIds: string[] | null = null;
  if (data.dayIds !== undefined && data.dayIds !== null) {
    if (!Array.isArray(data.dayIds) || !data.dayIds.every((id) => typeof id === 'string' && id.length > 0)) {
      throw new HttpError(400, MALFORMED_MESSAGE);
    }
    if (data.dayIds.length === 0) {
      throw new HttpError(422, 'Choose at least one day you’ll attend.', REGISTRATION_ERROR_CODES.NO_DAYS_CHOSEN);
    }
    dayIds = [...new Set(data.dayIds as string[])];
  }

  let plusOneNames: string[] = [];
  if (data.plusOneNames !== undefined && data.plusOneNames !== null) {
    if (!Array.isArray(data.plusOneNames) || !data.plusOneNames.every((n) => typeof n === 'string')) {
      throw new HttpError(400, MALFORMED_MESSAGE);
    }
    plusOneNames = (data.plusOneNames as string[]).map((n) => n.trim());
    if (plusOneNames.some((n) => n.length === 0)) {
      throw new HttpError(422, "Please give each plus-one's name.", REGISTRATION_ERROR_CODES.PLUS_ONE_NAME_REQUIRED);
    }
    plusOneNames.forEach((n) => assertNameLength(n, "A plus-one's name", REGISTRATION_ERROR_CODES.PLUS_ONE_NAME_TOO_LONG));
  }

  // RSVP submit's shape exactly; what they answer is checked against the
  // event's questions once it is loaded.
  let answers: RsvpAnswer[] = [];
  if (data.rsvpResponses !== undefined && data.rsvpResponses !== null) {
    if (!Array.isArray(data.rsvpResponses) || !data.rsvpResponses.every(isValidRsvpResponseShape)) {
      throw new HttpError(400, MALFORMED_MESSAGE);
    }
    answers = data.rsvpResponses;
  }

  return { firstName, surname, email, phoneNumber, dayIds, plusOneNames, answers };
};

// ─────────────────────────────────────────
//  THE ANSWER
//
//  One answer, whether the email was new or already a guest: the same
//  status (201), outcome and message, byte for byte. A different answer
//  for an address already on the list would let anyone with the link test
//  addresses against the guest list. Only the email differs, and only
//  its owner reads it: a new registrant gets "You're registered", someone
//  already registered gets their link again.
// ─────────────────────────────────────────
const REGISTERED_MESSAGE = 'Check your email for your e-velope.';
const SEND_FAILED_MESSAGE =
  "We couldn't send your email just now. Register again with the same email address in a few minutes and we'll send it.";

// The email was skipped because the organisation is out of email credits
// (Ticket 14, Round 5, decision 11): the registration stands and this page
// is their confirmation. Guest-facing, so nothing about plans or credits,
// and no "register again": that wouldn't send it either.
export const REGISTERED_NO_EMAIL_MESSAGE =
  "You're registered. We couldn't email your e-velope this time, so the organiser will send it to you.";

export const PENDING_APPROVAL_MESSAGE = "You'll get an email once the organiser approves your registration.";

// With auto-approve off (Event.registrationAutoApprove) every registration,
// new or repeat, gets the one pending answer whatever was or wasn't sent:
// the outcome follows the event's setting, never the person.
// What happened to the email: sent, failed (try again), or skipped for want
// of the organisation's email credits.
type EmailOutcome = 'SENT' | 'FAILED' | 'NO_CREDITS';
const emailOutcome = (result: { ok: boolean; skipped?: 'NO_CREDITS' }): EmailOutcome =>
  result.ok ? 'SENT' : result.skipped === 'NO_CREDITS' ? 'NO_CREDITS' : 'FAILED';

const registrationAnswer = (event: { registrationAutoApprove: boolean }, email: EmailOutcome): RegistrationResult =>
  event.registrationAutoApprove
    ? {
        outcome: 'REGISTERED',
        emailSent: email === 'SENT',
        message: email === 'SENT' ? REGISTERED_MESSAGE : email === 'NO_CREDITS' ? REGISTERED_NO_EMAIL_MESSAGE : SEND_FAILED_MESSAGE,
      }
    : { outcome: 'PENDING_APPROVAL', emailSent: false, message: PENDING_APPROVAL_MESSAGE };

// Someone already on this event's guest list registering with the same
// email: no second guest. Their own link is emailed to that address again
// (only its owner can read it). Returns what happened to the email.
const resendExistingInvitation = async (
  event: ShareTokenEvent,
  guest: { id: string; selfRegisteredAt: Date | null; pendingApproval: boolean },
  email: string
): Promise<EmailOutcome> => {
  // Still awaiting the organiser's approval (even if auto-approve has since
  // been switched on): they have no link yet, and registering again must
  // not be a way round the approval. Nothing is sent; the answer is still
  // the one a new registration would get.
  if (guest.pendingApproval) return 'SENT';

  const invite = await eventPublicRepository.findLatestInviteForGuest(guest.id);
  // Every invite of theirs was archived by the organiser: that's the
  // organiser's decision to undo, not this page's. Nothing is sent, and
  // the answer is still the ordinary one (STEERING "Public events and
  // self-registration").
  if (!invite) return 'SENT';

  const attending = invite.attendances.map((a) => a.eventDay);
  const days = attending.length > 0 ? attending : invite.inviteEventDay.map((d) => d.eventDay);
  const result = await inviteDispatchService.sendRegistrationEmail(
    event,
    invite,
    email,
    days,
    guest.selfRegisteredAt ? 'REGISTRATION_RESEND' : 'INVITE'
  );
  return emailOutcome(result);
};

// The page but for its stock and the clock (EG-80, Round 3): a crowd's views
// share one load every PUBLIC_EVENT_CACHE_MS. An organiser's change shows
// within those 5 seconds. An unknown link is a refusal, never kept.
const loadPage = async (shareToken: string) => {
  const event = await findPublicEvent(shareToken);
  const { ticketing, status } = rulesFor(event);
  // Selling tickets: there is no free registration to count seats for
  // (resolveRegistrationState answers before it looks at them).
  const paid = ticketing === 'PAID';
  const [seats, limit, maxDocumentBytes, sales] = await Promise.all([
    paid ? NO_SEATS : eventPublicRepository.countSeats(event.id),
    paid ? null : resolveGuestLimit(event).then((r) => r.limit),
    isFeatureEnabled('documentFields') ? resolveDocumentLimits(event).then((l) => l.maxBytesPerDocument) : null,
    paid && status !== 'CANCELLED' ? loadPublicSales(event) : null,
  ]);
  return { event, seats, limit, maxDocumentBytes, sales };
};
const pages = createShortCache<Awaited<ReturnType<typeof loadPage>>>(publicEventCacheMs);

export const eventPublicService = {
  // Public, unauthenticated read — resolved purely from the shareToken.
  // A closed, full or cancelled event still shows (name, cover, days) with
  // the reason registration isn't open, rather than a bare error. An
  // unknown, revoked or private-event token is the one 404.
  viewByShareToken: async (shareToken: string): Promise<PublicEventView> => {
    const { event, seats, limit, maxDocumentBytes, sales } = await pages.get(shareToken, () => loadPage(shareToken));
    const ticketSales = sales ? await buildPublicTicketSales(event, sales) : null;
    return toPublicView(event, resolveRegistrationState(rulesFor(event), seats, limit), maxDocumentBytes, ticketSales);
  },

  // Creates the guest and their accepted invite (their days, their
  // plus-ones) and emails them their personal link, so they can change
  // their answer later like any guest.
  //
  // Every check runs in the same order whether or not the email is
  // already a guest, and an existing guest gets exactly the answer a new
  // registration with the same request would: the success, or the same
  // refusal. Nothing a registrant can see depends on whether the address
  // is on the list (registrationAnswer above).
  register: async (shareToken: string, data: RegisterGuestDto): Promise<RegistrationResult> => {
    const input = parseRegistration(data);
    const event = await findPublicEvent(shareToken);
    const rules = rulesFor(event);

    // Cancelled, over, or not yet open: nothing to register for, and no
    // link worth re-sending either. Selling tickets: no free registration at
    // all (409 REGISTRATION_TICKETS_ONLY), before anything is read or sent.
    if (rules.status !== 'PUBLISHED' || rules.ticketing === 'PAID') {
      assertRegistrationOpen(resolveRegistrationState(rules, NO_SEATS, null));
    }

    if (!isEmailInAllowedDomains(input.email, event.registrationEmailDomains)) {
      throw emailDomainRefusal(event.registrationEmailDomains);
    }

    const openDayIds = event.eventDays.filter((d) => d.openForRegistration).map((d) => d.id);
    const attendingDayIds = input.dayIds ?? openDayIds;
    if (attendingDayIds.some((id) => !openDayIds.includes(id))) {
      throw new HttpError(
        422,
        "One of the days you chose isn't open for registration. Please refresh the page and choose again.",
        REGISTRATION_ERROR_CODES.DAY_NOT_OPEN
      );
    }

    const allowance = event.registrationPlusOnesAllowed;
    if (input.plusOneNames.length > allowance) {
      throw new HttpError(
        422,
        allowance === 0
          ? "Plus-ones can't be added when registering for this event."
          : `You can bring up to ${allowance} plus-one${allowance === 1 ? '' : 's'}. Please remove some and try again.`,
        REGISTRATION_ERROR_CODES.TOO_MANY_PLUS_ONES
      );
    }

    // The event's questions, refused exactly as at RSVP (same messages and
    // codes; a registrant is attending, so required ones must be answered).
    // As stored: a PHONE answer in international form.
    const answers = assertAnswersValid(event.rsvpFields, input.answers, true);
    assertAnswersKnown(event.rsvpFields, answers, UNKNOWN_QUESTION_MESSAGE);
    // A DOCUMENT answer names an unclaimed upload made on this page for that
    // question (guest-document.service.ts). Checked before the lock and the
    // same way whether or not the email is already a guest; attached only
    // when a registrant is created (a repeat registration stores no second
    // answers, so its upload is left for the sweep).
    const documents = isFeatureEnabled('documentFields')
      ? await guestDocumentService.checkReferences(undefined, event.id, event.rsvpFields, answers, { inviteId: null })
      : { referenced: [], toAttach: [] };

    const { limit } = await resolveGuestLimit(event);

    // Counted and written under the event's row lock, so two registrations
    // can't both take the last seat or both create the same email.
    const outcome = await eventPublicRepository.withEventRegistrationLock(event.id, async (tx) => {
      const existing = await eventPublicRepository.findGuestByEmail(event.id, input.email, tx);
      const seats = await eventPublicRepository.countSeats(event.id, tx);

      // What a new registration gets here: closed (the closing date, no
      // open day), full, or no room for this party.
      let refusal: HttpError | null = null;
      try {
        assertRegistrationOpen(resolveRegistrationState(rules, seats, limit));
        assertPartyFits(event, seats, limit, 1 + input.plusOneNames.length);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        refusal = err;
      }

      if (existing) return { existing, refusal } as const;
      if (refusal) throw refusal;

      // A phone is saved as given, even if another guest on the event has
      // the same one: guests may share a phone (guest-validation.util.ts).
      const registrant = await eventPublicRepository.createRegistrant(
        tx,
        event.id,
        {
          firstName: input.firstName,
          surname: input.surname,
          email: input.email,
          phoneNumber: input.phoneNumber,
          plusOnesAllowed: allowance,
          invitedDayIds: openDayIds,
          attendingDayIds,
          plusOneNames: input.plusOneNames,
          answers,
          // Auto-approve off: saved (holding its seats) but awaiting the
          // organiser, and nothing is emailed (registration-approval.service.ts).
          pendingApproval: !event.registrationAutoApprove,
        },
        new Date()
      );
      // In the same transaction: a file the sweep (or a racing
      // registration) took first refuses this registration whole.
      await guestDocumentService.attach(tx, documents.toAttach, registrant.invite.id, new Date());
      return { registrant } as const;
    }).catch((err: unknown) => {
      // The unique index on a live guest's email: an organiser (who takes no
      // registration lock) added this address a moment ago.
      if (isGuestEmailUniqueViolation(err)) return null;
      throw err;
    });

    // That address is on the list now, so this gets an answer that's the
    // same either way, the "couldn't send" one; registering again re-sends
    // their link. (With auto-approve off, the pending answer.)
    if (!outcome) return registrationAnswer(event, 'FAILED');

    // Already a guest: they're sent their own link whatever the answer
    // (a closing date or a full cap still re-sends it), unless they are
    // still awaiting approval, and get the answer a new registration
    // would. Nothing about them changes.
    if ('existing' in outcome) {
      const sent = await resendExistingInvitation(event, outcome.existing, input.email);
      if (outcome.refusal) throw outcome.refusal;
      return registrationAnswer(event, sent);
    }

    // Awaiting approval: nothing about the event is sent until the
    // organiser approves (registration-approval.service.ts sends this same
    // email then).
    if (!event.registrationAutoApprove) return registrationAnswer(event, 'FAILED');

    // Accepted on registering: their door codes (check-in-pass.service.ts).
    await checkInPassService.syncPartyQuietly(outcome.registrant.guestId);

    // After the commit: a failed send leaves a real registration, and
    // registering again with the same email re-sends it.
    const days = event.eventDays.filter((d) => attendingDayIds.includes(d.id));
    const result = await inviteDispatchService.sendRegistrationEmail(event, outcome.registrant.invite, input.email, days, 'REGISTRATION');
    return registrationAnswer(event, emailOutcome(result));
  },
};
