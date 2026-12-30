import jwt from 'jsonwebtoken';
import { type Request, type Response, type NextFunction } from 'express';
import { verifyFirebaseIdToken } from '../firebase/firebase-token.js';
import { tokensCheckedAtTheDoor } from './database-busy.middleware.js';
import { prisma } from '../prisma/prisma.client.js';
import { type SessionTokenPayload } from '../../modules/auth/auth.types.js';
import { runAsRequestViewer } from '../context/request-viewer.context.js';
import { TERMS_VERSION, TERMS_NOT_ACCEPTED, TERMS_NOT_ACCEPTED_MESSAGE } from '../../modules/terms/terms.service.js';
import { SEAT_LOCKED, SEAT_LOCKED_MESSAGE, isSeatLocked } from '../../modules/user/seat-locked.util.js';

// ─────────────────────────────────────────
//  Extend Express Request to carry the
//  verified user throughout the request
//  lifecycle. Available in all downstream
//  handlers and middleware.
// ─────────────────────────────────────────
declare global {
  namespace Express {
    interface Request {
      // vendor-space membership is deliberately NOT carried here — it's
      // many-to-many now (VendorSpaceUser), so "the" space doesn't exist
      // as a single value. Anything needing it queries the join table
      // directly (role.middleware.ts's requireVendorSpaceOwner,
      // vendorService.getMySpaces) rather than trusting a value cached
      // at authentication time.
      user?: {
        id: string;
        firebaseUid: string;
        email: string;
        role: string;
        tenantId: string | null;
      };
    }
  }
}

