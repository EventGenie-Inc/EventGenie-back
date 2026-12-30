import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { firebaseAdmin } from './firebase.admin.js';
import { HttpError } from '../errors/http-error.js';
import { isLoadTest } from '../load-test/load-test.config.js';
import { isAnswering, NO_STATUS, rememberAnswer, rememberFailure, rememberStatus, statusOf, waitedOnLately, type AccountStatus } from './firebase-status-cache.js';

// ─────────────────────────────────────────
//  FIREBASE ID TOKENS, CHECKED HERE (EG-80, Round 3)
//
//  Every signed-in request used to ask Google whether its token was revoked:
//  50 ms on a good day, and a door that stops when Google does. Now:
//
//  THE TOKEN is checked on this server, by Firebase's own rules for doing so
//  (firebase.google.com/docs/auth/admin/verify-id-tokens, "Verify ID tokens
//  using a third-party JWT library"): signed RS256 by one of Google's public
//  keys, for this project, from this project's issuer, not expired, with a
//  subject. An unsigned token is refused whatever the environment says.
//
//  GOOGLE'S KEYS are kept, and fetched again in the background once they are
//  past the age Google gives them. If Google can't be reached the ones we
//  have go on being used. A request waits for Google only when there are no
//  keys at all, or for a key we haven't seen (at most one fetch every 30
//  seconds, or a made-up key id could have us call Google at will).
//
//  WAS IT REVOKED, IS THE ACCOUNT DISABLED (firebase-status-cache.ts): what
//  Google last said, at most 5 minutes old, asked again in the background.
//  Suspending, locking out or reactivating someone updates it at once, and
//  our own user row, read on every request, is what decides those anyway. So
//  the one thing that can take 5 minutes to end an open session is a change
//  made at Google itself: a password reset.
//    'none'    signature and expiry only (register, the sign-in code).
//    'cached'  every signed-in request. Waits for Google, briefly, only the
//              first time it sees someone; if Google doesn't answer, the
//              request goes on, and nobody waits again until it does.
//    'fresh'   refreshing a session: asks now, briefly; if Google doesn't
//              answer, what is known decides, so a door outlasts an outage.
//    'required' a new session from a remembered device: Google must answer
//              (or have, in the last 5 minutes), else 503.
//
//  Error codes are the Admin SDK's, so callers' mapping is unchanged.
// ─────────────────────────────────────────

export type RevocationCheck = 'none' | 'cached' | 'fresh' | 'required';

const GOOGLE_KEYS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
export const REVOCATION_TTL_MS = 5 * 60_000;
export const GOOGLE_WAIT_MS = 1_500;
const KEY_REFETCH_MS = 30_000;
const KEY_FETCH_TIMEOUT_MS = 5_000;
// After this an answer isn't coming, and the account may be asked about anew.
const GOOGLE_GIVES_UP_MS = 5_000;
const DEFAULT_KEY_AGE_MS = 60 * 60_000;

const refused = (code: string, message: string): Error => Object.assign(new Error(message), { code: `auth/${code}` });
const badToken = (): Error => refused('argument-error', 'The Firebase ID token is not valid.');

// ── Google's keys ──

const keysUrl = (): string => (isLoadTest() && process.env['FIREBASE_AUTH_EMULATOR_HOST'] ? `http://${process.env['FIREBASE_AUTH_EMULATOR_HOST']}/keys` : GOOGLE_KEYS_URL);

let keys = new Map<string, crypto.KeyObject>();
let keysGoodUntil = 0;
let lastFetchAt = -Infinity;
let fetching: Promise<void> | null = null;

const fetchKeys = (): Promise<void> => {
  fetching ??= (async () => {
    lastFetchAt = Date.now();
    const res = await fetch(keysUrl(), { signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Google's public keys: HTTP ${res.status}`);
    const body = (await res.json()) as Record<string, string>;
    const next = new Map(Object.entries(body).map(([kid, pem]) => [kid, crypto.createPublicKey(pem)]));
    if (next.size === 0) throw new Error("Google's public keys: none in the answer");
    keys = next;
    const age = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1];
    keysGoodUntil = Date.now() + (age ? Number(age) * 1000 : DEFAULT_KEY_AGE_MS);
  })()
    .catch((err: unknown) => {
      console.error('[firebase] could not fetch the public keys:', err instanceof Error ? err.message : err);
    })
    .finally(() => { fetching = null; });
  return fetching;
};

const mayFetch = (): boolean => fetching !== null || Date.now() - lastFetchAt >= KEY_REFETCH_MS;

// Resolves once `work` does, or after `ms`, whichever is first; false if it
// was the time.
const atMost = async (work: Promise<unknown>, ms: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const inTime = await Promise.race([work.then(() => true), new Promise<false>((r) => { timer = setTimeout(() => r(false), ms); })]);
  clearTimeout(timer);
  return inTime;
};

const keyFor = async (kid: string): Promise<crypto.KeyObject> => {
  if (keys.size > 0 && Date.now() > keysGoodUntil && mayFetch()) void fetchKeys();
  const known = keys.get(kid);
  if (known) return known;
  if (mayFetch()) await atMost(fetchKeys(), GOOGLE_WAIT_MS * 2);
  const found = keys.get(kid);
  if (found) return found;
  // Not the visitor's fault: nothing to check any token with.
  if (keys.size === 0) throw new HttpError(503, "We can't check your sign-in right now. Please try again in a moment.", 'SIGN_IN_CHECK_UNAVAILABLE');
  throw badToken();
};

// At startup, so the first visitor doesn't wait, and every hour after, so a
// key Google has just started using is known before a busy moment
// (verifiedNow has only what is here).
export const KEY_REFRESH_MS = 60 * 60_000;
export const warmFirebaseKeys = (): Promise<void> => fetchKeys();

// ── The token ──

const keyIdOf = (token: string): string => {
  const header = jwt.decode(token, { complete: true })?.header;
  if (!header || header.alg !== 'RS256' || !header.kid) throw badToken();
  return header.kid;
};

const checkSigned = (token: string, key: crypto.KeyObject): DecodedIdToken => {
  const projectId = process.env['FIREBASE_PROJECT_ID']!;
  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(token, key, { algorithms: ['RS256'], audience: projectId, issuer: `https://securetoken.google.com/${projectId}` }) as jwt.JwtPayload;
  } catch (err) {
    if ((err as Error).name === 'TokenExpiredError') throw refused('id-token-expired', 'The Firebase ID token has expired.');
    throw badToken();
  }
  const { sub, exp, auth_time: authTime } = claims;
  // Without an expiry it would be good for ever; Google always sets both.
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 128 || typeof exp !== 'number' || typeof authTime !== 'number') throw badToken();
  return { ...claims, uid: sub } as unknown as DecodedIdToken;
};

