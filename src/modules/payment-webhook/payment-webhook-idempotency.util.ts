import { Prisma } from '@prisma/client';

// This exact delivery was handled before: its dedupe key is already in
// PaystackWebhookEvent. Thrown only for that insert (markDelivery): a unique
// clash anywhere else in a handler (a ticket number, a guest's email) is a
// real failure, to be retried. Until EG-80 any clash was taken for a
// duplicate and answered 200, which left a paid order without its tickets.
export class DuplicateDeliveryError extends Error {
  constructor() {
    super('This webhook delivery was already processed');
    this.name = 'DuplicateDeliveryError';
  }
}

// The DB constraint is what prevents double-processing, not a check first.
export const markDelivery = async (insert: () => Promise<unknown>): Promise<void> => {
  try {
    await insert();
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new DuplicateDeliveryError();
    throw err;
  }
};
