import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { hashToken } from '../../modules/auth/device-token.util.js';
import { normalizeEmail } from '../utils/email.util.js';
import {
  GUEST_DOCUMENT_UPLOADS_PER_INVITE_PER_5_MIN,
  MEMORY_HUB_GUEST_UPLOAD_REQUESTS_PER_5_MIN,
} from '../../modules/upload/upload-constants.js';

// ─────────────────────────────────────────
//  RATE LIMITERS — AUTH ENDPOINTS
//
//  Purpose-specific limiters, not one generic
//  one — each endpoint has a different risk
//  profile. In-memory store (express-rate-limit
//  default): valid only as long as this backend
//  runs as a single instance. If it's ever scaled
//  horizontally, swap in a shared store (e.g.
//  rate-limit-redis) or the limits become
//  per-instance and effectively looser than
//  configured.
// ─────────────────────────────────────────

// Forgot password — most sensitive, no auth barrier at all.
// Keyed by IP (default). Deliberately strict.
export const forgotPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 requests per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    message: 'Too many password reset requests. Please try again later.',
  },
});

// Forgot password — second layer, keyed by the submitted email
// rather than IP. Guards against a targeted-harassment scenario
// (repeatedly triggering real reset emails to one victim from
// varied IPs, which the IP limiter above wouldn't catch). Uses the
// same response message as the IP limiter so a 429 here reveals
// nothing about whether the email is real vs. just IP-rate-limited.
//
// Keyed by the SHA-256 of the normalised email, never the address. A
// request with no usable email falls back to its IP through
// ipKeyGenerator, like publicRegistrationEmailKey: it used to share one
// 'unknown' bucket with every other such request from anywhere, so three
// of them in 15 minutes refused the next one for everybody.
export const forgotPasswordEmailKey = (body: unknown, ipKey: string): string => {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['email'] : undefined;
  return typeof raw === 'string' && raw.trim()
    ? `forgot-email:${hashToken(normalizeEmail(raw))}`
    : `forgot-email-ip:${ipKey}`;
};

export const forgotPasswordEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => forgotPasswordEmailKey(req.body, ipKeyGenerator(req.ip ?? 'unknown')),
  message: {
    status: 'error',
    message: 'Too many password reset requests. Please try again later.',
  },
});

// Request OTP — Firebase-token-authenticated but still limited,
// to prevent inbox-spamming a real account (stolen token, or just
// repeated calls).
export const requestOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    message: 'Too many verification code requests. Please try again later.',
  },
});

// Verify OTP — allow enough attempts for genuine typos, but cap
// well below what makes brute-forcing a 6-digit code practical.
export const verifyOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    message: 'Too many verification attempts. Please request a new code.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — TRUSTED DEVICES (exchange-session / logout)
//
//  exchange-session is public (no session token exists yet — that's the
//  entire point) and, by design, called on every ordinary page load, not
//  just at login — closer in call pattern to a hot read endpoint than to
//  request-otp/verify-otp above. The device token itself is 256 random
//  bits (device-token.util.ts) — brute-forcing the VALUE is infeasible
//  regardless of any rate limit reachable here — so these two limiters
//  guard against different, more realistic costs instead: hammering the
//  endpoint's own Firebase Admin SDK call (verifyIdToken with
//  checkRevoked is a real round trip to Google, a genuine per-request
//  cost, not free like checking a JWT signature locally), and bounding
//  how many attempts one specific device-token VALUE gets regardless of
//  how many different IPs try it (the IP limiter alone wouldn't catch a
//  credential — stolen or merely guessed — being hammered from many
//  sources).
//
//  Both count ONLY FAILED attempts (skipSuccessfulRequests) — Trusted
//  Devices Hardening batch. The job of both limiters is stopping
//  guessing/abuse, and guessing is failures by definition; a successful
//  exchange is exactly the endpoint working as designed, on a path every
//  ordinary page load takes. Counting successes against the SAME budget
//  as failures meant legitimate multi-tab use (several tabs re-minting
//  around the same time) could exhaust exchangeSessionDeviceLimiter's
//  budget on its own, and — the sharper problem — South African mobile
//  networks put many unrelated users behind one shared carrier-grade NAT
//  IP, so exchangeSessionLimiter's 30/5min counting successes could
//  throttle unrelated real users the moment routine traffic from that
//  shared IP passed 30 successful exchanges in five minutes, nothing to
//  do with abuse. With only failures counted, ordinary successful use —
//  the overwhelming majority of real traffic on this endpoint — never
//  touches the budget at all, on both limiters; 30/5min is kept as the
//  number precisely because it now only has to be generous against a
//  burst of FAILURES, a rarer and more attack-indicative signal, not
//  against however much legitimate volume a shared IP produces.
// ─────────────────────────────────────────
export const exchangeSessionLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many session requests. Please wait a few minutes and try again.',
  },
});

// Keyed by the SHA-256 hash of the submitted device token, never the raw
// value — the same hash device-token.util.ts stores in the database,
// via the same exported hashToken, so this in-memory bucket never holds
// a live credential as a literal key for the length of the rate-limit
// window. Extracted as its own named export (rather than inlined in the
// rateLimit() call below) so a test can call it directly and assert it
// never contains the raw token — see tests/auth/rate-limit.test.ts.
export const deviceLimiterKey = (rawDeviceToken: string): string => `device:${hashToken(rawDeviceToken)}`;

