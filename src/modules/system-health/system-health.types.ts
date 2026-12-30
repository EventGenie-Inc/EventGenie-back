import type { SentryIssueStatus, SentryProjectKey } from '../../shared/monitoring/sentry-api.client.js';

export interface SystemErrorFilters {
  environment: string | null;
  project: SentryProjectKey | null;
  status: SentryIssueStatus;
}

export interface SystemErrorIssue {
  id: string;
  title: string;
  project: SentryProjectKey;
  // The environment filter when one was given; null when the list spans
  // every environment (Sentry's issue list doesn't name one per issue).
  environment: string | null;
  level: string;
  count: number;
  usersAffected: number;
  firstSeen: string;
  lastSeen: string;
  status: string;
  link: string;
}

export interface SystemHealth {
  commit: string | null;
  environment: string;
  uptimeSeconds: number;
  startedAt: string;
  database: { ok: boolean; latencyMs: number | null };
  // Ticket sales' background work (EG-80). Null when it couldn't be read.
  ticketSales: TicketSalesHealth | null;
}

export interface TicketSalesHealth {
  // The tickets' PDFs and emails, and refund alerts, waiting to go.
  // `failed`: given up, someone has to look. `retrying`: part of `waiting`.
  emails: { waiting: number; sending: number; retrying: number; failed: number; sentLastHour: number; oldestWaitingSeconds: number | null };
  // Unpaid orders due to be checked with Paystack. A few seconds' backlog is
  // normal; minutes mean Paystack isn't answering.
  paymentChecks: { overdue: number; oldestOverdueSeconds: number | null };
  // Paid, but their tickets were gone: refund these.
  refundsDue: number;
}

export interface SystemErrorsList {
  issues: SystemErrorIssue[];
  fetchedAt: string;
}

export type SystemErrorsFailureCode = 'SENTRY_NOT_CONFIGURED' | 'SENTRY_UNAVAILABLE';

export type SystemErrorsOutcome =
  | { ok: true; list: SystemErrorsList }
  | { ok: false; code: SystemErrorsFailureCode; message: string };
