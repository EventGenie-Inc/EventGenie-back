import { type EventDayLocationType } from '@prisma/client';
import { type DesignKind } from '../invitation-design/design-kinds.js';
import { ONLINE_VENUE_LABEL } from '../event-day/event-day-venue.util.js';
import { SMS_SINGLE_PART_LIMIT, gsmLength, toGsmText, truncateGsm } from '../../shared/messaging/sms-segments.util.js';
import { renderEmail, type EmailBlock } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName, sanitizeHeaderText } from '../../shared/messaging/email-address.util.js';
import { inviteSenderAddress, type InlineImage, type OutgoingEmail, type OutgoingEmailWithImages } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { QR_DISPLAY_WIDTH } from '../../shared/utils/qr-code.util.js';
import { cardSize, cloudinaryJpegUrl } from '../invitation-design/design-card-image.util.js';
import { formatGuestDate, formatGuestDateShort, formatGuestTime } from '../../shared/utils/guest-date.util.js';

// Domain-aware content builders — this is where "invite"/"event"/"RSVP
// link" concepts live, as opposed to the domain-ignorant engines.
//
// ESCAPING — the email builders below hand renderEmail (email-layout.ts)
// plain text only: the event name, host name, each day's label, venue and
// address, the design's alt text. renderEmail escapes every one of them,
// and every URL, on the way into the HTML. Nothing here builds markup, so
// there is nothing here to forget to escape. Organiser text that reaches a
// HEADER (the From name, the subject) goes through email-address.util.ts
// instead, which strips line breaks and control characters.
//
// rsvpLink is server-built from FRONTEND_BASE_URL (env config) and a
// crypto.randomBytes(32) hex token (invite.repository.ts), never user input.
export const buildInviteRsvpLink = (token: string): string => frontendUrl(`/rsvp?token=${token}`);

// ─────────────────────────────────────────
//  WHEN AND WHERE — per guest, from THEIR invited days
//
//  The venue belongs to each event day, and a guest may be invited to a
//  subset of an event's days, so the "when and where" of an invitation or
//  reminder is built per guest from their own days (invite-dispatch.service.ts
//  passes them in, archived days already excluded, earliest first):
//    - each invited day → its date and time, its venue name, its address;
//      headed by the day's label when there are several
//    - none (defensive: every invite is created with at least one day, but
//      its only day could since have been archived) → the event's earliest
//      date, if there is one, and no venue rather than a wrong one.
// ─────────────────────────────────────────
export interface InviteDayLine {
  label: string;
  date: Date;
  startTime?: Date | null;
  endTime?: Date | null;
  location: string | null;
  address: string | null;
  // An online day (event-day-venue.util.ts): "Online" and its link instead
  // of a venue and address. Left out (an older caller) reads as a venue.
  locationType?: EventDayLocationType | null;
  onlineUrl?: string | null;
}

// Where a day happens, as email lines: its venue and address, or "Online"
// and its link. Every email that carries day lines goes to someone invited
// or registered, so the link may be shown.
const whereLines = (day: InviteDayLine): (string | null | undefined)[] =>
  day.locationType === 'ONLINE'
    ? [ONLINE_VENUE_LABEL, day.onlineUrl?.trim()]
    : [day.location?.trim(), day.address?.trim()];

const whenText = (day: InviteDayLine): string => {
  const start = day.startTime ? formatGuestTime(day.startTime) : null;
  const end = day.endTime ? formatGuestTime(day.endTime) : null;
  const time = start && end ? `${start} to ${end}` : start;
  return time ? `${formatGuestDate(day.date)} · ${time}` : formatGuestDate(day.date);
};

const dayGroups = (days: InviteDayLine[], fallbackDateLabel: string | null) => {
  if (days.length === 0) {
    return fallbackDateLabel ? [{ heading: null, lines: [fallbackDateLabel] }] : [];
  }
  return days.map((day) => ({
    heading: days.length > 1 ? day.label.trim() : null,
    lines: [whenText(day), ...whereLines(day)].filter((l): l is string => !!l),
  }));
};