export const exchangeSessionDeviceLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => deviceLimiterKey((req.body?.deviceToken ?? 'unknown') as string),
  message: {
    status: 'error',
    message: 'Too many session requests for this device. Please wait a few minutes and try again.',
  },
});

// Logout — low legitimate volume (one explicit click), low risk (it can
// only ever revoke a token the caller already possesses — see
// auth.service.ts's logout). Generous ceiling exists purely as a basic
// backstop against a scripted loop, not because the action itself is
// sensitive.
export const logoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — GEOCODING AUTOSUGGEST
//
//  Fires per keystroke while an organiser types an address (debounced
//  on the frontend, but that's not a guarantee this backend can rely
//  on), and every call spends against HERE's monthly free-tier quota.
//  Keyed by authenticated user id (route requires `authenticate`
//  first), not IP — two organisers on the same office network shouldn't
//  share a bucket. 20 requests/minute comfortably covers even an
//  undebounced full address (typically 3-8 calls per address typed with
//  debounce, more like 15-20 without it) while stopping a runaway
//  script from burning quota at speed. Note: this only throttles a
//  single actor — it doesn't cap aggregate usage across all tenants, so
//  it's a script-abuse guard, not a hard ceiling on the monthly quota.
// ─────────────────────────────────────────
export const addressAutosuggestLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many address searches. Please wait a moment and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — UPLOAD SIGNATURE
//
//  Cheap to call, but every successful response is a grant to upload
//  into this tenant's Cloudinary folder — unlike a search result, it's
//  not just information, it's permission. Keyed by user id (route
//  requires `authenticate`). 10 requests / 5 minutes comfortably covers
//  real editing (trying a few different cover images before deciding)
//  while making it impractical to mint a large number of upload grants
//  in a short window.
//
//  A product's pictures have their own budget, below.
// ─────────────────────────────────────────
export const UPLOAD_SIGNATURES_PER_5_MIN = 10;

export const uploadSignatureLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: UPLOAD_SIGNATURES_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many upload requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — PRODUCT GALLERY UPLOADS
//
//  A product takes a gallery of up to 20 pictures (ticket 16 round 11),
//  each its own signature, so the 10 above stopped a vendor filling one.
//  POST /api/uploads/signature with purpose VENDOR_PRODUCT counts here
//  instead: 60 in 5 minutes per user, a full gallery plus retries. Its own
//  bucket, so filling a gallery never uses up the other uploads' 10, and
//  those keep their limit. Only that route picks by purpose: the other
//  routes using uploadSignatureLimiter never read one, so a purpose in their
//  body moves nothing. Still a grant: vendor-images.service.ts checks the
//  space, plan and product, and unsaved ones are swept.
// ─────────────────────────────────────────
export const PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN = 60;

export const productImageUploadSignatureLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many upload requests. Please wait a few minutes and try again.',
  },
});

// POST /api/uploads/signature: a product's picture counts against the
// gallery budget, anything else against uploadSignatureLimiter.
export const uploadSignatureLimiterByPurpose: RequestHandler = (req, res, next) =>
  ((req.body as { purpose?: unknown } | undefined)?.purpose === 'VENDOR_PRODUCT'
    ? productImageUploadSignatureLimiter
    : uploadSignatureLimiter)(req, res, next);

// ─────────────────────────────────────────
//  RATE LIMITER — INVITATION DESIGN EDITOR UPLOADS
//
//  The editor (CANVAS designs) uploads more than a cover does: up to 10
//  images in a design, and a fresh rendered card on every save. 60 in 5
//  minutes per user covers placing a design's ten images and saving a few
//  times a minute, and is its own budget, so designing never uses up the
//  cover and logo signatures above. Still a grant to upload: every one is
//  into this event's own folder with its StoredFile written first, and
//  unsaved ones are swept after 24 hours.
// ─────────────────────────────────────────
export const DESIGN_UPLOAD_SIGNATURES_PER_5_MIN = 60;

export const designUploadSignatureLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: DESIGN_UPLOAD_SIGNATURES_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many upload requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — BUDGET PROOF UPLOADS (EG-84)
//
//  An entry takes up to 10 invoices and proofs, each its own signature, and
//  someone catching up on their books adds several entries at once: 60 in 5
//  minutes per user, in its own budget.
// ─────────────────────────────────────────
export const PROOF_UPLOAD_SIGNATURES_PER_5_MIN = 60;

export const proofUploadSignatureLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: PROOF_UPLOAD_SIGNATURES_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many upload requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — STARTING A DESIGN FROM A STARTER
//
//  Each pick copies up to 10 images in Cloudinary into the event's folder
//  (POST .../invitation-design/from-starter). 20 in 5 minutes per user covers
//  trying several starters, and stops a script filling an event's folder.
// ─────────────────────────────────────────
export const STARTER_COPIES_PER_5_MIN = 20;

