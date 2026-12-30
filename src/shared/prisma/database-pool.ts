// ─────────────────────────────────────────
//  THE DATABASE CONNECTIONS (EG-80, Round 3)
//
//  Prisma's adapters left pg's defaults: 10 connections, and no limit on how
//  long a request may queue for one. In a rush the queue only grew, and
//  every visitor waited 30 seconds for an error. Now:
//
//  HOW MANY (DATABASE_POOL_MAX, 20). One CPU can't use many. The on-sale rush
//  at 10, 20 and 40 (docs/changelog, eg-80-speed): 10 and 20 sold the same,
//  40 gave up a minute sooner, its transactions held open four times as long
//  by a server with no CPU left to finish them. 20 and not 10 because that
//  database was on the same machine: Neon answers a few milliseconds later,
//  and each connection is held that much longer. Three servers use 60 of the
//  810 Neon's pooler opens for one database at our 0.25 to 8 CU (90% of its
//  901 max_connections; neon.tech/docs/connect/connection-pooling).
//
//  HOW LONG (DATABASE_POOL_WAIT_MS, 5000). A query that can't have a
//  connection by then fails, and its request answers 503. 5 seconds because
//  the same limit covers opening a connection, and Neon waking up takes a
//  few.
//
//  WHO WAITS (DATABASE_BUSY_AFTER_MS, 5000). Before that point, a request
//  that has only just arrived waits at the door while others are queueing for
//  a connection, and is answered 503 with Retry-After if its turn hasn't come
//  by then: it has done nothing yet, so trying again is safe, and those
//  already inside finish. See database-busy.middleware.ts.
// ─────────────────────────────────────────

const setting = (name: string, fallback: number, min: number, max: number): number => {
  const value = Number(process.env[name]?.trim() || fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
};

export const databasePoolConfig = () => ({
  max: setting('DATABASE_POOL_MAX', 20, 2, 200),
  connectionTimeoutMillis: setting('DATABASE_POOL_WAIT_MS', 5000, 500, 60_000),
});
export const busyAfterMs = (): number => setting('DATABASE_BUSY_AFTER_MS', 5000, 50, 60_000);

// The part of pg's Pool this needs (Neon's is a subclass of it).
interface WatchedPool {
  readonly options?: { max?: number };
  readonly waitingCount: number;
}

let pool: WatchedPool | null = null;
export const watchPool = (watched: WatchedPool): void => { pool = watched; };

// How many more requests the pool can take before its own queue is as long as
// it has connections (negative when longer). No pool yet: as many as like.
export const roomForMore = (): number => (pool ? (pool.options?.max ?? 10) - pool.waitingCount : Infinity);

type Factory = { connect: () => Promise<{ underlyingDriver?: () => unknown }> };

// Prisma's adapter builds its own pool as the client connects.
export const watchAdapter = <T extends Factory>(factory: T): T => {
  const connect = factory.connect.bind(factory);
  factory.connect = async () => {
    const adapter = await connect();
    const driver = adapter.underlyingDriver?.();
    if (driver) watchPool(driver as WatchedPool);
    return adapter;
  };
  return factory;
};

// No connection in time: pg's own words, or Prisma's when a transaction
// couldn't start (P2028 is also "took too long", which is not this).
export const isNoConnectionError = (err: unknown): boolean => {
  for (let e = err, depth = 0; e && typeof e === 'object' && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof message !== 'string') continue;
    if (message.includes('timeout exceeded when trying to connect')) return true;
    if (code === 'P2028' && message.includes('Unable to start a transaction in the given time')) return true;
  }
  return false;
};
