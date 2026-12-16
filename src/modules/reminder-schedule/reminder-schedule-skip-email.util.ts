import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { LAUNCH_CONTACT_EMAIL } from '../subscription-tier-config/tier-refusal-wording.util.js';

// ─────────────────────────────────────────
//  "YOUR SCHEDULED REMINDER WASN'T SENT" — a scheduled reminder skipped for
//  want of a reminder round (Ticket 14, Round 6; reminder-schedule.worker.ts)
//
//  To the organiser who scheduled it (or the event's creator). An account
//  email: sent straight away, never queued, and it uses no credits. One job:
//  say nothing went to guests, why (the credit refusal's own words, which
//  follow the plan, payments and custom-tier wording), and where to go.
//
//  From:   "e-velope" <RESEND_EVENT_EMAIL>, Reply-To the admin address
//  Button: "Open the event" → <FRONTEND_BASE_URL>/events/<id>/manage
// ─────────────────────────────────────────

export const buildReminderRoundSkipEmail = (input: {
  to: string;
  eventId: string;
  eventName: string;
  // When it was due, in South African time ("2026-12-20 09:00").
  sendAtLocal: string;
  // Why: the refusal's message.
  reason: string;
}): OutgoingEmail => {
  const name = sanitizeDisplayName(input.eventName, 80) || 'your event';
  const subject = `Your scheduled reminder for ${name} wasn't sent`;
  const { html, text } = renderEmail({
    subject,
    preheader: "Nobody was reminded: there was no reminder round left to send it with.",
    blocks: [
      { kind: 'title', text: "Your scheduled reminder wasn't sent" },
      {
        kind: 'paragraph',
        text: `The reminder you scheduled for ${input.sendAtLocal} (South African time) to the guests of ${input.eventName} who haven't replied didn't go out, and none of your guests were contacted.`,
      },
      { kind: 'paragraph', text: input.reason },
      { kind: 'paragraph', text: 'You can send a reminder from the guest list once a reminder round is available.' },
      { kind: 'button', label: 'Open the event', href: frontendUrl(`/events/${encodeURIComponent(input.eventId)}/manage`) },
    ],
    reason: `You received this because you scheduled a reminder for ${input.eventName} on e-velope.`,
  });
  return { to: input.to, from: formatFromHeader('e-velope', eventSenderAddress()), replyTo: LAUNCH_CONTACT_EMAIL, subject, html, text };
};
