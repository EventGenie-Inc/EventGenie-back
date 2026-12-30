import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ─────────────────────────────────────────
//  FIREBASE TOKENS CHECKED HERE (EG-80, Round 3, fix 5)
//
//  The real verifier (the rest of the suite mocks it, tests/setup.ts), with
//  Google's two answers under the test's control: its public keys (fetch)
//  and an account's status (getUser).
// ─────────────────────────────────────────

const { getUser } = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.unmock('../../src/shared/firebase/firebase-token.js');
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser, updateUser: vi.fn(async () => {}), revokeRefreshTokens: vi.fn(async () => {}) }) }));

const PROJECT = process.env['FIREBASE_PROJECT_ID']!;
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = google.publicKey.export({ type: 'spki', format: 'pem' }) as string;
const seconds = () => Math.floor(Date.now() / 1000);
const token = (claims: Record<string, unknown> = {}, { kid = 'k1', key = google.privateKey as crypto.KeyObject } = {}) =>
  jwt.sign({ auth_time: seconds() - 60, iat: seconds() - 60, exp: seconds() + 3600, sub: 'uid-1', aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, ...claims }, key, { algorithm: 'RS256', keyid: kid });

const never = () => new Promise<never>(() => {});
const minutes = (n: number) => n * 60_000;
let keysAnswer: () => Promise<Response>;
let fetches: ReturnType<typeof vi.fn>;
let realFetch: typeof fetch;

// A fresh copy each time: it keeps the keys and what it learnt in memory.
const load = async () => {
  vi.resetModules();
  const verifier = await import('../../src/shared/firebase/firebase-token.js');
  const status = await import('../../src/shared/firebase/firebase-account-status.util.js');
  return { ...verifier, ...status };
};
const timed = async <T>(work: Promise<T>) => {
  const started = performance.now();
  const outcome = await work.then((value) => ({ value, code: null }), (err: { code?: string }) => ({ value: null, code: err.code ?? String(err) }));
  return { ...outcome, ms: performance.now() - started };
};

