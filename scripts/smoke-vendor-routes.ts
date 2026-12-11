import prisma from '../src/shared/prisma/prisma.client.js';
import { vendorRestoreService } from '../src/modules/vendor/vendor-restore.service.js';

try {
  const result = await vendorRestoreService.list({ status: 'PENDING', limit: 20 });
  console.log(JSON.stringify({ ok: true, count: result.items.length, nextCursor: result.nextCursor }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
