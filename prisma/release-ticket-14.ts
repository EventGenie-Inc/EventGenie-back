import dotenv from 'dotenv';
dotenv.config();

// ═══════════════════════════════════════════════════════════
//  RELEASE — Ticket 14's existing organisations (Round 9).
//
//  Lists every organisation with its plan today, its custom tier, its
//  active Event Passes and its team; what it becomes under the new plans;
//  and whether anyone in it would be paused. Today's free organisers move
//  to Free. Ndofire Silent Moves is never moved: its state is reported, and
//  Levy gives it a custom tier matching Spark, with an end date as its
//  notice period, on the super admin screen. The rules are in
//  prisma/release-ticket-14-steps.ts.
//
//  A dry run unless --apply is given: nothing changes. --apply refuses,
//  changing nothing, while any organisation would have members paused,
//  unless --allow-pause is given. Every change it makes is in the super
//  admin audit log, by the super admin named with --actor. Safe to re-run:
//  a second run finds nothing to move.
//
//    npx tsx prisma/release-ticket-14.ts
//    npx tsx prisma/release-ticket-14.ts --apply --actor admin@example.com
//    npx tsx prisma/release-ticket-14.ts --apply --actor admin@example.com --allow-pause
//
//  Runs against the database NODE_ENV selects (production: DATABASE_URL_PROD).
// ═══════════════════════════════════════════════════════════

import { ReleaseRefused, runRelease } from './release-ticket-14-steps.js';

const argValue = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const main = async (): Promise<void> => {
  await runRelease({
    apply: process.argv.includes('--apply'),
    allowPause: process.argv.includes('--allow-pause'),
    actorEmail: argValue('--actor'),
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
