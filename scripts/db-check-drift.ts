import 'dotenv/config';
import { ensureShadowExists, fail, resolveShadowUrl, runMigrateDiff, withoutUrls } from './drift-shadow.util.js';

// ─────────────────────────────────────────
//  npm run db:check-drift — do the committed migrations build exactly
//  prisma/schema.prisma? (STEERING "Project rules": must pass before a
//  merge into dev.)
//
//  `prisma migrate diff --from-migrations prisma/migrations --to-schema
//  prisma/schema.prisma --exit-code`, replayed on the local shadow database
//  (scripts/drift-shadow.util.ts). Touches no shared database. Exit 0: no
//  drift. Exit 2: the schema and the migrations differ (the SQL a missing
//  migration would need is printed). Exit 1: the check itself failed.
// ─────────────────────────────────────────

const main = async (): Promise<void> => {
  const shadow = resolveShadowUrl();
  await ensureShadowExists(shadow);
  const result = runMigrateDiff(['--from-migrations', 'prisma/migrations', '--to-schema', 'prisma/schema.prisma', '--script', '--exit-code'], { shadow });
  if (result.status === 0) {
    console.log('[db:check-drift] no drift: the committed migrations build schema.prisma exactly.');
    process.exit(0);
  }
  if (result.status === 2) {
    console.error('[db:check-drift] DRIFT: schema.prisma differs from what the committed migrations build. Missing SQL:\n');
    console.error(result.stdout);
    process.exit(2);
  }
  console.error(withoutUrls(result.stderr ?? ''));
  fail(`prisma migrate diff failed (exit ${result.status}).`);
};

main().catch((err: unknown) => fail(err instanceof Error ? withoutUrls(err.message) : 'unknown error'));
