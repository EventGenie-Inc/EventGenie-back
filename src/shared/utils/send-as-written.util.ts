import { setTimeout as sleep } from 'node:timers/promises';
import { type Response } from 'express';
import { reportError } from '../monitoring/error-reporting.js';

// Between the batches of a long read or download. Run flat out, one takes the
// server's whole CPU allowance (1 CPU, counted per 100 ms), and everyone
// waits until the next 100 ms begin; a short rest leaves some for them.
export const restBetweenBatches = (): Promise<void> => sleep(20);

// A download sent as it is made (EG-80, Round 3). A failure once part of it
// has gone cuts the connection: the browser shows a failed download, never a
// file that looks whole and isn't. Before that it is an ordinary error.
export const sendAsWritten = async (res: Response, write: (out: Response) => Promise<void>): Promise<void> => {
  try {
    await write(res);
  } catch (err) {
    if (!res.headersSent) {
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Disposition');
      throw err;
    }
    // The visitor closing the page is not a failure of ours.
    if (!res.destroyed) {
      console.error('[export] failed part of the way through:', err);
      reportError(err);
    }
    res.destroy();
  }
};