export const starterCopyLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: STARTER_COPIES_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many starter designs opened. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — PAYMENT VERIFY / RECONCILE (payments release 1)
//
//  Each call may make a server-to-server call to Paystack's verify
//  endpoint, and a callback page left open polls it. 30 in 5 minutes per
//  signed-in user covers a callback page polling every 10 seconds plus a
//  few manual retries, and keeps a stuck page from spending Paystack's own
//  rate limit for everyone. Keyed by user id (the routes need
//  `authenticate`).
// ─────────────────────────────────────────
export const PAYMENT_VERIFIES_PER_USER_PER_5_MIN = 30;

export const paymentVerifyLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: PAYMENT_VERIFIES_PER_USER_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `payment-verify:${req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    code: 'PAYMENT_VERIFY_RATE_LIMITED',
    message: "We're still checking this payment. Please wait a minute and look again.",
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — RELEASING AN UNSAVED UPLOAD (POST /api/storage/files/release)
//
//  Its own budget, not the signature limiter's: a release grants nothing
//  (it only deletes the caller's own unsaved upload), and counting it there
//  would halve the covers an organiser can try. Keyed by user id. 60 in 5
//  minutes covers any real picking and removing.
// ─────────────────────────────────────────
export const storageReleaseLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — MEMORY HUB PUBLIC GALLERY
//
//  Fully unauthenticated, and the token is meant to be shared widely
//  (family, group chats) — the most exposed endpoint on the platform.
//  The token itself is unguessable (32 random bytes, same as an invite
//  token), so this isn't really guarding against brute-forcing it; it's
//  guarding against hammering once a real link leaks somewhere
//  unexpected. Keyed by IP: there is no per-person credential here (every
//  viewer holds the same share token).
//
//  600 / 5 minutes, raised from 60. The link is typically posted to a
//  group chat at the event itself, so a whole room opens it at once on
//  the venue Wi-Fi, which reaches us as one IP (and South African mobile
//  carrier-grade NAT shares IPs too). One page open is one request (the
//  photos come from Cloudinary), so 60 refused the 61st guest of a
//  150-guest wedding in the first minutes; 600 covers ~300 people opening
//  it twice. A lower limit buys nothing against scraping, since one
//  response is the whole gallery; it only bounds load, and 2 requests a
//  second per IP, each a few small queries, is nothing to absorb.
// ─────────────────────────────────────────
export const MEMORY_HUB_GALLERY_REQUESTS_PER_5_MIN = 600;

export const memoryHubGalleryLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: MEMORY_HUB_GALLERY_REQUESTS_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — MEMORY HUB GUEST UPLOAD SIGNATURE / GUEST ITEMS
//
//  Every response is an upload grant, and this endpoint is reachable
//  with nothing but a valid invite token — no session, no role check.
//
//  Originally keyed purely by IP, which is wrong for exactly the reason
//  the auth rate limiters above are not: guests at the same venue WiFi,
//  or on South African mobile networks behind one shared carrier-grade
//  NAT IP, all present as ONE IP — an entire wedding shared a single
//  ~10-photos-per-5-minutes budget under the old 20/5min-per-IP scheme,
//  nothing to do with abuse.
//
//  Two limiters now, stacked, each guarding a different shape of abuse:
//
//  memoryHubGuestUploadLimiter — the real per-guest-invite budget.
//  Keyed by the SHA-256 hash of the invite TOKEN from the request body
//  (memoryHubGuestUploadTokenKey, exported so a test can assert the raw
//  token never appears as a key — same reasoning as deviceLimiterKey
//  above: a rate limiter's own in-memory store must not hold a live
//  credential as a literal object key). 60 requests / 5 minutes per
//  invite comfortably covers one guest uploading many photos/videos in
//  a single sitting, and — because it is per INVITE, not per IP — is
//  completely unaffected by how many other guests share the same
//  network.
//
//  memoryHubGuestUploadIpLimiter — the abuse backstop the per-invite
//  limiter alone can't provide (a script that mints a fresh/guessed
//  token per request would get a fresh per-invite budget every time).
//  Counts ONLY FAILED attempts (skipSuccessfulRequests — same
//  reasoning as exchangeSessionLimiter: a real, successful upload from
//  a busy shared IP must never count against this). 100 failed
//  requests / 5 minutes per IP is deliberately generous — even a large
//  venue with dozens of guests hitting occasional real errors
//  (an expired link, a duplicate tap) at once should never approach it,
//  while a script hammering invalid/guessed tokens from one IP still
//  hits a real ceiling.
//
//  guest-view's `limits.uploadRequestsPer5Min` (memory-hub.service.ts's
//  getGuestView) reports this limiter's own `max` so the frontend never
//  hardcodes the number and reads whatever this file actually enforces.
// ─────────────────────────────────────────
export const memoryHubGuestUploadTokenKey = (rawToken: string): string => `memory-hub-invite:${hashToken(rawToken)}`;

export const memoryHubGuestUploadLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: MEMORY_HUB_GUEST_UPLOAD_REQUESTS_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => memoryHubGuestUploadTokenKey((req.body?.token ?? 'unknown') as string),
  message: {
    status: 'error',
    message: 'Too many upload requests. Please wait a few minutes and try again.',
  },
});

export const memoryHubGuestUploadIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — GUEST PROGRAM VIEW (POST /api/rsvp/program)
//
//  Unauthenticated, token-only — same exposure profile as
//  ticketQuoteLimiter (an invite token, not a session), but this fires
//  once per page load/tab-open rather than per keystroke/quantity
//  change. Deliberately its own limiters, not shared with any upload or
//  guest-view budget — this is a pure read.
//
//  Keyed by the SHA-256 hash of the invite token in the body (never the
//  raw token), not by IP, for the same reason as memoryHubGuestViewLimiter:
//  it fires when a guest opens their page, and at the event that is a whole
//  room on the venue Wi-Fi, one IP, at once. Per IP (60/5min, as it was)
//  the 61st guest's Program tab failed to load. A request with no token
//  falls back to its IP (the service refuses it with a 400 anyway).
//
//  60 / 5 minutes per invite: the page asks once per open (plus Retry), so
//  a household sharing one invite on several phones stays far below, and
//  no guest has less room than they had per IP. It bounds a script
//  looping on one leaked invite.
//
//  rsvpProgramIpLimiter is the backstop against a made-up token per
//  request: 100 FAILED requests / 5 minutes per IP,
//  skipSuccessfulRequests, its own budget. Real guests' opens succeed, so
//  a room never counts against it.
// ─────────────────────────────────────────
export const RSVP_PROGRAM_VIEWS_PER_INVITE_PER_5_MIN = 60;

export const rsvpProgramInviteKey = (rawToken: string): string => `rsvp-program-invite:${hashToken(rawToken)}`;

export const rsvpProgramLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: RSVP_PROGRAM_VIEWS_PER_INVITE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.token === 'string' && req.body.token
      ? rsvpProgramInviteKey(req.body.token as string)
      : `rsvp-program-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