// ─────────────────────────────────────────
//  THE INVITATION DESIGN IN THE EMAIL
//
//  An UPLOAD design's image or a CANVAS design's rendered card, in the same
//  place, linking to the guest's own invitation (the button's link). Never
//  SVG, and never f_auto: email image proxies (Gmail's especially) fetch
//  with their own Accept header and get a format the reader may not show.
//  Both are shown 600px wide (the column), and neither is ever enlarged.
//    UPLOAD  the stored imageUrl, a Cloudinary delivery URL already checked
//            by invitation-design-validation.util.ts, rewritten to an
//            explicit JPEG at most 1200px wide (2x for the 600px column),
//            never upscaled (c_limit). A URL not in the expected shape is
//            left out.
//    CANVAS  the rendered card (pngStoredFileId), built from its public id
//            in this account's cloud: a JPEG at its real width, 1080px
//            (c_limit at 1080: never enlarged), automatic quality. A
//            missing card (cardPublicId null: no file, or one no longer
//            ATTACHED) means no image, as with no design;
//            invite-dispatch.service.ts logs it.
// ─────────────────────────────────────────
export interface InviteEmailDesign {
  kind: DesignKind;
  imageUrl: string | null;
  width: number | null;
  height: number | null;
  altText: string | null;
  // CANVAS only: the rendered card's Cloudinary public id (null when the
  // card is missing) and the design's format, for the card's proportions.
  cardPublicId?: string | null;
  format?: string | null;
}

export const EMAIL_DESIGN_TRANSFORM = 'f_jpg,w_1200,c_limit';
export const EMAIL_CARD_TRANSFORM = 'f_jpg,q_auto,w_1080,c_limit';

const CLOUDINARY_IMAGE_UPLOAD = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.+)$/;

export const emailDesignImageUrl = (imageUrl: string): string | null => {
  const match = CLOUDINARY_IMAGE_UPLOAD.exec(imageUrl);
  return match ? `${match[1]}${EMAIL_DESIGN_TRANSFORM}/${match[2]}` : null;
};

export const emailCardImageUrl = (cardPublicId: string): string | null => cloudinaryJpegUrl(cardPublicId, EMAIL_CARD_TRANSFORM);

const designAlt = (design: InviteEmailDesign, eventName: string): string => design.altText?.trim() || `Invitation to ${eventName}`;

const designBlock = (design: InviteEmailDesign | null, eventName: string, href: string): EmailBlock[] => {
  if (design?.kind === 'UPLOAD' && design.imageUrl) {
    const src = emailDesignImageUrl(design.imageUrl);
    return src ? [{ kind: 'image', src, alt: designAlt(design, eventName), width: design.width, height: design.height, href }] : [];
  }
  if (design?.kind === 'CANVAS' && design.cardPublicId) {
    const src = emailCardImageUrl(design.cardPublicId);
    const size = cardSize(design.format);
    return src ? [{ kind: 'image', src, alt: designAlt(design, eventName), width: size?.width ?? null, height: size?.height ?? null, href }] : [];
  }
  return [];
};

// ─────────────────────────────────────────
//  INVITATIONS AND REMINDERS
//
//  The guest should feel they got an e-velope: the seal, "You've received
//  an e-velope", the event name, their days, and one button. A reminder is
//  the same email, gentler, with the reply deadline when there is one.
//  Never "RSVP" in a subject line.
//
//  From:     "<host name> via e-velope" <RESEND_INVITE_EMAIL>
//  Reply-To: the organiser who created the event, so a reply reaches a person
// ─────────────────────────────────────────
export interface InviteEmailInput {
  eventName: string;
  // Event.hostName; the event name stands in when there is none.
  hostName: string | null;
  days: InviteDayLine[];
  fallbackDateLabel: string | null;
  rsvpDeadline: Date | null;
  rsvpLink: string;
  // rsvpLink as a QR code (invite-qr.util.ts's inviteQrImage), sent inline
  // under the button. Required: every guest email carries it.
  rsvpQr: InlineImage;
  design: InviteEmailDesign | null;
  organiserEmail: string | null;
}

export type BuiltEmail = Omit<OutgoingEmail, 'to'>;
// A guest email with its QR code: sent through sendEmail or the
// email-send worker's sendEmailAttempt, never a batch (email.engine.ts).
export type BuiltGuestEmail = Omit<OutgoingEmailWithImages, 'to'>;

export const INVITE_QR_CAPTION = 'Opened this on a computer? Scan to take your invitation with you.';
export const INVITE_QR_ALT = 'QR code that opens your e-velope on your phone';

// Who a guest email is from: the host, else the event name.
type SenderSource = Pick<InviteEmailInput, 'eventName' | 'hostName'>;

const senderFor = (input: SenderSource): string =>
  sanitizeDisplayName(input.hostName?.trim() || input.eventName);

export const buildInviteFromHeader = (input: SenderSource): string =>
  formatFromHeader(`${senderFor(input)} via e-velope`, inviteSenderAddress());

