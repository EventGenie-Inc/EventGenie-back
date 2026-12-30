import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app from '../../src/app.js';
import prisma from '../../src/shared/prisma/prisma.client.js';
import { eventRepository } from '../../src/modules/event/event.repository.js';
import { ticketOrderService } from '../../src/modules/ticket-order/ticket-order.service.js';
import { warmFirebaseKeys } from '../../src/shared/firebase/firebase-token.js';
import { databasePoolConfig, isNoConnectionError, roomForMore, watchAdapter, watchPool } from '../../src/shared/prisma/database-pool.js';
import { view } from '../public-events/helpers.js';

// The real check of a Google token (the rest of the suite mocks it), and an
// account Google has nothing against.
vi.unmock('../../src/shared/firebase/firebase-token.js');
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false }) }) }));

// ─────────────────────────────────────────
//  NO CONNECTION: A QUICK 503, NEVER A HANG (EG-80, Round 3, fix 3)
//
//  Against real pools on the test database, with every connection held.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

const require = createRequire(import.meta.url);
const { Pool } = require('pg') as typeof import('pg');
const { PrismaPg } = require('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg');
const connectionString = process.env['DATABASE_URL_TEST']!;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const close of closing.splice(0)) await close();
});
afterAll(() => prisma.$disconnect());

// A pool of one, whose connection is taken, and one more waiting for it.
const fullPool = async () => {
  await prisma.$queryRaw`SELECT 1`; // the app's own pool is watched from its first use
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 20_000 });
  watchPool(pool as never);
  const held = await pool.connect();
  const waiting = pool.query('SELECT 1');
  closing.push(() => pool.end());
  return { free: async () => { held.release(); await waiting; } };
};

const BUSY = { status: 'error', message: "We're very busy right now. Please try again in a few seconds.", code: 'SERVER_BUSY' };
const UNCERTAIN = { status: 'error', message: "We're very busy right now, so we can't tell whether that went through. Please check before you try again.", code: 'SERVER_BUSY_UNCERTAIN' };

// The two tokens a signed-in browser sends, signed as Google and we sign them
// (Google's public key here is this test's own).
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PROJECT = process.env['FIREBASE_PROJECT_ID']!;
const now = () => Math.floor(Date.now() / 1000);
const idToken = (uid: string, claims: Record<string, unknown> = {}, { key = google.privateKey, kid = 'k1' } = {}) =>
  jwt.sign({ sub: uid, auth_time: now() - 60, iat: now() - 60, exp: now() + 3600, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, ...claims }, key, { algorithm: 'RS256', keyid: kid });
const sessionToken = (uid: string, { secret = process.env['JWT_SECRET']!, ...options }: jwt.SignOptions & { secret?: string } = {}) =>
  jwt.sign({ userId: 'user-1', firebaseUid: uid, email: 'door@test.invalid', role: 'TENANT_ADMIN', tenantId: null }, secret, { expiresIn: '15m', ...options });
const tokens = (session: string, id: string) => ({ 'x-session-token': session, authorization: `Bearer ${id}` });

beforeAll(async () => {
  const pem = google.publicKey.export({ type: 'spki', format: 'pem' });
  const keys = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ k1: pem })));
  await warmFirebaseKeys();
  keys.mockRestore();
});