export const rsvpProgramIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — THE INVITATION'S QR CODE (POST /api/rsvp/qr)
//
//  The program's shape, with its own budgets: per invite (the SHA-256 of
//  the token in the body, never the raw token; no token falls back to the
//  IP and the service refuses it with a 400), and a backstop of FAILED
//  requests per IP for a made-up token per request. The page asks once per
//  open on a wide screen, so 60 / 5 minutes per invite is far above any
//  guest and bounds a script looping on one invite (each answer is a PNG
//  drawn on the server).
// ─────────────────────────────────────────
export const RSVP_QR_VIEWS_PER_INVITE_PER_5_MIN = 60;

export const rsvpQrInviteKey = (rawToken: string): string => `rsvp-qr-invite:${hashToken(rawToken)}`;

export const rsvpQrLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: RSVP_QR_VIEWS_PER_INVITE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.token === 'string' && req.body.token
      ? rsvpQrInviteKey(req.body.token as string)
      : `rsvp-qr-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

export const rsvpQrIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — THE INVITATION'S CHECK-IN CODES (POST /api/rsvp/passes)
//
//  The QR code's shape, with their own budgets: per invite (the SHA-256 of
//  the token in the body, never the raw token; no token falls back to the
//  IP and the service refuses it with a 400), and a backstop of FAILED
//  requests per IP for a made-up token per request. The page asks once per
//  open, and at the door a whole room opens it on one Wi-Fi, which is why it
//  isn't keyed by IP.
// ─────────────────────────────────────────
export const RSVP_PASS_VIEWS_PER_INVITE_PER_5_MIN = 60;

export const rsvpPassesInviteKey = (rawToken: string): string => `rsvp-passes-invite:${hashToken(rawToken)}`;

export const rsvpPassesLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: RSVP_PASS_VIEWS_PER_INVITE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.token === 'string' && req.body.token
      ? rsvpPassesInviteKey(req.body.token as string)
      : `rsvp-passes-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

