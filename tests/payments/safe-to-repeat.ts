import { type Response } from 'supertest';
import { expect } from 'vitest';

// ─────────────────────────────────────────
//  THE SAME PURCHASE SENT AGAIN (EG-80, Round 3)
//
//  What a browser may count on when it repeats a purchase it had no answer
//  to, for each thing that can be bought: two at once are one purchase; one
//  whose start died before Paystack's link was kept is waited for for a
//  minute, then started afresh; one with its link is the same checkout for
//  the whole half hour.
// ─────────────────────────────────────────
export const expectSafeToRepeat = async (buy: {
  start: () => PromiseLike<Response>;
  idOf: (data: Record<string, string>) => string;
  count: () => Promise<number>;
  change: (id: string, data: { authorizationUrl?: null; purchasedAt?: Date }) => Promise<unknown>;
}): Promise<void> => {
  const both = await Promise.all([buy.start(), buy.start()]);
  const first = both.filter((r) => r.status === 200 && r.body.data.reused === false);
  expect(first, JSON.stringify(both.map((r) => r.body))).toHaveLength(1);
  const id = buy.idOf(first[0]!.body.data);
  for (const r of both.filter((x) => x !== first[0])) {
    expect(r.status === 200 ? buy.idOf(r.body.data) : [r.status, r.body.code]).toEqual(r.status === 200 ? id : [409, 'PAYMENT_IN_PROGRESS']);
  }
  expect(await buy.count()).toBe(1);

  await buy.change(id, { authorizationUrl: null });
  const soon = await buy.start();
  expect([soon.status, soon.body.code]).toEqual([409, 'PAYMENT_IN_PROGRESS']);
  await buy.change(id, { purchasedAt: new Date(Date.now() - 61_000) });
  const later = await buy.start();
  expect([later.status, later.body.data?.reused], JSON.stringify(later.body)).toEqual([200, false]);
  const next = buy.idOf(later.body.data);
  expect(next).not.toBe(id);

  await buy.change(next, { purchasedAt: new Date(Date.now() - 29 * 60_000) });
  const same = await buy.start();
  expect([same.status, same.body.data?.reused, same.body.data?.authorizationUrl]).toEqual([200, true, later.body.data.authorizationUrl]);
  expect(await buy.count()).toBe(2);
};
