import prisma from '../../shared/prisma/prisma.client.js';
import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, sendEmail, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { adminRecipients } from '../../shared/messaging/admin-recipients.util.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { formatRand } from '../payment-reconciliation/payment-mismatch.util.js';
import { describeItems } from './fulfilment-request.types.js';

// ─────────────────────────────────────────
//  THE FULFILMENT REQUEST EMAIL (Ticket 14, Round 7b): to the admin
//  addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC), for every request,
//  auto-approved or processing. An account email: sent directly, never
//  through the credit service. After commit, and it never throws: the
//  request row is the record, the email only the nudge.
//  Button: "Open organisation" → <FRONTEND_BASE_URL>/admin/tenants/:id.
// ─────────────────────────────────────────

const KIND_LABEL = {
  CREDIT_PURCHASE: 'Credits purchase',
  PLAN_SUBSCRIBE: 'Plan subscribe',
  PLAN_UPGRADE: 'Plan upgrade',
  // Ticket 14, Round 8.
  ONCE_OFF: 'Once-off plan',
  // Ticket 22.
  CUSTOM_PLAN: 'Custom plan',
} as const;

export const buildFulfilmentRequestEmail = (input: {
  tenantId: string;
  organisationName: string;
  kind: keyof typeof KIND_LABEL;
  status: 'AUTO_APPROVED' | 'PROCESSING' | 'FULFILLED' | 'CANCELLED';
  description: string;
  amountCents: number;
  currency: string;
  paymentRef: string | null;
  boughtBy: string | null;
}): OutgoingEmail | null => {
  const recipients = adminRecipients();
  if (!recipients) return null;
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'An organisation';
  const processing = input.status === 'PROCESSING';
  const subject = processing ? `SMS to replenish: ${organisation}` : `${KIND_LABEL[input.kind]} recorded: ${organisation}`;
  const statusLine = processing
    ? 'Processing: the SMS in it is held until you mark this request as replenished.'
    : 'Auto-approved: no SMS involved, everything has been credited.';
  const { html, text } = renderEmail({
    subject,
    preheader: `${organisation}: ${input.description}`,
    blocks: [
      { kind: 'eyebrow', text: KIND_LABEL[input.kind] },
      { kind: 'title', text: subject },
      { kind: 'paragraph', text: statusLine },
      {
        kind: 'details',
        groups: [
          {
            heading: null,
            lines: [
              `Organisation: ${organisation}`,
              `Bought: ${input.description}`,
              `Amount: ${formatRand(input.amountCents, input.currency)}`,
              `Status: ${processing ? 'Processing' : 'Auto-approved'}`,
              ...(input.boughtBy ? [`By: ${input.boughtBy}`] : []),
              ...(input.paymentRef ? [`Reference: ${input.paymentRef}`] : []),
            ],
          },
        ],
      },
      { kind: 'button', label: 'Open organisation', href: frontendUrl(`/admin/tenants/${input.tenantId}`) },
    ],
    reason: 'You received this because this address receives e-velope admin notifications.',
  });
  return {
    to: recipients.to,
    ...(recipients.cc.length ? { cc: recipients.cc } : {}),
    from: formatFromHeader('e-velope', eventSenderAddress()),
    subject,
    html,
    text,
  };
};

// Never throws.
export const sendFulfilmentRequestEmail = async (requestId: string): Promise<boolean> => {
  try {
    const request = await prisma.fulfilmentRequest.findUnique({ where: { id: requestId }, include: { tenant: { select: { name: true } } } });
    if (!request) return false;
    const buyer = request.boughtById ? await prisma.user.findUnique({ where: { id: request.boughtById }, select: { email: true } }) : null;
    const email = buildFulfilmentRequestEmail({
      tenantId: request.tenantId,
      organisationName: request.tenant.name,
      kind: request.kind,
      status: request.status,
      description: describeItems(request.items),
      amountCents: request.amountCents,
      currency: request.currency,
      paymentRef: request.paymentRef,
      boughtBy: buyer?.email ?? null,
    });
    if (!email) {
      console.error(`[fulfilment] request ${requestId}: no admin address is set; not emailed.`);
      return false;
    }
    const result = await sendEmail(email);
    if (!result.ok) console.error(`[fulfilment] request ${requestId} not emailed: ${result.reason}`);
    return result.ok;
  } catch (err) {
    console.error(`[fulfilment] request ${requestId} not emailed:`, err instanceof Error ? err.message : err);
    return false;
  }
};
