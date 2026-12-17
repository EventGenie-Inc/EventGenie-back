import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { LAUNCH_CONTACT_EMAIL } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { adminRecipients } from '../../shared/messaging/admin-recipients.util.js';

// ─────────────────────────────────────────
//  VENDOR SPACE RESTORE EMAILS — account emails, built like the custom
//  plan request's (custom-tier-email.util.ts): calm, one job, one button at
//  most. Organisation, space and people's names are typing: plain text into
//  the layout (which escapes it), sanitised as header text in a subject.
//
//  From: "e-velope" <RESEND_EVENT_EMAIL>.
// ─────────────────────────────────────────

const from = (): string => formatFromHeader('e-velope', eventSenderAddress());

// To the admin address: an organisation asked for an archived space back.
// Reply-To is the person who asked, so answering the email reaches them.
// Button: "Open requests" → <FRONTEND_BASE_URL>/admin/vendor-restore-requests.
export const buildVendorRestoreRequestEmail = (input: {
  organisationName: string;
  spaceName: string;
  requesterName: string;
  requesterEmail: string;
  message: string | null;
}): OutgoingEmail | null => {
  // To the admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC); null when
  // none is set (Round 7b, ticket 17).
  const recipients = adminRecipients();
  if (!recipients) return null;
  const subject = `Vendor space restore request from ${sanitizeDisplayName(input.organisationName, 80) || 'an organisation'}`;
  const { html, text } = renderEmail({
    subject,
    preheader: `${input.requesterName} would like ${input.spaceName} restored.`,
    blocks: [
      { kind: 'title', text: `Restore request from ${input.organisationName}` },
      { kind: 'paragraph', text: `${input.requesterName} asked for the archived vendor space ${input.spaceName} to be restored.` },
      ...(input.message ? [{ kind: 'message' as const, text: input.message }] : []),
      { kind: 'details', groups: [{ heading: 'Asked by', lines: [input.requesterName, input.requesterEmail] }] },
      { kind: 'button', label: 'Open requests', href: frontendUrl('/admin/vendor-restore-requests') },
    ],
    reason: 'You received this because an organisation asked for a vendor space to be restored on e-velope.',
  });
  return { to: recipients.to, ...(recipients.cc.length ? { cc: recipients.cc } : {}), from: from(), replyTo: input.requesterEmail, subject, html, text };
};

// To the person who asked: the super admin's decision, with the note or
// the reason when there is one.
export const buildVendorRestoreDecisionEmail = (input: {
  to: string;
  requesterName: string;
  organisationName: string;
  spaceName: string;
  approved: boolean;
  note: string | null;
}): OutgoingEmail => {
  const space = sanitizeDisplayName(input.spaceName, 60) || 'your vendor space';
  const subject = input.approved ? `${space} has been restored` : `About your request to restore ${space}`;
  const { html, text } = renderEmail({
    subject,
    preheader: input.approved ? `${input.spaceName} is active again.` : `Your request to restore ${input.spaceName} wasn't approved.`,
    blocks: [
      { kind: 'title', text: input.approved ? `${input.spaceName} has been restored` : `Your request to restore ${input.spaceName}` },
      {
        kind: 'paragraph',
        text: input.approved
          ? `Hi ${input.requesterName}, ${input.organisationName}'s vendor space ${input.spaceName} is active again.`
          : `Hi ${input.requesterName}, your request to restore ${input.organisationName}'s vendor space ${input.spaceName} wasn't approved.`,
      },
      ...(input.note ? [{ kind: 'message' as const, text: input.note }] : []),
      { kind: 'paragraph', text: `Reply to this email, or write to ${LAUNCH_CONTACT_EMAIL}.`, muted: true },
    ],
    reason: `You received this because you asked for ${input.organisationName}'s vendor space ${input.spaceName} to be restored on e-velope.`,
  });
  return { to: input.to, from: from(), replyTo: LAUNCH_CONTACT_EMAIL, subject, html, text };
};