describe('when requests are already queueing for a connection', () => {
  const ask = (headers: Record<string, string> = {}) => request(app).get('/api/public-events/no-such-event').set(headers).then((res) => ({ status: res.status, res, at: performance.now() }));

  it('a new one waits its turn and is served once the queue clears; health, Paystack’s webhook and the feature flags never wait', async () => {
    const { free } = await fullPool();
    expect(roomForMore()).toBe(0);
    let answered = false;
    const waiting = ask().then((r) => { answered = true; return r; });
    const quick = performance.now();
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).post('/api/payments/webhook').send({})).body.code).not.toBe('SERVER_BUSY');
    expect((await request(app).get('/api/config/features')).status).toBe(200);
    expect(performance.now() - quick).toBeLessThan(1000);
    await sleep(500);
    expect(answered).toBe(false);
    await free();
    expect((await waiting).status).toBe(404);
    expect((await ask()).status).toBe(404);
  });

  it('waits five seconds at most, then a 503 with Retry-After, and newcomers get theirs at once', async () => {
    const { free } = await fullPool();
    const started = performance.now();
    const first = await ask();
    expect([first.status, Math.round((first.at - started) / 1000)]).toEqual([503, 5]);
    expect(first.res.body).toEqual(BUSY);
    expect(first.res.headers['retry-after']).toMatch(/^[1-4]$/);
    // A browser on another origin can read it, and it comes at once.
    const origin = process.env['ALLOWED_ORIGINS']!.split(',')[0]!.trim();
    const fromBrowser = await ask({ origin });
    expect(fromBrowser.status).toBe(503);
    expect(fromBrowser.at - first.at).toBeLessThan(500);
    expect(fromBrowser.res.headers['access-control-allow-origin']).toBe(origin);
    expect(fromBrowser.res.headers['access-control-expose-headers']).toContain('Retry-After');
    // A write refused here was never begun: the same answer, safe to repeat.
    const begun = vi.spyOn(ticketOrderService, 'checkout');
    const write = await request(app).post('/api/ticket-orders/checkout').send({});
    expect([write.status, write.body]).toEqual([503, BUSY]);
    expect(begun).not.toHaveBeenCalled();
    await free();
    await sleep(1000);
    expect((await ask()).status).toBe(404);
  });

  const visit = (name: string, headers: Record<string, string> = {}) => request(app).get(`/api/public-events/${name}`).set(headers);
  const servedInOrder = () => {
    const served: string[] = [];
    vi.spyOn(eventRepository, 'findByShareToken').mockImplementation((async (token: string) => { served.push(token); return null; }) as never);
    return served;
  };

  it('signed-in people go before visitors, visitors in the order they came, and those who left are skipped', async () => {
    const served = servedInOrder();
    const { free } = await fullPool();
    const all: Promise<unknown>[] = [visit('one').then()];
    await sleep(100);
    const gone = visit('gone');
    all.push(gone.then(() => {}, () => {}));
    await sleep(100);
    all.push(visit('two').then());
    await sleep(100);
    all.push(visit('door', tokens(sessionToken('uid-1'), idToken('uid-1'))).then());
    await sleep(100);
    gone.abort();
    await sleep(100);
    await free();
    await Promise.race([Promise.all([all[0], all[2], all[3]]), sleep(4000)]);
    expect(served).toEqual(['door', 'one', 'two']);
  });

  it('only a real sign-in goes first: a made-up, foreign, expired or borrowed token waits with the visitors, in turn', async () => {
    const served = servedInOrder();
    const google = vi.spyOn(globalThis, 'fetch');
    const { free } = await fullPool();
    const [session, id] = [sessionToken('uid-1'), idToken('uid-1')];
    const arriving: [string, Record<string, string>][] = [
      ['visitor', {}],
      ['made-up-session', tokens('any', id)],
      ['foreign-session', tokens(sessionToken('uid-1', { secret: 'another-server-s-secret-0123456789' }), id)],
      ['unsigned-session', tokens(jwt.sign({ firebaseUid: 'uid-1' }, '', { algorithm: 'none' }), id)],
      ['expired-session', tokens(sessionToken('uid-1', { expiresIn: -1 }), id)],
      ['session-only', { 'x-session-token': session }],
      ['made-up-google', tokens(session, 'any')],
      ['foreign-google', tokens(session, idToken('uid-1', {}, { key: stranger.privateKey }))],
      ['unknown-key-google', tokens(session, idToken('uid-1', {}, { key: stranger.privateKey, kid: 'k2' }))],
      ['expired-google', tokens(session, idToken('uid-1', { exp: now() - 1 }))],
      ['other-project-google', tokens(session, idToken('uid-1', { aud: 'another-project' }))],
      ['someone-else', tokens(session, idToken('uid-2'))],
      ['door', tokens(session, id)],
    ];
    const all: Promise<unknown>[] = [];
    for (const [name, headers] of arriving) {
      all.push(visit(name, headers).then());
      await sleep(40);
    }
    await free();
    await Promise.race([Promise.all(all), sleep(4000)]);
    expect(served).toEqual(['door', ...arriving.slice(0, -1).map(([name]) => name)]);
    expect(google).not.toHaveBeenCalled(); // not even for the key we don't have
  });

  it('with Google unreachable the door still goes first, at once', async () => {
    const served = servedInOrder();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    void warmFirebaseKeys(); // the hourly refresh, unanswered
    const { free } = await fullPool();
    const visitor = visit('visitor').then();
    await sleep(100);
    const door = visit('door', tokens(sessionToken('uid-1'), idToken('uid-1'))).then();
    await sleep(100);
    const started = performance.now();
    await free();
    await door;
    expect(performance.now() - started).toBeLessThan(500);
    await visitor;
    expect(served).toEqual(['door', 'visitor']);
  });

  it('tokens are looked at only when it matters who goes first, and a made-up one costs one look', async () => {
    servedInOrder();
    const looks = vi.spyOn(jwt, 'verify');
    await visit('room-for-all', tokens(sessionToken('uid-1'), idToken('uid-1')));
    expect(looks).not.toHaveBeenCalled();
    const { free } = await fullPool();
    const waiting = [visit('visitor').then()];
    await sleep(100);
    expect(looks).not.toHaveBeenCalled();
    waiting.push(visit('made-up', tokens('any', idToken('uid-1'))).then());
    await sleep(100);
    expect(looks).toHaveBeenCalledTimes(1);
    await free();
    await Promise.all(waiting);
  });

  it('once inside, a real sign-in’s signatures are not checked again, and a made-up one is refused as ever', async () => {
    const looks = vi.spyOn(jwt, 'verify');
    const events = (headers: Record<string, string>) => request(app).get('/api/events').set(headers).then((res) => [res.status, res.body.message]);
    const real = () => events(tokens(sessionToken('uid-1'), idToken('uid-1')));
    // As far as someone gets who is nobody in our own database.
    const letIn = [401, 'User not found in platform'];
    expect(await real()).toEqual(letIn);
    expect(looks).toHaveBeenCalledTimes(2);
    const { free } = await fullPool();
    const waited = [real(), events(tokens('any', idToken('uid-1')))];
    await sleep(100);
    expect(looks).toHaveBeenCalledTimes(2 + 2 + 1);
    await free();
    expect(await Promise.all(waited)).toEqual([letIn, [401, 'Invalid session token. Please log in again.']]);
    expect(looks).toHaveBeenCalledTimes(2 + 2 + 1 + 2); // only the made-up one, by authenticate
  });
});

