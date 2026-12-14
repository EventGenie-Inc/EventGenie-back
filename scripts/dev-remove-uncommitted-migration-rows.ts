import 'dotenv/config';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { describeDatabase, fail, withoutUrls } from './drift-shadow.util.js';

// ─────────────────────────────────────────
//  ONE-OFF, DEV ONLY: remove the _prisma_migrations rows that have no folder
//  in prisma/migrations (vendor migrations run by hand on dev and never
//  committed). Vendor fix round, 2026-12-13 (Levy), step 2c.
//
//  Run only by Levy, only against dev, and only after the re-dated vendor
//  migration has been proven to bring a clean database and dev to the same
//  schema (step 2b): it changes the migration history only, no table, so
//  dev's schema is untouched, and the next deploy's `migrate deploy` then
//  sees exactly the committed history.
//
//    $env:DEV_CLEANUP_DATABASE_URL = '<dev direct URL>'
//    npx tsx scripts/dev-remove-uncommitted-migration-rows.ts            # lists only
//    npx tsx scripts/dev-remove-uncommitted-migration-rows.ts --apply    # deletes them
//    Remove-Item Env:DEV_CLEANUP_DATABASE_URL
//
//  Refuses: the URL equal to DATABASE_URL_PROD / DATABASE_URL_PROD_DIRECT
//  (when set in .env); a host or database name containing "prod"; a failed
//  or unfinished row (that needs a person, not this script). Deletes only
//  the rows it listed, by name, in one transaction. Never prints a URL.
// ─────────────────────────────────────────

const url = process.env.DEV_CLEANUP_DATABASE_URL ?? fail('Set DEV_CLEANUP_DATABASE_URL in this shell first (see the header of this file).');
const apply = process.argv.includes('--apply');

for (const name of ['DATABASE_URL_PROD', 'DATABASE_URL_PROD_DIRECT'] as const) {
  if (process.env[name] && process.env[name] === url) fail(`This is ${name}. This script is for dev only.`);
}
if (/prod/i.test(describeDatabase(url))) fail('The host or database name says prod. This script is for dev only.');

const committed = new Set(
  readdirSync(join(process.cwd(), 'prisma', 'migrations')).filter((n) => statSync(join(process.cwd(), 'prisma', 'migrations', n)).isDirectory())
);

const main = async (): Promise<void> => {
  console.log(`[dev cleanup] database: ${describeDatabase(url)}${apply ? '' : ' (listing only; --apply to delete)'}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>(
      'SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at FOR UPDATE'
    );
    const stray = rows.filter((r) => !committed.has(r.migration_name));
    if (stray.some((r) => r.finished_at === null || r.rolled_back_at !== null)) {
      await client.query('ROLLBACK');
      fail('A row with no folder is failed or unfinished. Nothing deleted; look at it by hand.');
    }
    console.log(`[dev cleanup] rows with no folder in prisma/migrations (${stray.length}):`);
    for (const r of stray) console.log(`   ${r.migration_name}`);
    if (!apply || stray.length === 0) {
      await client.query('ROLLBACK');
      console.log('[dev cleanup] nothing deleted.');
      return;
    }
    const { rowCount } = await client.query('DELETE FROM "_prisma_migrations" WHERE migration_name = ANY($1::text[])', [stray.map((r) => r.migration_name)]);
    await client.query('COMMIT');
    console.log(`[dev cleanup] deleted ${rowCount} row(s). Tables untouched. Run the drift check again: part 1 should list none.`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
};

main().catch((err: unknown) => fail(err instanceof Error ? withoutUrls(err.message) : 'unknown error'));
