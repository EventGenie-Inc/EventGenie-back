import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { LAUNCH_CONTACT_EMAIL, planDisplayName } from '../subscription-tier-config/tier-refusal-wording.util.js';

// ─────────────────────────────────────────
//  "SOME OF YOUR TEAM WERE PAUSED" (Ticket 14, Round 8)
//
//  To the account's creator, once per drop, when the seat drop rule
//  (seat-lockout.service.ts) paused members and nobody triggered it: a
//  once-off or a paid period ending, a custom tier expiring, the hourly
//  safety net. An account email: no invitation credits, no seal. The plan
//  name is a tier's display name or a custom tier's own (an admin's
//  typing: plain text into the layout, which escapes it, and sanitised in
//  the subject).
//
//  Button: "Open Team" → <FRONTEND_BASE_URL>/user-management (Team > Users).
// ─────────────────────────────────────────

export const buildSeatDropEmail = (input: {
  to: string;
  organisationName: string;
  planName: string;
  paused: number;
  seatLimit: number;
}): OutgoingEmail => {
  const plan = planDisplayName(input.planName);
  const subjectPlan = sanitizeDisplayName(plan, 60) || 'current';
  const people = input.paused === 1 ? '1 team member was' : `${input.paused} team members were`;
  const seats = input.seatLimit === 1 ? '1 seat' : `${input.seatLimit} seats`;
  const subject = `Your team was paused on the ${subjectPlan} plan`;
  const { html, text } = renderEmail({
    subject,
    preheader: `${people} paused. You can bring people back, up to ${seats}.`,
    blocks: [
      { kind: 'title', text: 'Some of your team were paused' },
      {
        kind: 'paragraph',
        text: `${input.organisationName} is now on the ${plan} plan, which has ${seats}. Your team had more people than that, so ${people} paused. Pending team invitations were cancelled.`,
      },
      {
        kind: 'paragraph',
        text: `Nobody was removed and nothing was deleted. You can reinstate people from Team > Users, up to ${seats}.`,
      },
      { kind: 'button', label: 'Open Team', href: frontendUrl('/user-management') },
      { kind: 'paragraph', text: `Questions? Write to ${LAUNCH_CONTACT_EMAIL}.`, muted: true },
    ],
    reason: `You received this because you created ${input.organisationName}'s e-velope account.`,
  });
  return { to: input.to, from: formatFromHeader('e-velope', eventSenderAddress()), replyTo: LAUNCH_CONTACT_EMAIL, subject, html, text };
};