const preheaderFor = (input: InviteEmailInput): string => {
  const first = input.days[0];
  const parts = first
    ? [input.eventName, formatGuestDate(first.date), first.locationType === 'ONLINE' ? ONLINE_VENUE_LABEL : first.location?.trim()]
    : [input.eventName, input.fallbackDateLabel];
  return parts.filter((p): p is string => !!p).join(' · ');
};

const hostLine = (input: SenderSource): EmailBlock[] =>
  input.hostName?.trim() ? [{ kind: 'paragraph', text: `From ${input.hostName.trim()}`, muted: true }] : [];

const guestReason = (input: SenderSource): string =>
  `You received this because ${senderFor(input)} added you to their guest list.`;

const registrantReason = (input: SenderSource): string =>
  `You received this because you registered for ${sanitizeHeaderText(input.eventName)} on e-velope.`;

const buildGuestEmail = (
  input: InviteEmailInput,
  subject: string,
  eyebrow: string,
  extra: EmailBlock[],
  reason: string = guestReason(input)
): BuiltGuestEmail => {
  const blocks: EmailBlock[] = [
    { kind: 'seal' },
    { kind: 'eyebrow', text: eyebrow },
    { kind: 'title', text: input.eventName },
    ...hostLine(input),
    ...designBlock(input.design, input.eventName, input.rsvpLink),
    ...extra,
    { kind: 'details', groups: dayGroups(input.days, input.fallbackDateLabel) },
    { kind: 'button', label: 'Open your e-velope', href: input.rsvpLink },
    // Under the button, for the guest who opened this on a work laptop.
    { kind: 'qr', contentId: input.rsvpQr.contentId, alt: INVITE_QR_ALT, caption: INVITE_QR_CAPTION, size: QR_DISPLAY_WIDTH },
  ];
  const { html, text } = renderEmail({ subject, preheader: preheaderFor(input), blocks, reason });
  return {
    from: buildInviteFromHeader(input),
    ...(input.organiserEmail ? { replyTo: input.organiserEmail } : {}),
    subject,
    html,
    text,
    inlineImages: [input.rsvpQr],
  };
};

export const buildInviteEmailSubject = (input: InviteEmailInput): string =>
  `You've received an e-velope from ${sanitizeHeaderText(senderFor(input))}`;

export const buildReminderEmailSubject = (input: InviteEmailInput): string =>
  `Your e-velope from ${sanitizeHeaderText(senderFor(input))} is waiting`;

export const buildInviteEmail = (input: InviteEmailInput): BuiltGuestEmail =>
  buildGuestEmail(input, buildInviteEmailSubject(input), "You've received an e-velope", []);

export const buildReminderEmail = (input: InviteEmailInput): BuiltGuestEmail =>
  buildGuestEmail(input, buildReminderEmailSubject(input), 'Your e-velope is still waiting for a reply', [
    {
      kind: 'paragraph',
      text: input.rsvpDeadline
        ? `Replies close on ${formatGuestDate(input.rsvpDeadline)}.`
        : 'Open it whenever you’re ready to let your host know whether you can make it.',
    },
  ]);

// ─────────────────────────────────────────
//  PUBLIC SELF-REGISTRATION
//
//  Sent when someone registers through a public event's link, and again
//  when the same email registers a second time (event-public.service.ts):
//  the same guest email as an invitation (seal, event, the days they said
//  they'll attend, one "Open your e-velope" button to their own invite),
//  so they can change their answer later like any guest. Same From and
//  Reply-To as an invitation; the footer says they registered themselves.
// ─────────────────────────────────────────
export const buildRegistrationEmailSubject = (input: InviteEmailInput): string =>
  `You're registered for ${sanitizeHeaderText(input.eventName)}`;

export const buildRegistrationEmail = (input: InviteEmailInput): BuiltGuestEmail =>
  buildGuestEmail(
    input,
    buildRegistrationEmailSubject(input),
    "You're registered",
    [{ kind: 'paragraph', text: 'Open your e-velope any time to change your answer.' }],
    registrantReason(input)
  );

// The same email registering again (event-public.service.ts): their own
// link once more, said plainly as a re-send. The page answered exactly as
// it does for a new registration, so this email is the only place that
// says they were already registered, and only its owner reads it. Someone
// else may have typed their address, so it says nothing changed.
export const buildRegistrationResendEmailSubject = (input: InviteEmailInput): string =>
  `Your link for ${sanitizeHeaderText(input.eventName)}`;

