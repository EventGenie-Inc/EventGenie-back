import { createHash, randomBytes } from 'crypto';
import request from 'supertest';
import app from '../../src/app.js';
import { prisma } from '../helpers/team.js';

// ─────────────────────────────────────────
//  The public API's test helpers (Ticket 18, Round 2): a publishable key
//  made straight in the database (the super admin's routes are tested in
//  api-keys.test.ts), and a GET from the website's origin with it.
// ─────────────────────────────────────────

export const WWW = 'https://www.e-velope.co.za';
export const STAGING = 'https://staging.e-velope.co.za';
export const ALLOWED = `${WWW},${STAGING},http://localhost:4200`;

export const makePublicKey = async (createdByUserId: string, allowedOrigins: string[] = [WWW]): Promise<{ id: string; key: string }> => {
  const key = `evl_pk_${randomBytes(32).toString('base64url')}`;
  const row = await prisma.apiKey.create({
    data: {
      name: 'Public API test',
      keyHash: createHash('sha256').update(key).digest('hex'),
      keyPrefix: key.slice(0, 14),
      allowedOrigins,
      // High enough that no test meets the key's own limit.
      rateLimitPerMinute: 1_000_000,
      createdByUserId,
    },
  });
  return { id: row.id, key };
};

// Each call from its own IP, so the per-visitor limit never mixes tests up.
let ipCounter = 0;
const nextIp = (): string => {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

export const publicGet = (
  path: string,
  key: string | null,
  query: Record<string, string | number> = {},
  origin: string | null = WWW
) => {
  const req = request(app).get(path).query(query).set('X-Forwarded-For', nextIp());
  if (key !== null) req.set('X-Api-Key', key);
  if (origin !== null) req.set('Origin', origin);
  return req;
};

// Days from today (UTC midnight), as EventDay.date is stored.
export const inDays = (n: number): Date => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n));
};

// A point about `km` north of a coordinate (1 degree of latitude is about
// 111.19 km).
export const kmNorth = (from: { latitude: number; longitude: number }, km: number) => ({
  latitude: from.latitude + km / 111.195,
  longitude: from.longitude,
});
