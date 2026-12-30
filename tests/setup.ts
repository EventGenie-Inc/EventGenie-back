import { vi, beforeEach } from 'vitest';
import dotenv from 'dotenv';
import { fakeCloudinary, installFakeCloudinary } from './helpers/fake-cloudinary.js';
import { fakeSms } from './helpers/fake-sms.js';
import { fakePaystack, installFakePaystack } from './helpers/fake-paystack.js';
import { setSmsProviderForTests } from '../src/shared/messaging/sms-provider.js';

// ─────────────────────────────────────────
//  NODE_ENV=test — set here, not just in the npm script, so it is true
//  the instant this file (a setupFile, guaranteed to run before the test
//  file's own imports) executes. src/shared/prisma/prisma.client.ts and
//  prisma.config.ts both key off this to route to DATABASE_URL_TEST —
//  see prisma.client.ts's own comment on why that separation is
//  load-bearing (dev and prod share one Neon endpoint today).
//
//  PRISMA_TEST_ADAPTER=pg — the ONLY place this repo ever sets it.
//  prisma.client.ts checks for exactly this value (alongside
//  NODE_ENV === 'test') to route to a plain TCP connection
//  (@prisma/adapter-pg) instead of Neon's WebSocket driver for the
//  reasons explained there — a WebSocket that this environment
//  occasionally drops mid-query, and a suspend-after-idle Free-tier
//  Neon branch. Nothing else in this repo — not .env, not
//  prisma.config.ts, not package.json's scripts — ever sets this
//  variable, which is what makes `npm run dev`/`npm start`/production
//  provably unable to reach the pg branch: the flag they'd need is
//  simply never defined in their process.
// ─────────────────────────────────────────
process.env.NODE_ENV = 'test';
process.env.PRISMA_TEST_ADAPTER = 'pg';

// ─────────────────────────────────────────
//  FEATURE FLAGS — every feature ON, whatever .env says.
//
//  .env's FEATURES_DISABLED is the developer's own launch-mode setup
//  (e.g. ticketing and sms off), and a test must not pass or fail by it.
//  Set here, before any test file's imports, so dotenv (which never
//  overwrites a variable that already exists, an empty one included)
//  leaves it alone. A test that needs a flag off sets it itself with
//  vi.stubEnv('FEATURES_DISABLED', …); vi.unstubAllEnvs() comes back here.
// ─────────────────────────────────────────
process.env.FEATURES_DISABLED = '';

// ─────────────────────────────────────────
//  ADMIN EMAILS (Round 7b, ticket 17) — every admin notification goes to
//  ADMIN_EMAIL, ADMIN_CC_EMAILS in CC (admin-recipients.util.ts). Fixed here
//  so a developer's .env can't change who the suite emails; a test of the
//  CC stubs it with vi.stubEnv.
// ─────────────────────────────────────────
process.env.ADMIN_EMAIL = 'admin@e-velope.co.za';
process.env.ADMIN_CC_EMAILS = '';
process.env.PAYMENTS_ALERT_EMAIL = '';

// ─────────────────────────────────────────
//  EMAIL PACING — invitations and reminders go one Resend call per email,
//  paced (email.engine.ts's sendEmailsPaced, 6 a second in production).
//  Resend is mocked here, so the suite doesn't wait on that pace; the test
//  of the pacing itself (tests/email/paced-sending.test.ts) stubs a real
//  rate. Set before dotenv, so a developer's .env can't slow the suite.
// ─────────────────────────────────────────
process.env.EMAIL_SENDS_PER_SECOND = '1000';

// The public event page keeps nothing between requests here (EG-80, Round 3):
// a test sees its own change at once. The cache's own tests set a time.
process.env.PUBLIC_EVENT_CACHE_MS = '0';

