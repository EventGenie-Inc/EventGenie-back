import { Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  JOINS POSTGRES CAN'T GET WRONG (EG-80, Round 3d)
//
//  Postgres plans a join from its statistics, which it takes now and then. If
//  it last looked while a table was all but empty, it goes on believing the
//  table has one row, however many were added since (an import, a big sale).
//  Reading a whole index then looks as cheap as looking one row up in it, so
//  a join read the whole table once per guest: 5,000 guests took 5 seconds,
//  95,000 never finished.
//
//  A FULL JOIN has no such plan: Postgres can only hash or sort both sides,
//  reading each once. OFFSET 0 keeps the conditions outside, or Postgres
//  would turn it back into an ordinary join.
//
//  Each side is a SELECT with a column "k", what they are matched on, and is
//  read whole: limit it to its event or day, by an index. `columns` names
//  what to keep, from l and r. For counts, not for one row or one page.
// ─────────────────────────────────────────

const joined = (left: Prisma.Sql, right: Prisma.Sql, columns: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT ${columns}, l."in" AS "inLeft", r."in" AS "inRight"
  FROM (SELECT s.*, true AS "in" FROM (${left}) s) l
  FULL JOIN (SELECT s.*, true AS "in" FROM (${right}) s) r ON l."k" = r."k"
  OFFSET 0`;

// Rows of both (an inner join).
export const inBoth = (left: Prisma.Sql, right: Prisma.Sql, columns: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`SELECT * FROM (${joined(left, right, columns)}) j WHERE "inLeft" AND "inRight"`;

// Every row of the left, with the right's where there is one (a left join).
export const withAny = (left: Prisma.Sql, right: Prisma.Sql, columns: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`SELECT * FROM (${joined(left, right, columns)}) j WHERE "inLeft"`;

// Rows of the left with none on the right (NOT EXISTS).
export const without = (left: Prisma.Sql, right: Prisma.Sql, columns: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`SELECT * FROM (${joined(left, right, columns)}) j WHERE "inLeft" AND "inRight" IS NULL`;
