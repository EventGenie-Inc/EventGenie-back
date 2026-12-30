# EG-80, Round 2c: recording the refund of a payment that came after sell-out

## Ticket and round

EG-80, scale and load testing. Round 2 (`2026-12-29-2128-eg-80-sales-correctness.md`)
stopped overselling: a payment that arrives after its tickets have sold out
gets no tickets, and the organiser must refund it. This closes the two gaps it
left: the organiser couldn't record that refund, and the payout statement left
the payment out although Paystack had paid it to them.

## Branch

`feat/eg-80-sold-out-refunds`, from `origin/dev` at c8ef362, in the worktree
`.claude/worktrees/feat-eg-80-sold-out-refunds`.

## Status

Built and tested, 2026-12-30. Merged into `dev` as the brief asks.

## Brief

As given by Levy (2026-12-30), in short.

1. "Mark as refunded" for an order with `refundDue: true`: for those who manage
   the event's ticket sales, with a required note and the date. Who and when,
   audited; the order refunded, `refundDue` cleared, system health no longer
   counting it. The buyer reads "{seller.name} has recorded your refund of
   R<amount> on <date>."
2. The payout statement and its CSV list these payments as their own rows, due
   or refunded, with the amount received and the fees, so it matches the
   payout. The totals say what's included.
3. Frontend notes. Revert-and-fail tests, the full suite, the drift check.

## Audit summary

1. **A refund could only be recorded by cancelling tickets**
   (`TicketRefundRecord`, `ticket-sales-orders.service.ts`), and these orders
   have none.
2. **`REFUNDED` already means "refunded through Paystack"**: the statement gives
   such an order no net, because the money went back. When the organiser pays
   by EFT, it didn't: Paystack's payout still has it.
3. **The statement lists orders with a `paidAt`**, and these have none.
4. **The CSV had no totals.**

## Decisions

1. **The order becomes `REFUNDED`, with `organiserRefundedOn` set.** That date is
   what tells an organiser's own refund from Paystack's.
2. **Still no `paidAt`**: nothing was sold, and other code takes a `paidAt` for a
   sale. The payment's date is `soldOutPaidAt`, which the statement lists.
3. **The details go in the existing `TicketRefundRecord`** (the whole amount, the
   day, the note, who), so the refunds list and its spreadsheet have it too,
   with no tickets.
4. **The refund stays in the statement's totals.** The organiser pays the buyer
   themselves, so the payout doesn't change. The totals say so in words.
5. **Marked again, the first record stands** and is returned (200,
   `alreadyRecorded: true`): a double click or a colleague changes nothing.
6. **It can't be undone**, like cancelling tickets. The date can't be before the
   payment or after today (South Africa).
7. **Paystack refunds it after all** (or a chargeback is lost): the order is taken
   back as before and leaves the totals, even after the organiser's record.
8. **The buyer never sees the note.** They aren't emailed either: the brief asks
   for the order page only.

## Changes

1. Migration `20261230130000_eg_80_sold_out_refunds`, additive:
   `TicketOrder.soldOutPaidAt` (backfilled from the ledger) and
   `organiserRefundedOn`.
2. `POST …/ticket-sales/orders/:orderId/refunded` (`markRefunded`), audited as
   `TICKET_ORDER_REFUND_RECORDED` in the same transaction.
3. The order view's `organiserRefund`; the organiser's orders list has
   `soldOutPaidAt`, `refundDue` and `organiserRefundedOn`.
4. The statement: `kind`, `statusLabel`, `refundDue` and `refundedOn` per row,
   `paidAfterSellOut` and `includes` in the totals, and a last "Total" line in
   the CSV.
5. The organiser's "Refund due to a buyer" email says to mark the order once paid.

## For the frontend

**Mark as refunded.** Show it on an order with `refundDue: true` (the organiser's
orders list, `GET …/ticket-sales/orders`), for the people who can cancel tickets.

```
POST /api/events/:eventId/ticket-sales/orders/:orderId/refunded
  { refundedOn: 'YYYY-MM-DD', note }        both required; note up to 200 characters
→ { orderId, status: 'REFUNDED', refundDue: false, refundRecordId, amountCents,
    refundedOn, note, recordedByUserId, recordedAt, alreadyRecorded }
```

- `alreadyRecorded: true`: somebody had done it; show the record returned.
- 422 `TICKET_REFUND_NOTE_REQUIRED`, `TICKET_REFUND_DATE_REQUIRED`,
  `TICKET_CANCEL_REFUND_INVALID` (a bad date, in the future, before the payment,
  or a note too long). 409 `TICKET_REFUND_NOT_DUE`: reload the order. 404
  `TICKET_ORDER_NOT_FOUND`.
- Say before sending: it moves no money, and it can't be undone.

**The buyer's order page.**

| State | Show |
|---|---|
| `refundDue: true` (`UNDER_REVIEW`) | Round 2's words: the payment came too late and the organiser will refund it |
| `organiserRefund` not null (`REFUNDED`) | `organiserRefund.message`: "{seller.name} has recorded your refund of R… on …." (`amountCents`, `refundedOn` too) |
| `REFUNDED`, `organiserRefund: null` | as today: refunded through Paystack |

**The payout statement** (`GET …/ticket-sales/statement`).

- Each row: `kind: 'SALE' | 'PAID_AFTER_SELL_OUT'`, `statusLabel` (show it as is),
  `refundDue`, `refundedOn`. A `PAID_AFTER_SELL_OUT` row has `tickets: 0`; its
  amounts and `netCents` are like any other's.
- Labels: "Paid after sell-out: refund due", "Paid after sell-out: refunded on
  2026-12-30".
- `totals.includes`: a sentence to show under the totals.
  `totals.paidAfterSellOut { orders, guestPaidCents, netCents, refundDueOrders,
  refundDueCents }`: part of the totals, not on top of them.
- The CSV has the same rows and now ends with a "Total" line.

## Tests

- New: `tests/ticket-sales/eg-80-sold-out-refunds.test.ts` (12).
- Changed: Round 2's test that the statement left the payment out, and the exact
  totals in `who-pays-fees.test.ts`.
- Revert-and-fail: 18 broken versions, all caught, and an unbroken control that
  passes. The first try missed the role check (the vendor in the test wasn't on
  the event, so was refused anyway); the test now uses one who is.
- Full suite, on mains and awake: 270 files, 3,132 passed, 10 skipped, 3 failed: the
  two known `db-guard` ones, and once `legal-checks.test.ts`, by the chance Round
  2 described (a random organiser name too wide for the PDF's footer). Run again
  three times, it passed each time. Left as it is: not part of this.
- Typechecks, source and tests: clean. `npm run db:check-drift`: no drift.

## Open items / next

1. The frontend changes above.
2. `PaymentMismatch` rows, these payments' included, stay open in the super
   admin's list: nothing in the backend closes one yet. System health's
   `refundsDue` is the count to follow.
3. A second payment for the same order (`PAYMENT_DUPLICATE`) is also split to the
   organiser and isn't on the statement. It is refunded from Paystack, which
   takes it back; until then the payout is higher than the statement.