export const rsvpPassesIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `rsvp-passes-ip-failures:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — SCANNING CHECK-IN CODES
//  (POST /api/events/:eventId/check-in/scan)
//
//  Per signed-in user (the route needs `authenticate`). A busy door scans
//  about one code a second; 900 in 5 minutes is three a second sustained,
//  so a fast scanner and its retries never meet it, while a script looping
//  on codes is cut off. Each door phone is its own user's budget.
// ─────────────────────────────────────────
export const CHECK_IN_SCANS_PER_USER_PER_5_MIN = 900;

export const checkInScanLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: CHECK_IN_SCANS_PER_USER_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `check-in-scan:${req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    code: 'CHECK_IN_SCAN_RATE_LIMITED',
    message: 'Too many scans in a short time. Please wait a moment and scan again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — A TEXT'S SHORT LINK (POST /api/rsvp/short-link)
//
//  Against guessing: SHORT_LINK_FAILURES_PER_IP_PER_15_MIN failed lookups
//  (an unknown, removed or malformed code) per IP, successes not counted,
//  so a guest opening their own link is never slowed. At that rate one IP
//  tries under 3,000 codes a day against 62^10 (about 8.4 × 10^17). Plus a
//  per-code budget (the SHA-256 of the code, never the code itself), for a
//  script looping on one link: a guest opens it a few times at most.
// ─────────────────────────────────────────
export const SHORT_LINK_FAILURES_PER_IP_PER_15_MIN = 30;
export const SHORT_LINK_LOOKUPS_PER_CODE_PER_5_MIN = 30;

export const shortLinkCodeKey = (code: string): string => `short-link-code:${hashToken(code)}`;

export const shortLinkIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: SHORT_LINK_FAILURES_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `short-link-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

export const shortLinkLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: SHORT_LINK_LOOKUPS_PER_CODE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.code === 'string' && req.body.code
      ? shortLinkCodeKey(req.body.code as string)
      : `short-link-noc:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — LINK PREVIEWS (GET /r/:code, GET /e/:shareToken, and
//  Ticket 21's GET /v/:name, whose unavailable names count as failures too)
//
//  Every open of a shared link passes through the preview page, people and
//  preview tools alike, so neither limiter ever refuses: over a limit the
//  request is marked (res.locals.sharePreviewLimited) and the router answers
//  429 with the DEFAULT preview, looked up from nothing, that still sends
//  the person on to the frontend, where the link opens as it does today.
//  - SHARE_PREVIEWS_PER_IP_PER_5_MIN (600, the gallery's and the public
//    view's number): a room on one venue Wi-Fi opening the same link, and a
//    preview tool's own fetchers. Bounds load only.
//  - SHARE_PREVIEW_FAILURES_PER_IP_PER_15_MIN (30, as the short-link
//    lookup's): links that named no live event. A preview names the event
//    a code belongs to, so it must never be a faster way to test codes than
//    POST /api/rsvp/short-link. Counted by requestWasSuccessful, from
//    res.locals.sharePreviewFound, since every answer is a 200 page.
// ─────────────────────────────────────────
export const SHARE_PREVIEWS_PER_IP_PER_5_MIN = 600;
export const SHARE_PREVIEW_FAILURES_PER_IP_PER_15_MIN = 30;

const markSharePreviewLimited = (_req: Request, res: Response, next: NextFunction): void => {
  res.locals['sharePreviewLimited'] = true;
  next();
};

export const sharePreviewLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: SHARE_PREVIEWS_PER_IP_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `share-preview-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  handler: markSharePreviewLimited,
});

export const sharePreviewFailureLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: SHARE_PREVIEW_FAILURES_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.locals['sharePreviewFound'] === true,
  keyGenerator: (req) => `share-preview-fail:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  handler: markSharePreviewLimited,
});

// ─────────────────────────────────────────
//  RATE LIMITER — RSVP SUBMIT (POST /api/rsvp/submit), per invite
//
//  Keyed by the SHA-256 hash of the invite token in the body (never the
//  raw token, same rule as memoryHubGuestUploadTokenKey); a request with
//  no token falls back to its IP and is refused by the service anyway.
//
//  Why per invite: submit is where a guest changes their email, and an
//  email another guest on the event already has is refused. That refusal
//  says no more than "this address can't be used here", but refused vs
//  accepted still tells the holder of an invite whether an address is on
//  the guest list. This bounds how fast one invite can ask. Per invite,
//  not per IP, for the reason memoryHubGuestUploadLimiter gives: a venue's
//  WiFi or a carrier-grade NAT puts many guests on one IP.
//
//  The number, 20 an hour, counting every request (a success answers the
//  question as well as a refusal does): a guest replies once and edits
//  rarely; the frontend submits once per tap of the reply button, never
//  on its own. Twenty leaves room for a guest to fix a refused form many
//  times over and come back to change their answer, while capping one
//  invite at twenty addresses an hour. More invites don't come cheap: a
//  private event's come only from the organiser, and a public event's
//  each need a real inbox to receive the link (registration is limited
//  per email and per IP). Accepted residual: see STEERING "Guest contact".
// ─────────────────────────────────────────
export const RSVP_SUBMITS_PER_INVITE_PER_HOUR = 20;

export const rsvpSubmitInviteKey = (rawToken: string): string => `rsvp-invite:${hashToken(rawToken)}`;

export const rsvpSubmitInviteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: RSVP_SUBMITS_PER_INVITE_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.token === 'string' && req.body.token
      ? rsvpSubmitInviteKey(req.body.token as string)
      : `rsvp-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: "You've sent a lot of replies in a short time. Please wait a while and try again.",
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — MEMORY HUB GUEST VIEW (POST /api/memory-hub/guest-view)
//
//  Unauthenticated, token-only, fired once per page load to decide
//  whether to show the Memory Hub tab at all — a pure read, unlike
//  memoryHubGuestUploadLimiter (every response there is an upload
//  grant). Deliberately separate from that per-invite upload budget so
//  opening the page never eats into it.
//
//  Keyed by the SHA-256 hash of the invite token in the body (never the
//  raw token, same rule as memoryHubGuestUploadTokenKey), not by IP: it
//  fires when a guest opens their page, and at the event that is a whole
//  room on the venue Wi-Fi, one IP, at once. Per IP (60/5min, as it was)
//  the 61st guest's photo tab failed to load. A request with no token
//  falls back to its IP (the service refuses it with a 400 anyway).
//
//  60 / 5 minutes per invite. The page calls it once per open (plus
//  Retry), so even a household sharing one invite on several phones,
//  reopening it all evening, stays far below; it is the per-invite upload
//  budget's number, and no guest has less room than they had per IP.
//  What it bounds is a script looping on one leaked invite.
//
//  memoryHubGuestViewIpLimiter is the backstop a per-invite key alone
//  can't give (a fresh made-up token per request would get a fresh
//  budget every time): 100 FAILED requests / 5 minutes per IP,
//  skipSuccessfulRequests, the same as memoryHubGuestUploadIpLimiter but
//  its own budget. Real guests' opens succeed, so a room never counts
//  against it.
// ─────────────────────────────────────────
export const MEMORY_HUB_GUEST_VIEWS_PER_INVITE_PER_5_MIN = 60;

export const memoryHubGuestViewInviteKey = (rawToken: string): string => `memory-hub-view-invite:${hashToken(rawToken)}`;

export const memoryHubGuestViewLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: MEMORY_HUB_GUEST_VIEWS_PER_INVITE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    typeof req.body?.token === 'string' && req.body.token
      ? memoryHubGuestViewInviteKey(req.body.token as string)
      : `memory-hub-view-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