beforeEach(() => {
  realFetch = globalThis.fetch;
  keysAnswer = async () => new Response(JSON.stringify({ k1: pem }), { headers: { 'cache-control': 'public, max-age=3600' } });
  fetches = vi.fn(async () => keysAnswer());
  globalThis.fetch = fetches as never;
  getUser.mockReset().mockResolvedValue({ disabled: false, tokensValidAfterTime: undefined });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('whose token it is, for the line at the door', () => {
  it('says so from the keys it has, at once; anything else is nobody, and Google is never asked', async () => {
    const { verifiedNow, warmFirebaseKeys } = await load();
    expect(verifiedNow(token())).toBeNull(); // no keys yet
    expect(fetches).not.toHaveBeenCalled();
    await warmFirebaseKeys();
    keysAnswer = never;
    expect(verifiedNow(token())?.uid).toBe('uid-1');
    const others = [
      token({}, { key: stranger.privateKey }),
      token({}, { kid: 'k2', key: stranger.privateKey }),
      token({ exp: seconds() - 1 }),
      token({ aud: 'another-project' }),
      token({ iss: 'https://securetoken.google.com/another-project' }),
      token({ sub: '' }),
      jwt.sign({ sub: 'uid-1' }, '', { algorithm: 'none' }),
      'not a token',
      '',
    ];
    expect(others.map(verifiedNow)).toEqual(others.map(() => null));
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(getUser).not.toHaveBeenCalled();
  });

  it('the server fetches the keys as it starts and every hour after', () => {
    const server = readFileSync(new URL('../../src/server.ts', import.meta.url), 'utf8');
    expect(server).toMatch(/void warmFirebaseKeys\(\);\s+setInterval\(\(\) => void warmFirebaseKeys\(\), KEY_REFRESH_MS\)\.unref\(\);/);
  });
});

describe('Google is not asked per request', () => {
  it('a hundred requests from one person: its keys once, their account once', async () => {
    const { verifyFirebaseIdToken } = await load();
    for (let i = 0; i < 100; i++) expect((await verifyFirebaseIdToken(token(), 'cached')).uid).toBe('uid-1');
    expect(fetches).toHaveBeenCalledTimes(1);
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('Google unreachable once we have its keys: known people are let in without waiting, strangers after one short wait', async () => {
    const { verifyFirebaseIdToken, warmFirebaseKeys } = await load();
    await warmFirebaseKeys();
    await verifyFirebaseIdToken(token(), 'cached');
    keysAnswer = never;
    getUser.mockImplementation(never);
    const known = await timed(verifyFirebaseIdToken(token(), 'cached'));
    expect([known.code, known.ms < 100]).toEqual([null, true]);
    const stranger1 = await timed(verifyFirebaseIdToken(token({ sub: 'uid-2' }), 'cached'));
    expect(stranger1.code).toBeNull();
    expect(stranger1.ms).toBeLessThan(4_000);
    // Its silence is noticed: nobody waits a second time, that person or the
    // next, now or once it is worth asking again.
    const calls0 = getUser.mock.calls.length;
    for (const sub of ['uid-2', 'uid-5', 'uid-2']) expect((await timed(verifyFirebaseIdToken(token({ sub }), 'cached'))).ms).toBeLessThan(100);
    expect(getUser).toHaveBeenCalledTimes(calls0);
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'uid-2' }), 'fresh'))).ms).toBeLessThan(100);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31_000);
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'uid-6' }), 'cached'))).ms).toBeLessThan(100);
    expect(getUser).toHaveBeenCalledTimes(calls0 + 1);
    // Back: what it says counts again, and strangers are asked about first.
    vi.setSystemTime(Date.now() + 31_000);
    getUser.mockResolvedValue({ disabled: true, tokensValidAfterTime: undefined });
    await verifyFirebaseIdToken(token({ sub: 'uid-7' }), 'cached');
    await new Promise((r) => setTimeout(r, 20));
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'uid-8' }), 'cached'))).code).toBe('auth/user-disabled');
    // Google refusing: noticed, and nobody else waits for a while.
    getUser.mockRejectedValue(Object.assign(new Error('down'), { code: 'app/network-error' }));
    await verifyFirebaseIdToken(token({ sub: 'uid-3' }), 'cached');
    const calls = getUser.mock.calls.length;
    const next = await timed(verifyFirebaseIdToken(token({ sub: 'uid-4' }), 'cached'));
    expect([next.code, next.ms < 100, getUser.mock.calls.length]).toEqual([null, true, calls]);
  });

  it('five minutes on, their status is asked again without anyone waiting for it; the keys outlive an outage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { verifyFirebaseIdToken } = await load();
    await verifyFirebaseIdToken(token(), 'cached');
    keysAnswer = async () => { throw new Error('down'); };
    getUser.mockImplementation(never);
    vi.setSystemTime(Date.now() + minutes(6));
    const stale = await timed(verifyFirebaseIdToken(token(), 'cached'));
    expect([stale.code, stale.ms < 100]).toEqual([null, true]);
    expect(getUser).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + minutes(120)); // past the keys' own age
    getUser.mockResolvedValue({ disabled: false });
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'uid-9' }), 'none'))).code).toBeNull();
  });
});

