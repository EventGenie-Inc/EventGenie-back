import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { guestService } from '../../src/modules/guest/guest.service.js';

// The guest export, written out whole.
export const exportBuffer = async (eventId: string, tenantId: string): Promise<Buffer> => {
  const { write } = await guestService.exportGuests(eventId, 'TENANT_ADMIN', tenantId);
  const out = new PassThrough();
  const [file] = await Promise.all([buffer(out), write(out)]);
  return file;
};