export const buildRegistrationResendEmail = (input: InviteEmailInput): BuiltGuestEmail =>
  buildGuestEmail(
    input,
    buildRegistrationResendEmailSubject(input),
    "Here's your link again",
    [
      {
        kind: 'paragraph',
        text:
          "You're already registered, and your email address was entered on the registration page again, so here is your e-velope. " +
          'Open it any time to change your answer. If that wasn’t you, you can ignore this email: nothing has changed.',
      },
    ],
    registrantReason(input)
  );

// ─────────────────────────────────────────
//  REGISTRATION NOT ACCEPTED
//
//  Sent once, when an organiser declines a registration that was awaiting
//  their approval (registration-approval.service.ts). The registrant was
//  never approved, so it carries nothing about the event beyond its name
//  (which the registration page already showed): no dates, no venue or
//  online link, no design, no button. Reply-To is the organiser, as on
//  every guest email.
// ─────────────────────────────────────────
export const buildRegistrationDeclinedEmailSubject = (eventName: string): string =>
  `Your registration for ${sanitizeHeaderText(eventName)}`;

export const buildRegistrationDeclinedEmail = (input: Omit<GuestMessageInput, 'selfRegistered'>): BuiltEmail =>
  guestMessageEmail(
    { ...input, selfRegistered: true },
    buildRegistrationDeclinedEmailSubject(input.eventName),
    `Your registration for ${input.eventName} wasn't accepted`,
    [
      { kind: 'eyebrow', text: 'Your registration' },
      { kind: 'title', text: input.eventName },
      ...hostLine(input),
      {
        kind: 'paragraph',
        text: `Your registration for ${input.eventName} wasn’t accepted, so you won’t receive an e-velope for it.`,
      },
      {
        kind: 'paragraph',
        text: input.organiserEmail
          ? 'If you have a question, reply to this email.'
          : 'If you have a question, contact the organiser.',
        muted: true,
      },
    ]
  );

// ─────────────────────────────────────────
//  ANNOUNCEMENTS AND THE CANCELLATION EMAIL
//
//  Guest emails like an invitation: the same From ("<host> via e-velope")
//  and Reply-To (resolveReplyTo), the same layout. An announcement is the
//  organiser's subject as given and their body as plain text (the layout's
//  `message` block escapes it and keeps its line breaks), then the one
//  "Open your e-velope" button to that guest's own invitation. The
//  cancellation email has no seal and no button: there's nothing left to
//  reply to. It names the event and its dates, and the organiser's note
//  when there is one.
// ─────────────────────────────────────────
export interface GuestMessageInput {
  eventName: string;
  hostName: string | null;
  organiserEmail: string | null;
  // A guest who registered themselves gets the registration footer line.
  selfRegistered: boolean;
}

export interface AnnouncementEmailInput extends GuestMessageInput {
  subject: string;
  body: string;
  rsvpLink: string;
}

export interface CancellationEmailInput extends GuestMessageInput {
  // The event's live days, earliest first.
  days: InviteDayLine[];
  note: string | null;
}

const PREHEADER_LENGTH = 110;