describe('who is refused', () => {
  it.each([
    ['unsigned', () => jwt.sign({ sub: 'uid-1', aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, auth_time: 1, exp: seconds() + 99 }, '', { algorithm: 'none', keyid: 'k1' }), 'auth/argument-error'],
    ['signed by somebody else', () => token({}, { key: stranger.privateKey }), 'auth/argument-error'],
    ['signed with the public key as a password', () => { const h = Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'k1' })).toString('base64url'); const b = token().split('.')[1]!; return `${h}.${b}.${crypto.createHmac('sha256', pem).update(`${h}.${b}`).digest('base64url')}`; }, 'auth/argument-error'],
    ['for another project', () => token({ aud: 'other', iss: 'https://securetoken.google.com/other' }), 'auth/argument-error'],
    ['meant for another project', () => token({ aud: 'other' }), 'auth/argument-error'],
    ['from another issuer', () => token({ iss: 'https://accounts.example' }), 'auth/argument-error'],
    ['expired', () => token({ exp: seconds() - 5 }), 'auth/id-token-expired'],
    ['with no subject', () => token({ sub: '' }), 'auth/argument-error'],
    ['not a token', () => 'hello', 'auth/argument-error'],
  ])('%s', async (_what, make, code) => {
    const { verifyFirebaseIdToken } = await load();
    expect((await timed(verifyFirebaseIdToken(make(), 'cached'))).code).toBe(code);
    expect(getUser).not.toHaveBeenCalled();
  });

  it('revoked, disabled or deleted at Google', async () => {
    const { verifyFirebaseIdToken } = await load();
    getUser.mockResolvedValueOnce({ disabled: false, tokensValidAfterTime: new Date().toUTCString() });
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'a' }), 'cached'))).code).toBe('auth/id-token-revoked');
    getUser.mockResolvedValueOnce({ disabled: true });
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'b' }), 'cached'))).code).toBe('auth/user-disabled');
    getUser.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'auth/user-not-found' }));
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'c' }), 'cached'))).code).toBe('auth/id-token-revoked');
  });

  it('suspended, or their sessions ended, here: from the next request, though Google was asked a moment ago', async () => {
    const { verifyFirebaseIdToken, suspendFirebaseAccount, revokeFirebaseSessions } = await load();
    await verifyFirebaseIdToken(token({ sub: 'a' }), 'cached');
    await verifyFirebaseIdToken(token({ sub: 'b' }), 'cached');
    await suspendFirebaseAccount('a');
    await revokeFirebaseSessions('b');
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'a' }), 'cached'))).code).toBe('auth/user-disabled');
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'b' }), 'cached'))).code).toBe('auth/id-token-revoked');
    // Signed in again since: let in.
    expect((await timed(verifyFirebaseIdToken(token({ sub: 'b', auth_time: seconds() + 1 }), 'cached'))).code).toBeNull();
  });

  it('known already from the door: the signature is not checked again, the account is', async () => {
    const { verifyFirebaseIdToken, verifiedNow, warmFirebaseKeys, suspendFirebaseAccount } = await load();
    await warmFirebaseKeys();
    const mine = token({ sub: 'a' });
    const checked = verifiedNow(mine)!;
    const looks = vi.spyOn(jwt, 'verify');
    expect(await verifyFirebaseIdToken(mine, 'cached', checked)).toBe(checked);
    await suspendFirebaseAccount('a');
    expect((await timed(verifyFirebaseIdToken(mine, 'cached', checked))).code).toBe('auth/user-disabled');
    expect(looks).not.toHaveBeenCalled();
  });

  it('a new session from a remembered device needs Google’s answer; a refresh does not', async () => {
    const { verifyFirebaseIdToken } = await load();
    getUser.mockRejectedValue(Object.assign(new Error('down'), { code: 'app/network-error' }));
    expect((await timed(verifyFirebaseIdToken(token(), 'required'))).code).toBe('SIGN_IN_CHECK_UNAVAILABLE');
    expect((await timed(verifyFirebaseIdToken(token(), 'fresh'))).code).toBeNull();
  });

  it('made-up key ids don’t have us call Google each time; with no keys at all it is our trouble, 503', async () => {
    const first = await load();
    await first.verifyFirebaseIdToken(token(), 'none');
    for (let i = 0; i < 20; i++) expect((await timed(first.verifyFirebaseIdToken(token({}, { kid: `made-up-${i}` }), 'none'))).code).toBe('auth/argument-error');
    expect(fetches).toHaveBeenCalledTimes(1);
    keysAnswer = async () => new Response('no', { status: 500 });
    const second = await load();
    expect((await timed(second.verifyFirebaseIdToken(token(), 'none'))).code).toBe('SIGN_IN_CHECK_UNAVAILABLE');
  });
});