export const memoryHubGuestViewIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

// Ticket quotes are public-token reads that fire when a guest changes
// quantity. Thirty a minute leaves room for a mobile UI's debounced
// adjustments and a shared venue Wi-Fi, while preventing a leaked invite
// link from becoming a tight-loop source of configuration-derived pricing.
export const ticketQuoteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many ticket price requests. Please wait a moment and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — PUBLIC EVENT VIEW
//
//  Same exposure profile as memoryHubGalleryLimiter: fully
//  unauthenticated, reached with nothing but an unguessable shareToken
//  that's meant to be shared widely. Keyed by IP: nobody has a credential
//  before registering.
//
//  600 / 5 minutes, raised from 60, the gallery's number for the same
//  reason. A registration link for a company event goes out in one
//  all-staff email or chat message, and the whole office opens it within
//  minutes from one network, one IP. The page asks once per open, so 60
//  refused the 61st colleague; 600 covers ~300 people opening it twice,
//  e.g. a third of a 1,000-person office in the first five minutes. One
//  response is the whole view, so a lower limit slows no one copying it;
//  it only bounds load. Registering is limited separately (per email, per
//  IP and per event, below).
// ─────────────────────────────────────────
export const PUBLIC_EVENT_VIEWS_PER_IP_PER_5_MIN = 600;

export const publicEventViewLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: PUBLIC_EVENT_VIEWS_PER_IP_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — PUBLIC EVENT REGISTRATION
//
//  Unlike every other limiter in this file, registration WRITES a
//  database row (Guest + Invite) on success — closer in risk to
//  uploadSignatureLimiter (every response is a grant) than to a read
//  endpoint, except here there's no session at all gating who can call
//  it. Three limiters stacked, keyed differently, because they guard
//  against different abuse shapes:
//
//  Per IP — a genuine registrant submits once, maybe a couple of times
//  if they mistype something. 500 per 15 minutes (it was 30, and 8
//  before that), for the case this feature exists for: a company sharing
//  one registration link with its staff, who register from the same
//  office network (one public IP), and South African mobile networks
//  putting unrelated people behind one carrier-grade NAT IP (see the
//  per-credential note on memoryHubGuestUploadLimiter). A 300-person
//  office registering in the first 15 minutes, at about 1.5 attempts each
//  (a mistyped address, a refused domain, a double tap), is ~450 requests
//  from one IP; 30 refused the 31st colleague. Every request counts,
//  successes included, since each success writes a guest and sends an
//  email. One machine's script still stops at 500 per 15 minutes, and the
//  event's own cap and allowed domains bound what it can register.
//
//  Per email (the SHA-256 hash of the NORMALISED email in the body,
//  never the address itself, so the limiter's store holds no contact
//  details) — 5 per hour. Registering an address that's already on the
//  list re-sends that person's link, so without this anyone could flood
//  someone's inbox from many IPs. A request with no usable email falls
//  back to its IP (it is refused before anything is sent anyway).
//
//  Per event (keyed by the shareToken in the URL, not the IP) — a
//  script distributed across many IPs would sail through the IP limiter
//  above untouched, so this is the actual backstop against "thousands
//  of fake guests" on one popular link. 300 per 5 minutes (it was 30 per
//  minute). A link dropped into one all-staff email or a busy WhatsApp
//  group produces a burst: the same 300-person office's ~450 requests
//  come front-loaded, ~180 in the first five minutes with a peak minute
//  near 90, which 30 a minute refused. A 5-minute window absorbs that
//  burst while the sustained pace stays at 60 a minute (3,600 an hour,
//  double the old 1,800) — a tight per-event limit would reject genuine
//  guests during exactly the moment the feature is supposed to shine. This is a pace guard
//  against a sustained script, not a hard ceiling on total
//  registrations — SubscriptionTierConfig.maxGuestsPerEvent
//  (guest-tier-enforcement.util.ts) is what actually bounds the total
//  for tiers that have a cap; for unlimited tiers this is the only
//  brake, and a patient, low-and-slow attacker could still get through
//  it over time — same tradeoff addressLimiter's own comment already
//  accepts for that endpoint (a script-abuse guard, not a hard
//  ceiling).
// ─────────────────────────────────────────
export const PUBLIC_REGISTRATIONS_PER_IP_PER_15_MIN = 500;
export const PUBLIC_REGISTRATIONS_PER_EVENT_PER_5_MIN = 300;

export const publicRegistrationIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: PUBLIC_REGISTRATIONS_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many registration attempts. Please wait a few minutes and try again.',
  },
});

