import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import * as Sentry from '@sentry/node';
import type { ErrorEvent, EventHint } from '@sentry/node';
import app, { CORS_REFUSED_MESSAGE } from '../../src/app.js';
import { buildSentryOptions } from '../../src/shared/monitoring/sentry.config.js';
import {
  MALFORMED_JSON_CODE, MALFORMED_JSON_MESSAGE,
  REQUEST_TOO_LARGE_CODE, REQUEST_TOO_LARGE_MESSAGE, REQUEST_BODY_LIMIT_MB,
} from '../../src/shared/middleware/body-parse-errors.middleware.js';

// ─────────────────────────────────────────
//  REFUSALS BEFORE ANY ROUTE — malformed JSON, an oversized body and a
//  CORS-refused origin
//
//  All used to fall through to the global handler as plain errors: a 500
//  with the generic message, reported to Sentry as if the server had
//  failed. They are the client's problem: a coded 400, a coded 413 and a
//  403, none reported. A real Sentry client records what it would send (nothing
//  leaves the process), as in tests/monitoring/error-capture.test.ts.
// ─────────────────────────────────────────

const captured: ErrorEvent[] = [];

beforeAll(() => {
  const options = buildSentryOptions('https://public@o0.ingest.sentry.io/0');
  const productionBeforeSend = options.beforeSend as (event: ErrorEvent, hint: EventHint) => ErrorEvent | null;
  Sentry.init({
    ...options,
    beforeSend: (event, hint) => {
      const out = productionBeforeSend(event, hint);
      if (out) captured.push(out);
      return null;
    },
  });
});

afterAll(async () => {
  await Sentry.close();
  Sentry.getCurrentScope().setClient(undefined);
});

beforeEach(() => {
  captured.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const settle = () => Sentry.flush(2000);

describe('malformed JSON', () => {
  it('is a 400 with a clear message and a code, not reported', async () => {
    const res = await request(app)
      .post('/api/rsvp/submit')
      .set('Content-Type', 'application/json')
      .send('{"token": "abc", "attending": tru');
    await settle();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ status: 'error', message: MALFORMED_JSON_MESSAGE, code: MALFORMED_JSON_CODE });
    expect(MALFORMED_JSON_CODE).toBe('MALFORMED_JSON');
    // The parser's own message quotes the body; none of it comes back.
    expect(JSON.stringify(res.body)).not.toContain('tru');
    expect(captured).toEqual([]);
  });
});

describe('a body over the limit', () => {
  // Just over the parsers' limit, in a body that is otherwise valid.
  const filler = 'x'.repeat(REQUEST_BODY_LIMIT_MB * 1024 * 1024);

  it('JSON: is a 413 with a clear message and a code, not reported', async () => {
    const res = await request(app)
      .post('/api/rsvp/submit')
      .set('Content-Type', 'application/json')
      .send(`{"token":"${filler}"}`);
    await settle();

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ status: 'error', message: REQUEST_TOO_LARGE_MESSAGE, code: REQUEST_TOO_LARGE_CODE });
    expect(REQUEST_TOO_LARGE_CODE).toBe('REQUEST_TOO_LARGE');
    expect(REQUEST_TOO_LARGE_MESSAGE).toBe('The request is too large. It must be 10MB or smaller.');
    expect(captured).toEqual([]);
  });

  it('URL-encoded: the same 413', async () => {
    const res = await request(app)
      .post('/api/rsvp/submit')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(`token=${filler}`);
    await settle();

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ status: 'error', message: REQUEST_TOO_LARGE_MESSAGE, code: REQUEST_TOO_LARGE_CODE });
    expect(captured).toEqual([]);
  });
});

describe('CORS', () => {
  it('refuses an origin outside the allowlist with a 403, not reported', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://not-allowed.example');
    await settle();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ status: 'error', message: CORS_REFUSED_MESSAGE });
    expect(captured).toEqual([]);
  });

  it('control: no Origin header is still let through', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });

  // Each environment's frontend is allowed through FRONTEND_BASE_URL alone,
  // so a new environment (staging) needs no ALLOWED_ORIGINS entry of its own.
  it.each([
    ['dev', 'https://dev.e-velope.co.za'],
    ['staging', 'https://staging.e-velope.co.za'],
    ['prod', 'https://www.e-velope.co.za'],
  ])("allows the %s frontend's own origin when FRONTEND_BASE_URL is it, with ALLOWED_ORIGINS leaving it out", async (_, site) => {
    vi.stubEnv('FRONTEND_BASE_URL', `${site}/`); // a trailing slash isn't part of an origin
    vi.stubEnv('ALLOWED_ORIGINS', 'http://localhost:4200');

    const res = await request(app).get('/health').set('Origin', site);

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(site);
  });

  it("control: with FRONTEND_BASE_URL on staging, another environment's site is still refused, and ALLOWED_ORIGINS still allowed", async () => {
    vi.stubEnv('FRONTEND_BASE_URL', 'https://staging.e-velope.co.za');
    vi.stubEnv('ALLOWED_ORIGINS', 'http://localhost:4200');

    const other = await request(app).get('/health').set('Origin', 'https://dev.e-velope.co.za');
    expect(other.status).toBe(403);
    expect(other.body).toEqual({ status: 'error', message: CORS_REFUSED_MESSAGE });

    const listed = await request(app).get('/health').set('Origin', 'http://localhost:4200');
    expect(listed.status).toBe(200);
    expect(listed.headers['access-control-allow-origin']).toBe('http://localhost:4200');
  });

  // What a browser asks before a scan at the door (EG-80). Left to itself it
  // forgets the answer after 5 seconds, so it asked again before nearly every
  // request.
  const askFirst = (origin: string) => request(app)
    .options('/api/events/any-event/check-in/scan')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'authorization,content-type,x-session-token');

  it('a browser may remember for ten minutes that our site can send a request', async () => {
    vi.stubEnv('FRONTEND_BASE_URL', 'https://www.e-velope.co.za');

    const res = await askFirst('https://www.e-velope.co.za');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-max-age']).toBe('600');
    expect(res.headers['access-control-allow-origin']).toBe('https://www.e-velope.co.za');
    expect(res.headers['access-control-allow-methods']).toContain('POST');
    expect(res.headers['access-control-allow-headers']).toBe('authorization,content-type,x-session-token');
  });

  it('a site taken off the list is refused at once, though its browsers may still remember a yes', async () => {
    vi.stubEnv('FRONTEND_BASE_URL', 'https://www.e-velope.co.za');
    vi.stubEnv('ALLOWED_ORIGINS', 'https://old.e-velope.co.za');
    expect((await askFirst('https://old.e-velope.co.za')).headers['access-control-max-age']).toBe('600');

    vi.stubEnv('ALLOWED_ORIGINS', '');
    const scan = await request(app).post('/api/events/any-event/check-in/scan').set('Origin', 'https://old.e-velope.co.za').send({});
    expect([scan.status, scan.body.message]).toEqual([403, CORS_REFUSED_MESSAGE]);
    // Asked again, the answer is no, with nothing to remember.
    const asked = await askFirst('https://old.e-velope.co.za');
    expect(asked.status).toBe(403);
    expect(asked.headers['access-control-max-age']).toBeUndefined();
  });
});

describe('control', () => {
  it('Sentry is really live in this file (so "nothing captured" above means something)', async () => {
    expect(Sentry.isInitialized()).toBe(true);
    Sentry.captureException(new Error('control capture'));
    await settle();
    expect(captured).toHaveLength(1);
  });
});
