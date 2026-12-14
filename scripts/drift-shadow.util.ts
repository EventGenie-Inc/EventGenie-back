import { join } from 'path';
import { spawnSync, type SpawnSyncReturns } from 'child_process';
import pg from 'pg';

// ─────────────────────────────────────────
//  THE LOCAL SHADOW DATABASE for `prisma migrate diff --from-migrations`
//  (scripts/migration-drift-check.ts, scripts/db-check-drift.ts).
//
//  Prisma replays prisma/migrations into it, so it is emptied every time:
//  DRIFT_SHADOW_DATABASE_URL when set, else DATABASE_URL_TEST's server and
//  login with the database `evelope_drift_shadow`, created if missing.
//  Refused unless it is on this machine and isn't the test database.
// ─────────────────────────────────────────

export const SHADOW_DATABASE = 'evelope_drift_shadow';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export const fail = (message: string): never => {
  console.error(`\n[drift] ${message}`);
  process.exit(1);
};

// host/database, never the login.
export const describeDatabase = (url: string): string => {
  const u = new URL(url);
  return `${u.hostname}/${u.pathname.replace(/^\//, '')}`;
};

const databaseName = (url: string): string => new URL(url).pathname.replace(/^\//, '');

export const resolveShadowUrl = (): string => {
  let shadow = process.env.DRIFT_SHADOW_DATABASE_URL;
  if (!shadow) {
    const test = process.env.DATABASE_URL_TEST ?? fail('Set DRIFT_SHADOW_DATABASE_URL, or DATABASE_URL_TEST in .env, for the local shadow database.');
    const u = new URL(test);
    u.pathname = `/${SHADOW_DATABASE}`;
    shadow = u.toString();
  }
  const host = new URL(shadow).hostname;
  if (!LOCAL_HOSTS.has(host)) fail(`The shadow database must be on this machine (got host ${host}). Prisma empties it.`);
  if (process.env.DATABASE_URL_TEST && databaseName(shadow) === databaseName(process.env.DATABASE_URL_TEST)) {
    fail('The shadow database must not be the test database. Prisma empties it.');
  }
  return shadow;
};

export const ensureShadowExists = async (shadow: string): Promise<void> => {
  const name = databaseName(shadow);
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) fail(`Refusing to use a shadow database named '${name}'.`);
  const admin = new URL(shadow);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) {
      await client.query(`CREATE DATABASE "${name}"`);
      console.log(`[drift] created the local shadow database ${name}`);
    }
  } finally {
    await client.end();
  }
};

// `prisma migrate diff` with prisma/drift-check.config.ts, by this Node's
// own Prisma CLI (no shell). The URLs go in the child's environment only.
export const runMigrateDiff = (args: string[], env: { target?: string; shadow: string }): SpawnSyncReturns<string> =>
  spawnSync(
    process.execPath,
    [join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'diff', '--config', 'prisma/drift-check.config.ts', ...args],
    {
      env: { ...process.env, DRIFT_SHADOW_DATABASE_URL: env.shadow, ...(env.target ? { DRIFT_TARGET_DATABASE_URL: env.target } : {}) },
      encoding: 'utf8',
    }
  );

export const withoutUrls = (text: string): string => text.replace(/postgres(ql)?:\/\/\S+/g, '<url>');
