import dotenv from 'dotenv';
dotenv.config();

// ═══════════════════════════════════════════════════════════
//  RELEASE — Ticket 14's existing organisations (Rounds 9 and 9b).
//
//  Lists every organisation with its plan today, its custom tier, its
//  active Event Passes and its team; what it becomes under the new plans;
//  and whether anyone in it would be paused. Everyone moves to Free, but
//  the internal organisation and organisations on a current custom tier,
//  which are never touched. The rules are in
//  prisma/release-ticket-14-steps.ts.
//
//  --end-now <ids|all-subscribed>: also ends those organisations'
//  subscriptions at once on our side (no refund, no Paystack call), then
//  settles them on Free. Disable the subscriptions in the Paystack
//  dashboard first: the script warns about any our records still show as
//  active there. A named id that is excluded is reported as skipped.
//
//  A dry run unless --apply is given: nothing changes. --apply refuses,
//  changing nothing, while any organisation would have members paused,
//  unless --allow-pause is given. Every change it makes is in the super
//  admin audit log, by the super admin named with --actor. Safe to re-run:
//  a second run finds nothing to change.
//
//    npx tsx prisma/release-ticket-14.ts
//    npx tsx prisma/release-ticket-14.ts --end-now all-subscribed
//    npx tsx prisma/release-ticket-14.ts --end-now <id>,<id>
//    npx tsx prisma/release-ticket-14.ts --end-now all-subscribed --apply --actor admin@example.com
//    npx tsx prisma/release-ticket-14.ts --end-now all-subscribed --apply --actor admin@example.com --allow-pause
//
//  Runs against the database NODE_ENV selects (production: DATABASE_URL_PROD).
// ═══════════════════════════════════════════════════════════

import { parseEndNow, ReleaseRefused, runRelease } from './release-ticket-14-steps.js';

// The value after a flag; null when the flag is given with none.
const argValue = (name: string): string | null | undefined => {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  return process.argv[i + 1] ?? null;
};

const main = async (): Promise<void> => {
  await runRelease({
    apply: process.argv.includes('--apply'),
    allowPause: process.argv.includes('--allow-pause'),
    actorEmail: argValue('--actor') ?? undefined,
    endNow: parseEndNow(argValue('--end-now')),
    log: (line) => console.log(line),
  });
};

main()
  .then(() => process.exit(0))
  .catch((err) => {
    if (err instanceof ReleaseRefused) {
      console.error(`✘ ${err.message}`);
    } else {
      console.error('✘ The release script failed:', err);
    }
    process.exit(1);
  });
