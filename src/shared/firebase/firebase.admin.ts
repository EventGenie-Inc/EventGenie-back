import { initializeApp, getApps, cert, type App } from 'firebase-admin/app';
import { assertLoadTestConfigAllowed } from '../load-test/load-test.config.js';

// FIREBASE_AUTH_EMULATOR_HOST makes this SDK accept unsigned ID tokens. It
// reads the variable itself, so it is refused here, before the SDK starts,
// unless this is a load test on a machine that isn't deployed (EG-80).
assertLoadTestConfigAllowed();

// ─────────────────────────────────────────
//  Firebase Admin SDK Singleton
//
//  Uses a singleton pattern to prevent
//  multiple app initialisations during
//  hot reloads in development.
// ─────────────────────────────────────────

const getFirebaseAdmin = (): App => {
  if (getApps().length > 0) {
    return getApps()[0]!;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      'Missing Firebase Admin credentials. Ensure FIREBASE_PROJECT_ID, ' +
      'FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY are set in .env'
    );
  }

  return initializeApp({
    credential: cert({
      projectId,
      clientEmail,
      privateKey,
    }),
  });
};

export const firebaseAdmin = getFirebaseAdmin();