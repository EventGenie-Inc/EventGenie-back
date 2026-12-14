import { defineConfig } from 'prisma/config';

// ─────────────────────────────────────────
//  PRISMA CONFIG FOR THE DRIFT CHECK ONLY (scripts/migration-drift-check.ts)
//
//  Never the app's or a migration's config: no dotenv, no fallback. Both
//  URLs come from the environment of the one command that runs the check,
//  never from a file. The target is only read (`prisma migrate diff` is
//  read-only); the shadow is a throwaway database on the local Postgres
//  that Prisma empties and rebuilds from prisma/migrations.
// ─────────────────────────────────────────

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run this through scripts/migration-drift-check.ts.`);
  return value;
};

// db:check-drift compares with schema.prisma and never opens a target, but
// Prisma wants a datasource that isn't the shadow: a local name that is
// never connected to, so no shared database is ever named.
const unusedLocalTarget = (): string => {
  const u = new URL(required('DRIFT_SHADOW_DATABASE_URL'));
  u.pathname = '/evelope_drift_unused';
  return u.toString();
};

export default defineConfig({
  // Relative to this file.
  schema: 'schema.prisma',
  datasource: {
    url: process.env.DRIFT_TARGET_DATABASE_URL ?? unusedLocalTarget(),
    shadowDatabaseUrl: required('DRIFT_SHADOW_DATABASE_URL'),
  },
});