// ─────────────────────────────────────────
//  SMS — no test ever reaches SMSPortal: every text goes to the fake
//  provider (tests/helpers/fake-sms.ts), installed below and reset before
//  every test. Test mode is forced on and the pace lifted, before dotenv,
//  so a developer's .env (SMSPORTAL_TEST_MODE=false, say) changes nothing
//  here. The test of the SMSPortal provider itself stubs fetch.
// ─────────────────────────────────────────
process.env.SMSPORTAL_TEST_MODE = 'true';
process.env.SMS_SENDS_PER_SECOND = '1000';

// ─────────────────────────────────────────
//  STORAGE — every new file's path starts with STORAGE_ENV, which the
//  server refuses to start without. Tests use dev's, whatever .env says,
//  and Cloudinary itself is the in-memory fake (tests/helpers/
//  fake-cloudinary.ts): no test ever reaches a real account. Reset before
//  every test. STORAGE_NOTIFICATION_URL is left unset, as on a laptop:
//  sizes are measured with explicit at save unless a test stubs it.
// ─────────────────────────────────────────
process.env.STORAGE_ENV = 'dev';
process.env.STORAGE_NOTIFICATION_URL = '';
// The guide's videos in the main account, unless a test sets its own.
process.env.GUIDE_CLOUDINARY_CLOUD_NAME = '';
process.env.GUIDE_CLOUDINARY_API_KEY = '';
process.env.GUIDE_CLOUDINARY_API_SECRET = '';
process.env.GUIDE_VIDEO_MAX_MB = '';
installFakeCloudinary();

// ─────────────────────────────────────────
//  PAYSTACK — no test ever reaches Paystack, test mode included: every
//  request to api.paystack.co goes to the in-memory fake
//  (tests/helpers/fake-paystack.ts), reset before every test. Retries wait
//  1 ms instead of half a second, before dotenv, so .env can't slow them.
//  A test file that vi.mocks paystack.client.js keeps doing so.
// ─────────────────────────────────────────
process.env.PAYSTACK_RETRY_DELAY_MS = '1';
installFakePaystack();

// ─────────────────────────────────────────
//  CHECK-IN QR CODES — signed with a fixed test key, set before dotenv so a
//  developer's .env can't change it (check-in-pass-token.util.ts). A test of
//  another key or of a missing one stubs it itself.
// ─────────────────────────────────────────
process.env.CHECKIN_QR_SECRET = 'test-checkin-qr-secret-0123456789abcdefghijkl';

// ─────────────────────────────────────────
//  A STALLED DATABASE QUERY FAILS, IT DOESN'T WAIT.
//
//  query_timeout on the test database's URL, which the test-only pg pool in
//  prisma.client.ts reads: pg copies URL parameters into its connection
//  config. It's a client-side timer, so a dropped connection the server
//  never answers on fails with "Query read timeout" in 30 seconds instead
//  of hanging the run; no legitimate query here takes more than a few.
//  (Connecting already has a 15-second limit, in that pool's own config.)
//  statement_timeout can't be set this way: Neon's pooler silently ignores
//  it in the URL and refuses it in `options`. Only the test URL changes;
//  the isolation guard compares hosts, which this leaves alone. dotenv is
//  loaded here first, so .env's value is the one extended; it never
//  overwrites a variable that already exists (FEATURES_DISABLED above).
// ─────────────────────────────────────────
export const TEST_QUERY_TIMEOUT_MS = 30_000;

dotenv.config({ quiet: true });
if (process.env.DATABASE_URL_TEST) {
  const testUrl = new URL(process.env.DATABASE_URL_TEST);
  testUrl.searchParams.set('query_timeout', String(TEST_QUERY_TIMEOUT_MS));
  process.env.DATABASE_URL_TEST = testUrl.toString();
}

