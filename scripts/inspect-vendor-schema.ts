import prisma from "../src/shared/prisma/prisma.client.js";

const tables = await prisma.$queryRawUnsafe(
  `SELECT table_name::text AS table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE '%VendorRestore%'`,
);
const cols = await prisma.$queryRawUnsafe(
  `SELECT table_name::text AS table_name,column_name::text AS column_name,data_type::text AS data_type FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('VendorRestoreRequest','VendorSpace','VendorService','Product','StoredFile') ORDER BY table_name,column_name`,
);
const enums = await prisma.$queryRawUnsafe(
  `SELECT t.typname::text AS typname,e.enumlabel::text AS enumlabel FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid WHERE t.typname IN ('StoredFileKind','VendorRestoreRequestStatus') ORDER BY t.typname,e.enumsortorder`,
);
const migrations = await prisma.$queryRawUnsafe(
  `SELECT migration_name::text AS migration_name,finished_at,rolled_back_at FROM "_prisma_migrations" WHERE migration_name LIKE '%vendor_restore%' OR migration_name LIKE '%VendorRestore%' ORDER BY started_at DESC`,
);
console.log(JSON.stringify({ tables, cols, enums, migrations }, null, 2));
await prisma.$disconnect();