// `ipKey` is the caller's ipKeyGenerator(req.ip) — the IPv6-safe form, so a
// visitor can't step around the fallback by moving within their /56.
// Called with it inline in the keyGenerator below: express-rate-limit
// checks a keyGenerator's own source for ipKeyGenerator whenever it reads
// req.ip, and warns at startup (ERR_ERL_KEY_GEN_IPV6) if it isn't there.
export const publicRegistrationEmailKey = (body: unknown, ipKey: string): string => {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['email'] : undefined;
  return typeof raw === 'string' && raw.trim()
    ? `register-email:${hashToken(normalizeEmail(raw))}`
    : `register-email-ip:${ipKey}`;
};

export const publicRegistrationEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => publicRegistrationEmailKey(req.body, ipKeyGenerator(req.ip ?? 'unknown')),
  message: {
    status: 'error',
    message: 'Too many registration attempts for this email address. Please wait a while and try again.',
  },
});

export const publicRegistrationEventLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: PUBLIC_REGISTRATIONS_PER_EVENT_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `event:${req.params['shareToken'] ?? 'unknown'}`,
  message: {
    status: 'error',
    message: 'Registration for this event is receiving a high volume of requests right now. Please try again in a moment.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — GUEST DOCUMENT UPLOADS
//
//  POST /api/rsvp/documents: the memoryHubGuestUpload pair. Per invite,
//  keyed by the SHA-256 of the invite token (never the raw token),
//  GUEST_DOCUMENT_UPLOADS_PER_INVITE_PER_5_MIN, every request counted;
//  behind it per IP, 100 FAILED requests / 5 minutes, for a script minting
//  a made-up token per request. The token is in the multipart body, so the
//  per-invite limiter runs after the file is read (at most 5 MB, held in
//  memory); the IP backstop runs before it.
//
//  POST /api/public-events/:shareToken/documents: nobody has a credential
//  before registering, so these are registration's own two, with their own
//  budgets: per IP (500 / 15 minutes, every request counted: a whole office
//  registering from one network, about one file each) and per event (300 /
//  5 minutes, a pace guard against a script spread across many IPs).
// ─────────────────────────────────────────
export const DOCUMENT_UPLOADS_PER_IP_PER_15_MIN = 500;
export const DOCUMENT_UPLOADS_PER_EVENT_PER_5_MIN = 300;

export const documentUploadInviteKey = (rawToken: string): string => `document-invite:${hashToken(rawToken)}`;

export const documentUploadInviteLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: GUEST_DOCUMENT_UPLOADS_PER_INVITE_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => documentUploadInviteKey(String(req.body?.token ?? 'unknown')),
  message: {
    status: 'error',
    message: 'Too many uploads. Please wait a few minutes and try again.',
  },
});

export const documentUploadIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests from this network. Please wait a few minutes and try again.',
  },
});

export const registrationDocumentIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: DOCUMENT_UPLOADS_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many uploads. Please wait a few minutes and try again.',
  },
});

export const registrationDocumentEventLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: DOCUMENT_UPLOADS_PER_EVENT_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `document-event:${req.params['shareToken'] ?? 'unknown'}`,
  message: {
    status: 'error',
    message: 'Uploads for this event are receiving a high volume of requests right now. Please try again in a moment.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — TEAM INVITATIONS (Team Members batch)
//
//  Creating or resending an invite sends an email to an address the admin
//  typed, so it's the same inbox-spamming risk as request-otp: keyed by the
//  signed-in admin's id, 20 per hour covers onboarding a whole team in one
//  sitting while bounding a script.
//
//  Lookup and accept are public (the invitee has no account yet) and
//  carry a credential, the invite token, so they get the two-limiter shape
//  the device-token exchange uses: per token (its SHA-256 hash, never the
//  raw value, as a key — see deviceLimiterKey), 20 requests / 15 minutes,
//  which a person opening the link a few times and accepting once never
//  approaches; and per IP, FAILED requests only (skipSuccessfulRequests),
//  30 / 15 minutes, the backstop against guessing tokens, generous enough
//  for an office on one shared IP joining at once.
// ─────────────────────────────────────────
export const teamInviteSendLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many invitations sent. Please wait a while and try again.',
  },
});

export const teamInviteTokenKey = (rawToken: string): string => `team-invite:${hashToken(rawToken)}`;

export const teamInviteTokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => teamInviteTokenKey(String(req.body?.token ?? 'unknown')),
  message: {
    status: 'error',
    message: 'Too many attempts with this invitation. Please wait a few minutes and try again.',
  },
});

export const teamInviteIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    status: 'error',
    message: 'Too many requests. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — MEMORY HUB DOWNLOAD ALL
//  (POST /api/events/:eventId/memory-hub/download)
//
//  Keyed by the EVENT in the URL, not the user or IP: what it protects is
//  Cloudinary's usage, which every fresh set of zip links can spend again,
//  whoever asks. 5 an hour per event: one organiser downloading after the
//  function needs one, a retry after a dropped connection or a colleague
//  doing the same needs a couple more, and a looping client or a
//  double-clicking button stops at five. Only successful requests count
//  (skipFailedRequests): a 404 for another tenant's event, the flag off or
//  a hub with nothing approved spends nothing at Cloudinary, so it must not
//  use up the real organiser's budget either. Each link is also short-lived
//  (memory-hub-download.service.ts), which bounds how often one set can be
//  fetched.
// ─────────────────────────────────────────
export const MEMORY_HUB_DOWNLOADS_PER_EVENT_PER_HOUR = 5;
export const MEMORY_HUB_DOWNLOAD_RATE_LIMIT = 'MEMORY_HUB_DOWNLOAD_RATE_LIMIT';

