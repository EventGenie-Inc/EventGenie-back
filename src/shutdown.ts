import prisma from './shared/prisma/prisma.client.js';
import { stopAnalytics } from './modules/analytics/analytics-buffer.js';

// What a stopping server finishes first (server.ts's SIGINT and SIGTERM):
// the counts still in memory are saved while there is a database to save
// them to. Its own file, since importing server.ts starts the server.
export const closeDown = async (): Promise<void> => {
  await stopAnalytics();
  await prisma.$disconnect();
};
