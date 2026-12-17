import { isValidEmail } from '../utils/email.util.js';

// ─────────────────────────────────────────
//  WHO GETS e-velope's ADMIN EMAILS (ticket 17, EG-72; built in Ticket 14,
//  Round 7b)
//
//  Every admin notification (custom plan requests, vendor restore requests,
//  payment alerts and their copies, SMS fulfilment requests) goes to
//  ADMIN_EMAIL, with ADMIN_CC_EMAILS (comma-separated) in CC. No admin
//  address is written in code.
//    - ADMIN_CC_EMAILS empty or unset: ADMIN_EMAIL alone.
//    - A malformed address (in either) is left out and logged, at start-up
//      (logAdminEmailConfig, server.ts) and the first time it is read; it
//      never stops an email from going to the others.
//    - ADMIN_EMAIL unset: the older PAYMENTS_ALERT_EMAIL, if set (it was the
//      payment alerts' address); neither: no admin email can go, which is
//      logged at start-up and on each attempt (adminRecipients returns null).
//  Read at call time, so a changed environment needs no restart in tests.
//
//  Customer emails that only mention admin@e-velope.co.za as a contact
//  (LAUNCH_CONTACT_EMAIL) are not admin notifications and don't come here.
// ─────────────────────────────────────────

export interface AdminRecipients {
  to: string;
  cc: string[];
}

interface ParsedAdminEmails {
  to: string | null;
  cc: string[];
  // Malformed addresses left out, with the variable they came from.
  skipped: { variable: string; value: string }[];
  source: 'ADMIN_EMAIL' | 'PAYMENTS_ALERT_EMAIL' | null;
}

const split = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

export const parseAdminEmails = (env: NodeJS.ProcessEnv = process.env): ParsedAdminEmails => {
  const skipped: ParsedAdminEmails['skipped'] = [];
  let to: string | null = null;
  let source: ParsedAdminEmails['source'] = null;
  for (const variable of ['ADMIN_EMAIL', 'PAYMENTS_ALERT_EMAIL'] as const) {
    const value = env[variable]?.trim();
    if (!value) continue;
    if (isValidEmail(value)) {
      to = value;
      source = variable;
      break;
    }
    skipped.push({ variable, value });
  }
  const cc: string[] = [];
  for (const value of split(env['ADMIN_CC_EMAILS'])) {
    if (!isValidEmail(value)) {
      skipped.push({ variable: 'ADMIN_CC_EMAILS', value });
      continue;
    }
    // Never the main address again, nor one address twice.
    const seen = [to, ...cc].some((a) => a?.toLowerCase() === value.toLowerCase());
    if (!seen) cc.push(value);
  }
  return { to, cc, skipped, source };
};

const warned = new Set<string>();
const warnOnce = (message: string): void => {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
};

const report = (parsed: ParsedAdminEmails): void => {
  for (const { variable, value } of parsed.skipped) {
    warnOnce(`[admin email] ${variable}: "${value}" is not a valid email address; left out.`);
  }
  if (!parsed.to) warnOnce('[admin email] ADMIN_EMAIL is not set to a valid address: admin notifications cannot be sent.');
  else if (parsed.source === 'PAYMENTS_ALERT_EMAIL') warnOnce('[admin email] ADMIN_EMAIL is not set: using PAYMENTS_ALERT_EMAIL. Set ADMIN_EMAIL.');
};

// At start-up (server.ts): logs what is left out or missing. Never throws.
export const logAdminEmailConfig = (): void => {
  report(parseAdminEmails());
};

// The recipients of one admin email, or null when there is no valid main
// address (logged). Malformed CC addresses are left out.
export const adminRecipients = (): AdminRecipients | null => {
  const parsed = parseAdminEmails();
  report(parsed);
  return parsed.to ? { to: parsed.to, cc: parsed.cc } : null;
};

// The main admin address (the payment alerts' tests read it), or null.
export const adminEmailAddress = (): string | null => parseAdminEmails().to;

// Only for tests: forget what was logged.
export const resetAdminEmailWarnings = (): void => {
  warned.clear();
};
