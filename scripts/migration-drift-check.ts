import 'dotenv/config';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { describeDatabase, ensureShadowExists, fail, resolveShadowUrl, runMigrateDiff, withoutUrls } from './drift-shadow.util.js';

// ─────────────────────────────────────────
//  MIGRATION DRIFT CHECK (read-only on the target)
//
//  What does a shared database (dev) hold that the repository doesn't?
//
//    1. Rows in its _prisma_migrations with no folder in prisma/migrations
//       (migrations run by hand and never committed), plus failed or
//       rolled-back rows, and committed folders it hasn't applied.
//    2. `prisma migrate diff` from the committed migrations (replayed on a
//       throwaway shadow database on the LOCAL Postgres) to the target:
//       the SQL that would turn a database built from the repository into
//       the target. Empty means no drift.
//
//  Run by Levy, never by an agent. The target's URL is given in the
//  environment of this one shell, never written to a file (PowerShell):
//
//    $env:DRIFT_TARGET_DATABASE_URL = '<the database's direct URL>'
//    npx tsx scripts/migration-drift-check.ts
//    Remove-Item Env:DRIFT_TARGET_DATABASE_URL
//
//  The shadow database: scripts/drift-shadow.util.ts.
//
//  Nothing on the target is written: part 1 reads in a READ ONLY
//  transaction; part 2 only introspects it. No connection string is ever
//  printed (host and database name only).
// ─────────────────────────────────────────

const MIGRATIONS_DIR = join(process.cwd(), 'prisma', 'migrations');

const target = process.env.DRIFT_TARGET_DATABASE_URL ?? fail('Set DRIFT_TARGET_DATABASE_URL in this shell first (see the header of this file).');
const shadow = resolveShadowUrl();
if (describeDatabase(shadow) === describeDatabase(target)) fail('The shadow database and the target are the same database.');

const committedFolders = (): string[] =>
  readdirSync(MIGRATIONS_DIR).filter((name) => statSync(join(MIGRATIONS_DIR, name)).isDirectory()).sort();

interface MigrationRow {
  migration_name: string;
  started_at: Date;
  finished_at: Date | null;
  rolled_back_at: Date | null;
  applied_steps_count: number;
}

const readTargetHistory = async (): Promise<MigrationRow[]> => {
  const client = new pg.Client({ connectionString: target });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const { rows } = await client.query<MigrationRow>(
      'SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count FROM "_prisma_migrations" ORDER BY started_at, migration_name'
    );
    await client.query('ROLLBACK');
    return rows;
  } finally {
    await client.end();
  }
};

const iso = (d: Date | null): string => (d ? d.toISOString() : '-');

const main = async (): Promise<void> => {
  console.log(`[drift check] target: ${describeDatabase(target)}`);
  console.log(`[drift check] shadow: ${describeDatabase(shadow)} (local, emptied by Prisma)`);

  // ── 1. History ─────────────────────────
  const folders = committedFolders();
  const folderSet = new Set(folders);
  const rows = await readTargetHistory();
  const applied = new Set(rows.map((r) => r.migration_name));

  const notInRepo = rows.filter((r) => !folderSet.has(r.migration_name));
  const unfinished = rows.filter((r) => r.finished_at === null || r.rolled_back_at !== null);
  const notApplied = folders.filter((f) => !applied.has(f));

  console.log(`\n== 1. _prisma_migrations: ${rows.length} row(s); ${folders.length} committed folder(s)`);
  console.log(`\n-- Rows with no folder in prisma/migrations (${notInRepo.length}):`);
  for (const r of notInRepo) {
    console.log(`   ${r.migration_name}  started ${iso(r.started_at)}  finished ${iso(r.finished_at)}  rolled back ${iso(r.rolled_back_at)}  steps ${r.applied_steps_count}`);
  }
  console.log(`\n-- Failed or rolled-back rows (${unfinished.length}):`);
  for (const r of unfinished) console.log(`   ${r.migration_name}  finished ${iso(r.finished_at)}  rolled back ${iso(r.rolled_back_at)}`);
  console.log(`\n-- Committed folders not applied there (${notApplied.length}):`);
  for (const f of notApplied) console.log(`   ${f}`);

  // ── 2. Schema difference ───────────────
  await ensureShadowExists(shadow);
  console.log('\n== 2. prisma migrate diff: committed migrations -> target (SQL that would make a repo-built database match it)\n');
  const result = runMigrateDiff(['--from-migrations', 'prisma/migrations', '--to-config-datasource', '--script'], { target, shadow });
  if (result.stdout) console.log(result.stdout.trim() || '-- (empty: no difference)');
  if (result.status !== 0) {
    console.error(withoutUrls(result.stderr ?? ''));
    fail(`prisma migrate diff failed (exit ${result.status}).`);
  }
  console.log('\n[drift check] done. Nothing on the target was changed.');
};

main().catch((err: unknown) => {
  // The message only, without any URL: a driver error can carry one.
  fail(err instanceof Error ? withoutUrls(err.message) : 'unknown error');
});