const firstLine = (text: string): string => {
  const line = text.split(/\r\n?|\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > PREHEADER_LENGTH ? `${line.slice(0, PREHEADER_LENGTH - 1).trimEnd()}…` : line;
};

const guestMessageEmail = (input: GuestMessageInput, subject: string, preheader: string, blocks: EmailBlock[]): BuiltEmail => {
  const reason = input.selfRegistered ? registrantReason(input) : guestReason(input);
  const { html, text } = renderEmail({ subject, preheader, blocks, reason });
  return {
    from: buildInviteFromHeader(input),
    ...(input.organiserEmail ? { replyTo: input.organiserEmail } : {}),
    subject,
    html,
    text,
  };
};

export const buildAnnouncementEmail = (input: AnnouncementEmailInput): BuiltEmail => {
  const host = input.hostName?.trim();
  return guestMessageEmail(input, sanitizeHeaderText(input.subject), firstLine(input.body) || input.eventName, [
    { kind: 'seal' },
    { kind: 'eyebrow', text: host ? `A message from ${host}` : 'A message about your e-velope' },
    { kind: 'title', text: input.eventName },
    { kind: 'message', text: input.body },
    { kind: 'button', label: 'Open your e-velope', href: input.rsvpLink },
  ]);
};

export const buildCancellationEmailSubject = (eventName: string): string =>
  `${sanitizeHeaderText(eventName)} has been cancelled`;

export const buildCancellationEmail = (input: CancellationEmailInput): BuiltEmail => {
  const dates = input.days.map((day) => ({
    heading: input.days.length > 1 ? day.label.trim() : null,
    lines: [whenText(day)],
  }));
  const first = input.days[0];
  const note = input.note?.trim();
  return guestMessageEmail(
    input,
    buildCancellationEmailSubject(input.eventName),
    [`${input.eventName} has been cancelled`, first ? formatGuestDate(first.date) : null].filter(Boolean).join(' · '),
    [
      { kind: 'eyebrow', text: 'This event has been cancelled' },
      { kind: 'title', text: input.eventName },
      ...hostLine(input),
      ...(dates.length ? [{ kind: 'details' as const, groups: dates }] : []),
      ...(note
        ? [
            { kind: 'paragraph' as const, text: `A note from ${senderFor(input)}:`, muted: true },
            { kind: 'message' as const, text: note },
          ]
        : []),
      {
        kind: 'paragraph',
        text: input.organiserEmail
          ? 'There’s nothing you need to do. If you have a question, reply to this email.'
          : 'There’s nothing you need to do.',
        muted: true,
      },
    ]
  );
};

// ─────────────────────────────────────────
//  TEXT MESSAGES (invitation and reminder)
//
//  South Africa doesn't allow a named sender, so the text arrives from a
//  number the guest doesn't know. Every text therefore starts by saying who
//  it is from and why (the host's name and the event), then gives the
//  guest's own link, and nothing else:
//    invitation  "<host> invites you to <event>: <link>"
//    reminder    "Reminder from <host>: reply to <event> by <20 Sep> <link>"
//                (without "by <date>" when there is no reply deadline)
//  When the host name is the event's name (or there is none), the host
//  isn't repeated: "You're invited to <event>: <link>",
//  "Reminder: reply to <event> by <date> <link>".
//
//  ALWAYS ONE SMS: at most 160 GSM-7 septets (SMS_SINGLE_PART_LIMIT). The
//  link is about 100 of them (the frontend address and a 64-character
//  token), so the names share what is left: if both don't fit, the shorter
//  keeps its full length when it fits in half, the other takes the rest,
//  and a name that is cut ends in "...". Names go through toGsmText first:
//  a typographic apostrophe, quote or dash becomes the plain one, an emoji
//  is left out, so nothing switches the text to UCS-2 (70 characters, and
//  double the cost). "RSVP" is never used, as in email subjects.
// ─────────────────────────────────────────

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

// The host and event names cut to share `budget` septets between them.
const fitNames = (host: string, event: string, budget: number): { host: string; event: string } => {
  const room = Math.max(0, budget);
  const hostLength = gsmLength(host);
  const eventLength = gsmLength(event);
  if (hostLength + eventLength <= room) return { host, event };
  const half = Math.floor(room / 2);
  if (hostLength <= half) return { host, event: truncateGsm(event, room - hostLength) };
  if (eventLength <= half) return { host: truncateGsm(host, room - eventLength), event };
  return { host: truncateGsm(host, half), event: truncateGsm(event, room - half) };
};

// Builds `template(host, event)` with the names cut to fit one SMS.
const fitSms = (
  hostName: string | null,
  eventName: string,
  template: (host: string | null, event: string) => string
): string => {
  const event = toGsmText(eventName) || 'an event';
  const rawHost = hostName ? toGsmText(hostName) : '';
  const host = rawHost && !sameName(rawHost, event) ? rawHost : null;
  // Everything but the names, measured with both left empty.
  const fixed = gsmLength(template(host === null ? null : '', ''));
  const names = fitNames(host ?? '', event, SMS_SINGLE_PART_LIMIT - fixed);
  return template(host === null ? null : names.host, names.event);
};

export const buildInviteSmsBody = (hostName: string | null, eventName: string, rsvpLink: string): string =>
  fitSms(hostName, eventName, (host, event) =>
    host === null ? `You're invited to ${event}: ${rsvpLink}` : `${host} invites you to ${event}: ${rsvpLink}`
  );

export const buildReminderSmsBody = (
  hostName: string | null,
  eventName: string,
  rsvpLink: string,
  rsvpDeadline: Date | null
): string => {
  const by = rsvpDeadline ? ` by ${formatGuestDateShort(rsvpDeadline)}` : '';
  return fitSms(hostName, eventName, (host, event) =>
    host === null ? `Reminder: reply to ${event}${by} ${rsvpLink}` : `Reminder from ${host}: reply to ${event}${by} ${rsvpLink}`
  );
};