// ─────────────────────────────────────────
//  AUTH MIDDLEWARE
//
//  Two-layer verification on every
//  protected route:
//
//  Layer 1 — Firebase ID token
//    Proves the user is authenticated
//    with Firebase (identity provider).
//
//  Layer 2 — Session JWT
//    Proves the user completed 2FA
//    (OTP verification) in this session.
//    Sent via X-Session-Token header.
//
//  Both must be valid. Either failing
//  results in a 401.
//
//  Then the Terms of Service: a user who
//  has not accepted TERMS_VERSION gets 403
//  TERMS_NOT_ACCEPTED (terms.service.ts),
//  super admins included. Only the routes a
//  person needs in order to accept use
//  authenticateAllowingPendingTerms instead:
//  /api/terms/* and GET /api/tenants/me.
//  (/api/auth/* and /api/config/* never
//  use either.) Fails closed: a new
//  route gets the check unless it opts out.
// ─────────────────────────────────────────
const authenticateWith = (opts: { requireTerms: boolean }) => async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {

    // ── Layer 1: Firebase ID Token ────────
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({
        status: 'error',
        message: 'Missing or malformed Authorization header',
      });
      return;
    }

    const firebaseToken = authHeader.split(' ')[1];

    if (!firebaseToken) {
      res.status(401).json({
        status: 'error',
        message: "You're not signed in. Please sign in.",
      });
      return;
    }

    // Verified on this server; a revoked token or a disabled account is
    // refused by what Google last said, at most 5 minutes old, and at once
    // for what we did ourselves (firebase-token.ts, EG-80). Both signatures
    // are known already if the request came while others were waiting.
    const atTheDoor = tokensCheckedAtTheDoor(req);
    const decoded = await verifyFirebaseIdToken(firebaseToken, 'cached', atTheDoor?.google);

    // ── Layer 2: Session JWT ──────────────
    const sessionToken = req.headers['x-session-token'] as string | undefined;

    if (!sessionToken) {
      res.status(401).json({
        status: 'error',
        message: 'Missing X-Session-Token header. Please complete 2FA verification.',
      });
      return;
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) throw new Error('JWT_SECRET is not defined in .env');

    let sessionPayload: SessionTokenPayload;
    try {
      sessionPayload = atTheDoor?.session ?? (jwt.verify(sessionToken, jwtSecret) as SessionTokenPayload);
    } catch (jwtError) {
      const err = jwtError as Error;

      // Distinguish between expired and invalid
      if (err.name === 'TokenExpiredError') {
        res.status(401).json({
          status: 'error',
          message: 'Session has expired. Please refresh your session.',
          code: 'SESSION_EXPIRED',
        });
        return;
      }

      res.status(401).json({
        status: 'error',
        message: 'Invalid session token. Please log in again.',
        code: 'SESSION_INVALID',
      });
      return;
    }

    // Ensure Firebase UID matches the session payload —
    // prevents token substitution attacks
    if (sessionPayload.firebaseUid !== decoded.uid) {
      res.status(401).json({
        status: 'error',
        message: 'Token mismatch. Please log in again.',
      });
      return;
    }

    // ── Postgres User Lookup ──────────────
    const user = await prisma.user.findUnique({
      where: { firebaseUid: decoded.uid },
      select: {
        id: true,
        firebaseUid: true,
        email: true,
        role: true,
        tenantId: true,
        isActive: true,
        isArchived: true,
        lockedAt: true,
        // In the same query: no extra round trip on every request.
        termsAcceptances: { where: { version: TERMS_VERSION }, select: { id: true }, take: 1 },
      },
    });

    if (!user) {
      res.status(401).json({
        status: 'error',
        message: 'User not found in platform',
      });
      return;
    }

    if (!user.isActive || user.isArchived) {
      res.status(403).json({
        status: 'error',
        message: 'Account is inactive or has been archived',
      });
      return;
    }

    // Locked out by a drop in the organisation's seat limit (Ticket 14,
    // Round 4): refused on every request, so a session already open stops
    // at once, before its tokens run out.
    if (isSeatLocked(user)) {
      res.status(403).json({ status: 'error', message: SEAT_LOCKED_MESSAGE, code: SEAT_LOCKED });
      return;
    }

    if (opts.requireTerms && user.termsAcceptances.length === 0) {
      res.status(403).json({
        status: 'error',
        message: TERMS_NOT_ACCEPTED_MESSAGE,
        code: TERMS_NOT_ACCEPTED,
      });
      return;
    }

    // ── Attach to Request ─────────────────
    req.user = {
      id: user.id,
      firebaseUid: user.firebaseUid,
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
    };

    // The rest of this request runs as this viewer (request-viewer.context.ts):
    // the assignment lock reads the user id from here.
    runAsRequestViewer({ userId: user.id, role: user.role, tenantId: user.tenantId }, () => next());
  } catch (error) {
    // Firebase Admin errors carry the reason in `.code` (e.g. 'auth/id-token-expired'),
    // not in `.message` — the human-readable message never contains these strings.
    const err = error as { code?: string; message: string };

    if (
      err.code === 'auth/id-token-expired' ||
      err.code === 'auth/argument-error' ||
      err.code === 'auth/id-token-revoked'
    ) {
      res.status(401).json({
        status: 'error',
        message: 'Your sign-in has expired or is not valid. Please sign in again.',
      });
      return;
    }

    // The revocation check is what makes verification also look at the
    // account's disabled flag, which suspendFirebaseAccount sets — so a
    // suspended user hitting ANY authenticated route can surface this
    // before ever reaching the isActive/isArchived check below (line
    // ~155), which never gets a chance to run. Mapped to the exact same
    // 403 that check already uses elsewhere in this file, mirroring the
    // identical fix in auth.service.ts's exchangeSession (Trusted Devices
    // Hardening batch, Part 4) — same root cause, same shape of fix,
    // found by the same kind of real-account testing.
    if (err.code === 'auth/user-disabled') {
      res.status(403).json({
        status: 'error',
        message: 'Account is inactive or has been archived',
      });
      return;
    }

    next(error);
  }
};

export const authenticate = authenticateWith({ requireTerms: true });

// For the routes someone who hasn't accepted the current Terms must still
// reach (see above). Never for anything else.
export const authenticateAllowingPendingTerms = authenticateWith({ requireTerms: false });