import { frontendOrigin } from './frontend-url.util.js';

// ─────────────────────────────────────────
//  THE BROWSER ORIGINS THIS SERVER ANSWERS
//
//  The frontend's own origin (FRONTEND_BASE_URL's, so each environment's
//  site — dev, staging, prod — is allowed without repeating it) plus
//  ALLOWED_ORIGINS (comma-separated: localhost, extra sites). Read per call,
//  like frontendUrl(). app.ts's CORS check refuses every other browser
//  origin; a publishable API key may only name origins from this list
//  (api-key.service.ts), since no other origin could ever reach it.
// ─────────────────────────────────────────

export const configuredAllowedOrigins = (): string[] =>
  (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((allowed) => allowed.trim())
    .filter(Boolean);

export const isAllowedOrigin = (origin: string): boolean =>
  origin === frontendOrigin() || configuredAllowedOrigins().includes(origin);