// ─────────────────────────────────────────
//  FIREBASE ADMIN — stubbed at ONE boundary: verifyIdToken.
//
//  Every real call site (auth.service.ts's verifyFirebaseToken and
//  verifyFirebaseTokenStrict, auth.middleware.ts's inline call) goes
//  through `getAuth(firebaseAdmin).verifyIdToken(...)`, imported from
//  'firebase-admin/auth'. Mocking that one module here — not each call
//  site individually, and not by refactoring production code to accept
//  an injected verifier — means the suite exercises the REAL
//  auth.service.ts/auth.middleware.ts source, unmodified, with only the
//  actual network call to Google intercepted.
//
//  mockVerifyIdToken is a single shared vi.fn() — individual tests
//  import it and configure per-call behaviour with
//  mockResolvedValueOnce/mockRejectedValueOnce. Reset before every test
//  so one test's configuration can never leak into the next.
//
//  firebase-admin/app (src/shared/firebase/firebase.admin.ts) is NOT
//  mocked — it only constructs a local SDK app object from .env
//  credentials already present for dev, no network call at import time,
//  so it is harmless to let it run for real.
// ─────────────────────────────────────────
export const mockVerifyIdToken = vi.fn();

// EG-80, Round 3: tokens are verified in firebase-token.ts, not by the SDK.
// Every caller goes through its one function, which here asks the same mock,
// with the SDK's old arguments (true: revocation is checked). The real one is
// tested in tests/auth/eg-80-firebase-token.test.ts.
vi.mock('../src/shared/firebase/firebase-token.js', async (original) => ({
  ...(await original<typeof import('../src/shared/firebase/firebase-token.js')>()),
  verifyFirebaseIdToken: (token: string, check: string) => (check === 'none' ? mockVerifyIdToken(token) : mockVerifyIdToken(token, true)),
}));

// Added for Part 5 (Trusted Devices Hardening batch): testing
// forgotPassword requires these two, since it also calls
// getAuth(firebaseAdmin) — same mocked module, same "one boundary."
// Part 1/2/3/4's tests never touch these; they stay undefined-safe
// (mockReset(), not a fixed default) so nothing accidentally depends on
// a default success.
export const mockGetUserByEmail = vi.fn();
export const mockGeneratePasswordResetLink = vi.fn();
// Ticket 14, Round 4: a seat-drop lockout revokes the member's sessions
// (revokeFirebaseSessions). Resolves undefined after mockReset.
export const mockRevokeRefreshTokens = vi.fn();

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    verifyIdToken: mockVerifyIdToken,
    getUserByEmail: mockGetUserByEmail,
    generatePasswordResetLink: mockGeneratePasswordResetLink,
    revokeRefreshTokens: mockRevokeRefreshTokens,
  }),
}));

// forgotPassword also sends a real email via Resend regardless of outcome
// (errors there are swallowed — see auth.service.ts). Stubbed for the
// same reason as Firebase: no real third-party network call from this
// suite. Defaults to a successful send so tests that don't care about
// email delivery specifically don't need to configure it themselves.
export const mockResendSend = vi.fn();

// Resend's batch endpoint (email.engine.ts's sendEmailBatch): guest emails
// to more than one recipient go out up to 100 per call. Defaults to every
// email in the batch accepted, in permissive mode (errors: [] means none
// refused). Tests read what was sent through tests/helpers/sent-emails.ts,
// which covers both endpoints.
export const mockResendBatchSend = vi.fn();
export const acceptWholeBatch = async (payload: unknown[]) => ({
  data: { data: payload.map((_, i) => ({ id: `batch-${i}` })), errors: [] },
  error: null,
});

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mockResendSend };
    batch = { send: mockResendBatchSend };
  },
}));

beforeEach(() => {
  fakeCloudinary.reset();
  fakePaystack.reset();
  fakeSms.reset();
  setSmsProviderForTests(fakeSms.provider);
  mockVerifyIdToken.mockReset();
  mockGetUserByEmail.mockReset();
  mockGeneratePasswordResetLink.mockReset();
  mockRevokeRefreshTokens.mockReset();
  mockResendSend.mockReset();
  mockResendSend.mockResolvedValue({ data: { id: 'test' }, error: null });
  mockResendBatchSend.mockReset();
  mockResendBatchSend.mockImplementation(acceptWholeBatch);
});
