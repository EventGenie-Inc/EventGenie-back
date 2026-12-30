import { reportError } from '../../shared/monitoring/error-reporting.js';
import { ticketOrderJobRepository } from './ticket-order-job.repository.js';
import { startTicketOrderJobWorker, ticketOrderJobWorker } from './ticket-order-job.worker.js';
import { ticketPaymentSweepService } from './ticket-payment-sweep.service.js';
import { ticketStockRepository } from './ticket-stock.repository.js';

// ─────────────────────────────────────────
//  TICKET ORDER WORKER (ticket sales Round B; EG-80)
//
//  Every minute (started by server.ts only; tests call runOnce scoped to
//  their own events): unpaid orders due a check are asked about at Paystack
//  (ticket-payment-sweep.service.ts: the paid ones get their tickets, the
//  expired ones give their stock back), and paid orders missing from the
//  email queue are put in it. Every tenth minute the day counters are
//  compared with the tickets (ticket-stock.repository.ts). The queue itself
//  runs on its own, every few seconds (ticket-order-job.worker.ts).
//
//  Whatever the `ticketing` flag says: switched off it stops new sales, but
//  money already paid is still owed its tickets.
// ─────────────────────────────────────────

export const TICKET_ORDER_WORKER_INTERVAL_MS = 60 * 1000;

export const ticketOrderWorker = {
  // One round of everything, the queue included (tests).
  runOnce: async ({ now = new Date(), eventIds }: { now?: Date; eventIds?: string[] } = {}): Promise<{ expired: number; confirmed: number; emailed: number }> => {
    const { expired, confirmed } = await ticketPaymentSweepService.runOnce(now, eventIds);
    await ticketOrderJobRepository.enqueueMissing(eventIds);
    const { sent } = await ticketOrderJobWorker.runOnce({ now: () => new Date(Math.max(now.getTime(), Date.now())), ...(eventIds && { eventIds }) });
    return { expired, confirmed, emailed: sent };
  },
};

export const startTicketOrderWorker = (): (() => void) => {
  const stopJobs = startTicketOrderJobWorker();
  let running = false;
  let runs = 0;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    runs++;
    try {
      await ticketPaymentSweepService.runOnce();
      if ((await ticketOrderJobRepository.enqueueMissing()) > 0) ticketOrderJobWorker.wake();
      if (runs % 10 === 2) {
        const healed = await ticketStockRepository.healDayCounts();
        if (healed.length > 0) console.warn(`[ticket-order] recounted the tickets of ${healed.length} days: ${healed.join(', ')}`);
      }
    } catch (err) {
      console.error('[ticket-order] worker run failed:', err);
      reportError(err);
    } finally {
      running = false;
    }
  };
  const interval = setInterval(() => void run(), TICKET_ORDER_WORKER_INTERVAL_MS);
  interval.unref();
  return () => {
    clearInterval(interval);
    stopJobs();
  };
};
