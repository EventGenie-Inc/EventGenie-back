import { waitForSendSlot, type EmailAttemptResult } from '../../shared/messaging/email.engine.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { ticketOrderEmails, type PreparedEmail } from './ticket-order-emails.js';
import { ticketOrderJobRepository, type ClaimedTicketJob } from './ticket-order-job.repository.js';

// ─────────────────────────────────────────
//  THE TICKET ORDER QUEUE (EG-80, Round 2)
//
//  What a payment's confirmation leaves for later: the tickets' PDF and the
//  buyer's email, or, for a payment to be refunded, the emails to the buyer,
//  the organisation's Tenant Admins and e-velope's admins. The confirmation writes the job in its own transaction, so a paid order
//  always has one, and answers Paystack without waiting for it.
//
//  Built one after another (a PDF is some 10 ms of work per ticket, during
//  which the server answers nobody), then sent through the slots every paced
//  email in this process shares (waitForSendSlot, EMAIL_SENDS_PER_SECOND):
//  Resend allows 10 a second for the whole team, invitations included.
//
//  Never twice: one job of a kind per order and recipient, leased to one worker, and each
//  Resend call carries that job's own idempotency key. A failure worth
//  retrying (a 429, Resend's own trouble, no answer) is tried again after
//  30 s, doubling to at most an hour, TICKET_JOB_MAX_ATTEMPTS times; then,
//  or refused for good (an invalid address), it is FAILED: reported, and
//  counted in the super admin's system health.
//
//  Started by server.ts only: every TICKET_JOB_POLL_MS, and at once when a
//  confirmation commits here. Tests call runOnce.
// ─────────────────────────────────────────

export const TICKET_JOB_BATCH_SIZE = 10;
export const TICKET_JOB_LEASE_MS = 5 * 60_000;
export const TICKET_JOB_MAX_ATTEMPTS = 10;
export const TICKET_JOB_POLL_MS = 5_000;
export const ticketJobRetryDelayMs = (attempts: number): number => Math.min(3_600_000, 30_000 * 2 ** Math.max(0, attempts - 1));

const prepare: Record<ClaimedTicketJob['kind'], (job: ClaimedTicketJob) => Promise<PreparedEmail | null>> = {
  CONFIRMATION_EMAIL: (job) => ticketOrderEmails.prepareConfirmation(job.orderId),
  SOLD_OUT_REFUND_ALERT: (job) => ticketOrderEmails.prepareSoldOutRefundAlert(job.orderId),
  SOLD_OUT_BUYER: (job) => ticketOrderEmails.prepareSoldOutBuyer(job.orderId),
  SOLD_OUT_ORGANISER: (job) => ticketOrderEmails.prepareSoldOutOrganiser(job.orderId, job.recipientUserId),
  PAID_TWICE_REFUND_ALERT: (job) => ticketOrderEmails.preparePaidTwiceRefundAlert(job.orderId, job.recipientUserId),
  PAID_TWICE_BUYER: (job) => ticketOrderEmails.preparePaidTwiceBuyer(job.orderId, job.recipientUserId),
  PAID_TWICE_ORGANISER: (job) => {
    const [paymentId, userId] = job.recipientUserId.split(':') as [string, string];
    return ticketOrderEmails.preparePaidTwiceOrganiser(job.orderId, paymentId, userId);
  },
};

let wake: (() => void) | null = null;

export const ticketOrderJobWorker = {
  // Something was queued: nothing waits for it.
  wake: (): void => wake?.(),

  // Every due job, a batch at a time, until none is due.
  runOnce: async ({ now = () => new Date(), eventIds }: { now?: () => Date; eventIds?: string[] } = {}): Promise<{ sent: number; retried: number; failed: number; skipped: number }> => {
    const totals = { sent: 0, retried: 0, failed: 0, skipped: 0 };
    const fail = async (job: ClaimedTicketJob, reason: string, retryable: boolean): Promise<void> => {
      if (retryable && job.attempts < TICKET_JOB_MAX_ATTEMPTS) {
        await ticketOrderJobRepository.retry(job, new Date(now().getTime() + ticketJobRetryDelayMs(job.attempts)), reason);
        totals.retried++;
        return;
      }
      await ticketOrderJobRepository.finish(job, 'FAILED', now(), reason);
      totals.failed++;
      console.error(`[ticket-order] ${job.kind} for order ${job.orderId} given up after ${job.attempts} attempts: ${reason}`);
      reportError(new Error(`Ticket order ${job.kind} given up: ${reason}`));
    };

    for (;;) {
      const at = now();
      const batch = await ticketOrderJobRepository.claimDue(at, new Date(at.getTime() + TICKET_JOB_LEASE_MS), TICKET_JOB_BATCH_SIZE, eventIds);
      if (batch.length === 0) return totals;
      const sending: Promise<void>[] = [];
      for (const job of batch) {
        try {
          const email = await prepare[job.kind](job);
          if (!email) {
            await ticketOrderJobRepository.finish(job, 'SKIPPED', now());
            totals.skipped++;
            continue;
          }
          await waitForSendSlot();
          sending.push(
            email
              .send()
              .then(async (result: EmailAttemptResult) => {
                if (!result.ok) {
                  await fail(job, result.reason, result.retryable);
                  return;
                }
                await email.sent?.();
                await ticketOrderJobRepository.finish(job, 'SENT', now());
                totals.sent++;
              })
              // Left SENDING: taken again when the lease runs out, with the
              // same idempotency key.
              .catch((err: unknown) => void reportError(err))
          );
        } catch (err) {
          reportError(err);
          await fail(job, err instanceof Error ? err.message : String(err), true);
        }
      }
      await Promise.all(sending);
    }
  },
};

export const startTicketOrderJobWorker = (): (() => void) => {
  let running = false;
  let again = false;
  const run = async (): Promise<void> => {
    again = true;
    if (running) return;
    running = true;
    try {
      while (again) {
        again = false;
        await ticketOrderJobWorker.runOnce();
      }
    } catch (err) {
      console.error('[ticket-order] queue run failed:', err);
      reportError(err);
    } finally {
      running = false;
    }
  };
  wake = () => void run();
  const interval = setInterval(() => void run(), TICKET_JOB_POLL_MS);
  interval.unref();
  return () => {
    wake = null;
    clearInterval(interval);
  };
};