const checkToken = async (token: string): Promise<DecodedIdToken> => checkSigned(token, await keyFor(keyIdOf(token)));

// A good token's claims, by the keys already here; null for any other, and
// for one whose key we don't have. Never fetches and never waits: it decides
// who goes first when we are busy (database-busy.middleware.ts). Says nothing
// of a revoked sign-in or a disabled account.
export const verifiedNow = (token: string): DecodedIdToken | null => {
  try {
    const key = keys.get(keyIdOf(token));
    return key ? checkSigned(token, key) : null;
  } catch {
    return null;
  }
};

// ── Revoked or disabled ──

const asking = new Map<string, Promise<boolean>>();

// Asks Google about this account and remembers the answer. False if it
// couldn't be asked: what was known stays.
const ask = (uid: string): Promise<boolean> => {
  const running = asking.get(uid);
  if (running) return running;
  const answer = getAuth(firebaseAdmin)
    .getUser(uid)
    .then(
      (user) => {
        rememberStatus(uid, { disabled: user.disabled, validAfterMs: user.tokensValidAfterTime ? Date.parse(user.tokensValidAfterTime) : 0 });
        rememberAnswer();
        return true;
      },
      (err: unknown) => {
        if ((err as { code?: string }).code === 'auth/user-not-found') {
          rememberStatus(uid, { disabled: false, validAfterMs: Infinity });
          rememberAnswer();
          return true;
        }
        rememberFailure();
        return false;
      }
    );
  const work = atMost(answer, GOOGLE_GIVES_UP_MS)
    .then((inTime) => { if (!inTime) rememberFailure(); return inTime && answer; })
    .finally(() => { asking.delete(uid); });
  asking.set(uid, work);
  return work;
};

const accountStatus = async (uid: string, check: Exclude<RevocationCheck, 'none'>): Promise<AccountStatus> => {
  const known = statusOf(uid);
  const age = known ? Date.now() - known.at : Infinity;
  if (check === 'cached') {
    if (age <= REVOCATION_TTL_MS) return known!.status;
    // Google failed to answer someone moments ago: don't make each new
    // visitor wait to find out the same.
    const wait = isAnswering();
    const work = waitedOnLately() ? null : ask(uid);
    // Just gone stale (someone still here): the answer is for next time.
    if (work && wait && age > 2 * REVOCATION_TTL_MS && !(await atMost(work, GOOGLE_WAIT_MS))) rememberFailure();
  } else {
    if (check === 'required' || !waitedOnLately()) await atMost(ask(uid), GOOGLE_WAIT_MS * 2);
    const now = statusOf(uid);
    if (check === 'required' && (!now || Date.now() - now.at > REVOCATION_TTL_MS)) {
      throw new HttpError(503, "We can't check your sign-in right now. Please try again in a moment.", 'SIGN_IN_CHECK_UNAVAILABLE');
    }
  }
  return statusOf(uid)?.status ?? NO_STATUS;
};

// `checked`: this token's claims, from verifiedNow on the same request, so its
// signature isn't checked twice. The account's status always is.
export const verifyFirebaseIdToken = async (token: string, check: RevocationCheck, checked?: DecodedIdToken): Promise<DecodedIdToken> => {
  const decoded = checked ?? (await checkToken(token));
  if (check === 'none') return decoded;
  const status = await accountStatus(decoded.uid, check);
  if (status.disabled) throw refused('user-disabled', 'The user record is disabled.');
  if (decoded.auth_time * 1000 < status.validAfterMs) throw refused('id-token-revoked', 'The Firebase ID token has been revoked.');
  return decoded;
};