export const memoryHubDownloadKey = (eventId: string): string => `memory-hub-download:${eventId}`;

export const memoryHubDownloadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: MEMORY_HUB_DOWNLOADS_PER_EVENT_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  skipFailedRequests: true,
  keyGenerator: (req) => memoryHubDownloadKey(String(req.params['eventId'] ?? 'unknown')),
  message: {
    status: 'error',
    message:
      "You've prepared this event's download several times in the last hour. Use the links you already have, or try again in an hour.",
    code: MEMORY_HUB_DOWNLOAD_RATE_LIMIT,
  },
});

// ─────────────────────────────────────────
//  RATE LIMITER — CANCELLING A PAYOUT ACCOUNT CHANGE BY ITS EMAILED LINK
//  (POST /api/payments/subaccount/change/cancel-by-link, no sign-in)
//
//  The token is 64 hex: guessing is hopeless, so this only bounds load and
//  a script trying made-up tokens. Failed requests only, per IP: a real
//  admin uses the link once.
// ─────────────────────────────────────────
export const PAYOUT_CANCEL_LINK_FAILURES_PER_IP_PER_15_MIN = 20;

export const payoutCancelLinkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: PAYOUT_CANCEL_LINK_FAILURES_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `payout-cancel:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: {
    status: 'error',
    message: 'Too many attempts from this network. Please wait a few minutes and try again.',
  },
});

// ─────────────────────────────────────────
//  RATE LIMITERS — TICKET CHECKOUT AND ORDERS (ticket sales Round B; public)
//
//  Checkout: per IP (a box office's queue on one Wi-Fi: generous, counting
//  every request) and per buyer email (the SHA-256 of the normalised
//  address, never the address: one person can't start a flood of holds):
//  that one counts orders, so a browser may send the same checkout again
//  (EG-80, Round 3).
//  The order status, retry: per order token (its SHA-256), with an IP
//  backstop counting failures only (a script trying made-up tokens).
// ─────────────────────────────────────────
export const TICKET_CHECKOUTS_PER_IP_PER_15_MIN = 300;
export const TICKET_CHECKOUTS_PER_EMAIL_PER_HOUR = 10;
export const TICKET_ORDER_VIEWS_PER_ORDER_PER_5_MIN = 60;

const buyerEmailOf = (body: unknown): string | null => {
  const buyer = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['buyer'] : undefined;
  const raw = typeof buyer === 'object' && buyer !== null ? (buyer as Record<string, unknown>)['email'] : undefined;
  return typeof raw === 'string' && raw.trim() ? normalizeEmail(raw) : null;
};

export const ticketCheckoutIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: TICKET_CHECKOUTS_PER_IP_PER_15_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ticket-checkout-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: { status: 'error', message: 'Too many ticket orders from this network. Please wait a few minutes and try again.', code: 'TICKET_ORDER_RATE_LIMITED' },
});

export const ticketCheckoutEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: TICKET_CHECKOUTS_PER_EMAIL_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  // A 201 is a new order. Any other answer (the same order again, a refusal)
  // is taken off the count once it is sent; a request nobody waited for stays
  // on it, since it may have made an order.
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 201,
  keyGenerator: (req) => {
    const email = buyerEmailOf(req.body);
    return email ? `ticket-checkout-email:${hashToken(email)}` : `ticket-checkout-email-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  },
  message: { status: 'error', message: 'Too many ticket orders for this email address. Please wait a while and try again.', code: 'TICKET_ORDER_RATE_LIMITED' },
});

export const ticketOrderTokenLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: TICKET_ORDER_VIEWS_PER_ORDER_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const token = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>)['token'] : undefined;
    return typeof token === 'string' && token
      ? `ticket-order:${hashToken(token)}`
      : `ticket-order-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  },
  message: { status: 'error', message: 'Too many requests for this order. Please wait a few minutes and try again.', code: 'TICKET_ORDER_RATE_LIMITED' },
});

// A tickets PDF is built for each download (some 10 ms of work a ticket, after the first), so
// far fewer than views: per order link, or per guest page (EG-80).
export const TICKETS_PDF_PER_TOKEN_PER_5_MIN = 10;
export const ticketsPdfLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: TICKETS_PDF_PER_TOKEN_PER_5_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const token = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>)['token'] : undefined;
    return typeof token === 'string' && token ? `tickets-pdf:${hashToken(token)}` : `tickets-pdf-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  },
  message: { status: 'error', message: 'Too many downloads of these tickets. Please wait a few minutes and try again.', code: 'TICKET_ORDER_RATE_LIMITED' },
});

export const ticketOrderIpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `ticket-order-fail-ip:${ipKeyGenerator(req.ip ?? 'unknown')}`,
  message: { status: 'error', message: 'Too many requests from this network. Please wait a few minutes and try again.', code: 'TICKET_ORDER_RATE_LIMITED' },
});