describe('a request already inside that gets no connection', () => {
  // As production's client: Prisma's adapter over a pool of its own.
  const clientOf = (max: number, waitMs: number) => {
    const client = new PrismaClient({ adapter: watchAdapter(new PrismaPg({ connectionString, max, connectionTimeoutMillis: waitMs })) });
    closing.push(() => client.$disconnect());
    return client;
  };

  it.each([
    ['a query', (c: PrismaClient) => c.tenant.count()],
    ['a transaction', (c: PrismaClient) => c.$transaction((tx) => tx.tenant.count(), { maxWait: 10_000, timeout: 15_000 })],
    ['a transaction with a short wait of its own', (c: PrismaClient) => c.$transaction((tx) => tx.tenant.count(), { maxWait: 200 })],
  ])('%s fails after the wait, as “no connection”, and is answered 503 with Retry-After', async (_what, run) => {
    const client = clientOf(1, 700);
    let free!: () => void;
    const holding = client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      await new Promise<void>((resolve) => { free = resolve; });
    }, { timeout: 30_000 });
    while (!free) await sleep(20);

    const started = performance.now();
    const err = await run(client).then(() => null, (e: unknown) => e);
    const took = performance.now() - started;
    free();
    await holding;
    expect(took).toBeLessThan(2000);
    expect(isNoConnectionError(err), String(err)).toBe(true);

    vi.spyOn(eventRepository, 'findByShareToken').mockRejectedValue(err);
    const res = await view('anything');
    expect([res.status, res.body]).toEqual([503, BUSY]);
    expect(res.headers['retry-after']).toMatch(/^[1-4]$/);
    // A write that got this far may have been done: its own code and words.
    vi.spyOn(ticketOrderService, 'checkout').mockRejectedValue(err);
    const write = await request(app).post('/api/ticket-orders/checkout').send({});
    expect([write.status, write.body]).toEqual([503, UNCERTAIN]);
    expect(write.headers['retry-after']).toMatch(/^[1-4]$/);
  });

  it('any other failure is still a 500', async () => {
    expect(isNoConnectionError(new Error('Transaction API error: Transaction already closed'))).toBe(false);
    vi.spyOn(eventRepository, 'findByShareToken').mockRejectedValue(new Error('broken'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await view('anything')).status).toBe(500);
  });
});

describe('the pool', () => {
  it('has a limit on waiting, and refuses a setting it can’t use', () => {
    expect(databasePoolConfig()).toEqual({ max: 20, connectionTimeoutMillis: 5000 });
    vi.stubEnv('DATABASE_POOL_MAX', '35');
    expect(databasePoolConfig().max).toBe(35);
    vi.stubEnv('DATABASE_POOL_MAX', 'lots');
    expect(() => databasePoolConfig()).toThrow('DATABASE_POOL_MAX must be a whole number');
  });
});
