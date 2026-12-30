// What Google last said about each account (firebase-token.ts): whether it is
// disabled, and from when its sign-ins count. In memory, per server, a
// bounded number, the least recently learnt dropped first. Its own file with
// no imports, so the account-status utility can update it without a cycle.

export interface AccountStatus {
  disabled: boolean;
  // Sign-ins before this are revoked.
  validAfterMs: number;
}

export const NO_STATUS: AccountStatus = { disabled: false, validAfterMs: 0 };

const MAX_ACCOUNTS = 20_000;
const PAUSE_AFTER_FAILURE_MS = 30_000;
const accounts = new Map<string, { status: AccountStatus; at: number }>();
let failedAt = -Infinity;

export const statusOf = (uid: string): { status: AccountStatus; at: number } | undefined => accounts.get(uid);

export const rememberStatus = (uid: string, status: AccountStatus): void => {
  accounts.delete(uid);
  accounts.set(uid, { status, at: Date.now() });
  if (accounts.size > MAX_ACCOUNTS) accounts.delete(accounts.keys().next().value!);
};

// Google failing to answer, with an error or by its silence: not asked again
// for a little while, and nobody waits for it until it has answered someone.
let answering = true;
export const rememberFailure = (): void => { failedAt = Date.now(); answering = false; };
export const rememberAnswer = (): void => { failedAt = -Infinity; answering = true; };
export const isAnswering = (): boolean => answering;
export const waitedOnLately = (): boolean => Date.now() - failedAt < PAUSE_AFTER_FAILURE_MS;

// ── What this server did itself ──

export const markDisabled = (uid: string): void => rememberStatus(uid, { disabled: true, validAfterMs: Date.now() });
// Google keeps this to the second.
export const markSessionsRevoked = (uid: string): void =>
  rememberStatus(uid, { disabled: accounts.get(uid)?.status.disabled ?? false, validAfterMs: Math.floor(Date.now() / 1000) * 1000 });
// Signed out, or reactivated: Google is asked again at the next request.
export const forgetStatus = (uid: string): void => { accounts.delete(uid); };

export const resetStatusCacheForTests = (): void => { accounts.clear(); rememberAnswer(); };
