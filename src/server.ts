// Must stay the first import: error monitoring starts before the app loads.
import './instrument.js';
import 'dotenv/config';
import app from './app.js';
import prisma from './shared/prisma/prisma.client.js';
import { flushErrorMonitoring } from './shared/monitoring/sentry.config.js';
import { reportError } from './shared/monitoring/error-reporting.js';
import { startFeedbackRequestSweeps } from './modules/feedback/feedback-request.service.js';
import { startMediaRetentionSweeps } from './modules/media-retention/media-retention.service.js';
import { startGuestDocumentSweeps } from './modules/guest-document/guest-document.service.js';
import { startStorageSweeps } from './modules/storage/storage-deletion.worker.js';
import { startStorageRetentionSweeps } from './modules/storage-retention/storage-retention.service.js';
import { startEmailSendWorker } from './modules/email-send/email-send.worker.js';
import { startReminderScheduleWorker } from './modules/reminder-schedule/reminder-schedule.worker.js';
import { startCustomTierSweeps } from './modules/custom-tier/custom-tier-ending.service.js';
import { startEventGrantSweeps } from './modules/event-grant/event-grant.service.js';
import { assertStorageEnvValid } from './modules/upload/upload-folders.js';
import { assertGuideCloudinaryConfigValid } from './shared/cloudinary/cloudinary.client.js';
import { assertPaystackKeyMode } from './shared/payments/paystack.client.js';
import { assertCheckInQrSecretConfigured } from './modules/check-in-pass/check-in-pass-token.util.js';
import { logAdminEmailConfig } from './shared/messaging/admin-recipients.util.js';
import { startPaymentMaintenance } from './modules/payment-reconciliation/payment-maintenance.service.js';
import { startPayoutAccountWorker } from './modules/payment-account/payment-account.worker.js';
import { startAnalytics } from './modules/analytics/analytics-buffer.js';
import { KEY_REFRESH_MS, warmFirebaseKeys } from './shared/firebase/firebase-token.js';
import { startHttpServers } from './http-server.js';
import { closeDown } from './shutdown.js';
import { startTicketOrderWorker } from './modules/ticket-order/ticket-order.worker.js';

// ─────────────────────────────────────────
//  PORT
// ─────────────────────────────────────────
const PORT = process.env.PORT ?? 5000;

// ─────────────────────────────────────────
//  STARTUP
//  0. Refuse to start without a valid STORAGE_ENV (dev, staging or
//     prod): every new file's path starts with it (upload-folders.ts)
//  1. Verify database connection
//  2. Start Express server
//  3. Start the feedback-request sweep (feedback-request.service.ts) and
//     the archived-media retention sweep (media-retention.service.ts) and
//     the guest documents sweep (guest-document.service.ts) and the
//     storage sweep (storage-deletion.worker.ts) and the email-send
//     worker (email-send.worker.ts: queued invitations and reminders,
//     first whatever a restart left behind) and the scheduled-reminder
//     worker (reminder-schedule.worker.ts: due schedules into that queue)
//     and the custom tiers sweeps (custom-tier-ending.service.ts: the
//     "your plan ends in 7 days" email; event-grant.service.ts: grants to
//     every tenant) and the analytics counts' flush
//     (analytics-buffer.ts: every few seconds) —
//     here, not in app.ts, so nothing that imports the app (the tests)
//     starts a timer
// ─────────────────────────────────────────
const start = async (): Promise<void> => {
  try {
    assertStorageEnvValid();
    // The guide's own Cloudinary account, when set: all of it or none.
    assertGuideCloudinaryConfigValid();
    // Live keys in production (STORAGE_ENV=prod), test keys everywhere else.
    assertPaystackKeyMode();
    // The key that signs check-in QR codes: required on a deployed server
    // (check-in-pass-token.util.ts).
    assertCheckInQrSecretConfigured();
    // The admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS): a malformed or
    // missing one is logged, never fatal (admin-recipients.util.ts).
    logAdminEmailConfig();

    // Google's public keys, so the first signed-in visitor doesn't wait for
    // them, and again every hour. Never fails, and startup doesn't wait.
    void warmFirebaseKeys();
    setInterval(() => void warmFirebaseKeys(), KEY_REFRESH_MS).unref();

    // Verify Prisma can reach the database
    // before accepting any traffic.
    await prisma.$connect();
    console.log('✔  Database connected');

    await startHttpServers(app, PORT);
    console.log(`✔  Server running on port ${PORT}`);
    console.log(`✔  Environment: ${process.env.NODE_ENV ?? 'development'}`);
    console.log(`✔  Health check: http://localhost:${PORT}/health`);

    startFeedbackRequestSweeps();
    startMediaRetentionSweeps();
    startGuestDocumentSweeps();
    startStorageSweeps();
    startStorageRetentionSweeps();
    startEmailSendWorker();
    startReminderScheduleWorker();
    startCustomTierSweeps();
    startEventGrantSweeps();
    startPaymentMaintenance();
    startPayoutAccountWorker();
    startTicketOrderWorker();
    startAnalytics();
  } catch (error) {
    console.error('✘  Failed to start server:', error);
    reportError(error);
    await flushErrorMonitoring();
    await prisma.$disconnect();
    process.exit(1);
  }
};

// ─────────────────────────────────────────
//  GRACEFUL SHUTDOWN
//  Saves the analytics counts still in memory,
//  then disconnects Prisma cleanly, when the
//  process is stopped (Ctrl+C or deploy).
// ─────────────────────────────────────────
const shutdown = async (signal: string): Promise<void> => {
  console.log(`\n[${signal}] Shutting down gracefully...`);
  await closeDown();
  console.log('✔  Database disconnected');
  process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// ─────────────────────────────────────────
//  UNHANDLED ERRORS
//  Catches anything that slips through.
//  Sentry's own handlers (registered first, by instrument.ts) have
//  already captured the error; flush gives it a moment to be sent before
//  the process exits.
// ─────────────────────────────────────────
process.on('unhandledRejection', (reason) => {
  console.error('✘  Unhandled rejection:', reason);
  void flushErrorMonitoring().finally(() => process.exit(1));
});

process.on('uncaughtException', (error) => {
  console.error('✘  Uncaught exception:', error);
  void flushErrorMonitoring().finally(() => process.exit(1));
});

void start();