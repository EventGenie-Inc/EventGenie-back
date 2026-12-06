import { type EventPassTier, type EventPassTierConfig, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Db = Prisma.TransactionClient | typeof prisma;

// EventPassTierConfig (Ticket 9, Round A2): the settings a pass tier has of
// its own. Read through this object so a test's spy is honoured.
export const eventPassTierConfigRepository = {
  findAll: (db: Db = prisma): Promise<EventPassTierConfig[]> =>
    db.eventPassTierConfig.findMany({ orderBy: { passTier: 'asc' } }),

  findByPassTier: (passTier: EventPassTier, db: Db = prisma): Promise<EventPassTierConfig | null> =>
    db.eventPassTierConfig.findUnique({ where: { passTier } }),

  // The migration creates all three rows; upsert keeps a database without
  // them (a fresh test database reset by hand) working.
  setTicketCommission: (passTier: EventPassTier, ticketCommissionBps: number, db: Db = prisma): Promise<EventPassTierConfig> =>
    db.eventPassTierConfig.upsert({
      where: { passTier },
      create: { passTier, ticketCommissionBps },
      update: { ticketCommissionBps },
    }),
};
