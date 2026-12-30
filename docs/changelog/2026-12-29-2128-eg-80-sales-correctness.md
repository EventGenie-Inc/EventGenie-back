# EG-80, scale and load testing: Round 2, ticket sales made correct under load

## Ticket and round

EG-80: scale and load testing for stadium-sized events. Round 2 of three: the
correctness problems Round 1 found in ticket sales
(`2026-12-29-1911-eg-80-load-testing.md`). Round 3 is speed: the event page's
count, the door list, the connection queue, the wait for Google.

## Branch

`feat/eg-80-sales-correctness`, from `origin/dev` at 5060c8c, in the worktree
`.claude/worktrees/feat-eg-80-sales-correctness`.

## Status

Approved by Levy on 2026-12-30 and merged into `dev`, with the emails for a
sold-out payment added at review. The load runs are from before that addition,
which only touches a payment that finds no stock.

## Brief

As given by Levy (2026-12-29), in short.

1. Nobody paid is left without tickets: ask Paystack before giving a hold
   back; if paid, issue the tickets while there is stock, else flag it for a
   refund to `ADMIN_EMAIL` with the CC (added at review, 2026-12-30: and email
   the buyer and the organisation's Tenant Admins); a sweep that checks every pending order
   older than a few minutes.
2. No deadlocks between checkout and payment: one lock order, or better, one
   atomic conditional update. Sold plus held never above the stock.
3. Checkouts for one event run in parallel.
4. The webhook only records the payment and issues the tickets. PDFs and
   emails go to a queue: retried, paced to Resend, visible in system health.
   The buyer sees the tickets at once and the PDF when ready.
5. `keepAliveTimeout` above Render's proxy, documented.
6. A repeated webhook, verify and sweep issue tickets once.
7. Additive migrations only; no real outside service; a revert-and-fail test
   per fix; the full suite and the drift check; A, B and a run with the fake
   Paystack failing, compared with Round 1.

## Audit summary

1. **A hold was given back on a timer**, without asking Paystack. A payment
   arriving later was honoured even when that oversold the event.
2. **A webhook could be answered 200 with nothing done.** Any unique clash
   inside a handler (a ticket number, a guest's email) was taken for "this
   delivery was already processed", so Paystack never sent it again. Found
   while reading for fix 1; not in Round 1's list.
3. **Three lock cycles** (Round 1): checkout took the day, then the type;
   confirming took the type, then the day; and confirming locked the event
   `FOR UPDATE` against every insert that names it.
4. **The day's tickets were counted while its row was locked**, 153 ms near
   sold out.
5. **The PDF and the email were made inside the webhook**, before answering.
   The email wasn't paced. A failed one was tried again every minute.
6. **Render's proxy**: its own guide says its edge keeps unused connections up
   to 75 seconds, and shows `keepAliveTimeout` at 120 seconds
   (render.com/tutorials/when-deploys-go-wrong/runtime-errors). The 75 is a
   comment in that guide's example; Render's reference docs give no number.

## Decisions

1. **Sold out after the hold: refund, never oversell.** Until now a late
   payment was honoured and flagged `oversold`. The brief replaces that. The
   column stays for older orders; nothing sets it any more.
2. **Such an order has no `paidAt`**: the organiser's payout statement lists
   paid orders, and this money goes back to the buyer.
3. **Counters, not locks.** A type already had `soldCount` and `heldCount`;
   a day gets the same (`EventDayTicketCount`), so a sale is one `UPDATE …
   WHERE sold + held + n <= capacity` each. Made on first use from the real
   count, and recounted every ten minutes.
4. **No answer from Paystack is not "unpaid".** Only its own "no such
   transaction" (400, 404), abandoned or failed is. A refused key, a rate limit,
   a 5xx or a timeout keeps the hold, and it is asked again in a minute.
5. **The sweep goes on after the hold is given back**, for 72 hours, less and
   less often: that is as long as Paystack itself keeps retrying a webhook.
6. **The organiser pays that refund**, as for any other (Ticketing Terms 6.1),
   and is who the buyer is told to contact: the address guests already reply to,
   the event's creator, else a Tenant Admin. Organisers have no separate contact
   address on e-velope.
7. **A queue in the database**, of the same shape as the invitations' one, which
   is tied to invitations and couldn't be reused.
8. **The PDF is built again for each download** instead of being stored: no
   private file to protect, and never a cancelled ticket in it.
9. **The sweep and the queue ignore the `ticketing` flag**: switching sales off
   must not strand people who have paid.

## Changes

1. **Paid orders** (`ticket-payment-sweep.service.ts`,
   `ticket-order-confirm.service.ts`): the sweep, the hold given back only by
   it or by Paystack's own "failed", and `UNDER_REVIEW` / `SOLD_OUT` when its
   tickets are gone. Then the queue emails, once each and retried: the buyer
   (who refunds them, and the organiser's address), every active Tenant Admin of
   the organisation (the buyer, the order, and that the refund is theirs to pay,
   Ticketing Terms 6.1), and `ADMIN_EMAIL` with the CC. The admin alert no
   longer says to refund it from Paystack: two refunds would be paid.
2. **Stock** (`ticket-stock.repository.ts`): the only place that changes it, one
   lock order for every path, written at the top of the file.
   `Event … FOR UPDATE` is gone from confirming.
3. **Checkout** (`ticket-order.service.ts`): reads the stock without a lock, to
   word a refusal, and takes it last. Beaten to it, it starts again, up to 5
   times.
4. **The queue** (`ticket-order-job.*`), the PDF endpoints, and
   `health.ticketSales`. PDFs are built one at a time, letting other requests in
   between pages.
5. **Keep-alive** (`src/http-server.ts`): 120 seconds, headers 125, and room for
   4,096 waiting connections.
6. **Webhook duplicates** (`payment-webhook-idempotency.util.ts`): only the
   delivery's own key counts.
7. **Migration** `20261229220000_eg_80_sales_correctness`, additive:
   `TicketOrder.paymentCheckDueAt`, `paymentCheckCount`, `ticketsPdfReadyAt`;
   tables `TicketOrderJob` and `EventDayTicketCount`; an index each on `Invite`
   and `Guest`. Unpaid orders of the last
   30 days are marked to be checked, so anyone already stranded is found on the
   first run.
8. **Load test**: webhooks that never arrive, verifies that fail, buyers who
   close the tab, a proxy that keeps connections 75 seconds like Render's, and
   checks for the counters, the queue and the refunds.

## For the frontend

- The order view has `ticketsPdf`: `'PREPARING' | 'READY' | null`, and
  `refundDue: boolean`. The guest page's orders have `ticketsPdf`.
- PAID with `PREPARING`: show the tickets, and "Preparing your tickets…" where
  the download goes; ask for the status again every few seconds.
- `READY`: `POST /api/ticket-orders/tickets-pdf { token }`, or from the guest page
  `POST /api/rsvp/tickets-pdf { token, orderId }`. The answer is the PDF. 409
  `TICKET_ORDER_PDF_PREPARING` while it isn't ready.
- `refundDue: true` (status `UNDER_REVIEW`, no tickets): the payment came after
  the tickets sold out. Say what the email says: "Your payment of R… for {event}
  came through after the last tickets sold, so no tickets were issued. {seller.name}
  will refund you under their refund policy. We've emailed you how to contact
  them." Don't say "in full" or that e-velope refunds it. `refundPolicy` has the
  policy. Never "Preparing your tickets…" here: `ticketsPdf` is null.
- `POST /api/ticket-orders/status` with `refresh` no longer answers 503 when
  Paystack is silent: 200 with the order as it stands. Keep checking.
- System health: `health.ticketSales` (null if unreadable) with `emails`,
  `paymentChecks` and `refundsDue`.

## Results

Same laptop, sizes and scripts as Round 1. "Failed" is a 5xx or no answer
within 30 seconds. A run stops when over 5% fail or p95 checkout passes 10 s.
Every run below was awake and on mains throughout.

### Before and after

| | Round 1 | Round 2 |
|---|---|---|
| **A warm** stopped | 44 s, at 100 buyers a minute | 192 s, at 1,367 a minute |
| Requests, failed | 140, 5.7% | 5,326, none |
| Deadlocks | 32 | 0 |
| Event page p50 / p95 / p99 | 53 / 336 / 492 ms | 1.4 / 7.0 / 9.2 s |
| Quote | 14 ms / 7.9 s / 8.7 s | 679 ms / 3.5 s / 5.0 s |
| Checkout | 330 ms / 5.2 s / 10.2 s | 1.8 / 7.1 / 8.9 s |
| Order status | 1.0 / 7.8 / 10.2 s | 1.3 / 4.7 / 6.0 s |
| Backend CPU, Postgres CPU (average) | 0.16 of 1, 0.15 of 2 | 0.68 of 1, 0.94 of 2 |
| **A cold** stopped | 26 s, at 100 a minute | 78 s, at 522 a minute |
| Requests, failed | 90, 5.6% | 429, none |
| Deadlocks | 20 | 0 |
| Event page | 135 / 569 ms / 1.1 s | 206 ms / 10.3 s / 11.5 s |
| Quote | 15 / 257 ms / 1.1 s | 54 ms / 6.2 s / 6.3 s |
| Checkout | 523 ms / 1.4 s / 1.7 s | 469 ms / 4.4 s / 9.6 s |
| Order status | 1.5 / 2.3 / 2.4 s | 417 ms / 6.0 s / 8.3 s |
| Backend CPU, Postgres CPU | 0.11 of 1, 0.14 of 0.25 | 0.25 of 1, 0.16 of 0.25 |
| **A warm, past the first break** | into minute 3 (944 a minute) | into minute 5 (1,789 a minute) |
| Requests, failed | 1,552, 16.3% | 8,290, none |
| Checkout p50 / p95 | 10.6 / 24.8 s | 6.7 / 21.9 s |
| Deadlocks, orders paid | 429, 126 | 0, 2,103 |
| Paid without tickets | 1 | 0 |
| **A cold, past the first break** | early minute 2, 13.3% failed, 89 deadlocks | minute 2 (102 s), none failed, 0 deadlocks |
| **A from the quote, warm** | 7.9% failed, 16 deadlocks, minute 1 | none, 0, into minute 5 (1,789 a minute) |
| **A from the quote, cold** | 5.5% failed, 10 deadlocks, minute 1 | none, 0, minute 2 (522 a minute) |
| **B from the event page** | 100% failed, 0 sold, queue 5,402 | the same (queue 5,267): Round 3 |
| **B from checkout**: requests, failed | 2,039, 32% | 2,046, none |
| p50 / p95 / p99 | 26.6 / 30.1 / 30.1 s | 19.0 / 24.3 / 24.6 s |
| Tickets sold of 100, oversold at any look | 100, none | 100, none |
| Told "sold out" or "not enough left" | 1,299 | 1,954: everybody else |
| Deadlocks | 8 | 0 |
| Longest queue for a connection | 2,562 | 2,020 |
| Backend CPU, Postgres CPU | 0.89 of 1, 0.73 of 2 | 0.86 of 1, 0.49 of 2 |
| Paystack's wait for the webhook, p50 | 22.8 s | 2.6 s |

A's times are over the whole run, so Round 2's include far busier minutes. At
the same load they compare like this (warm, checkout p50 / p95):

| Buyers a minute | Round 1 | Round 2 |
|---|---|---|
| 100 | 330 ms / 5.2 s, 5.7% failed | 324 / 728 ms, none failed |
| 522 | 12.8 / 23.2 s, 15.6% failed | 809 ms / 1.3 s |
| 944 | 23.7 / 30.0 s, 26.8% failed | 4.6 / 7.1 s |
| 1,367 | not reached | 9.0 / 10.1 s, stopped |

Four warm runs were made in all. The three before the last changes stopped in
minute 3 (944 a minute), so read warm's limit as about 1,000 a minute.

### With Paystack failing

10% of cards declined, 30% of webhooks never sent, 20% of verifies answered 503.

| | Buyers pay and close the tab | Buyers come back to their order |
|---|---|---|
| Buyers | 1,999 | 1,995 |
| Paid | 1,790 | 1,785 |
| Webhooks never sent | 619 | 584 |
| Paid orders the webhooks left unanswered | 560 | 1 (their page had verified the rest) |
| **Paid without tickets at the end** | **0** | **0** |
| Issued twice, oversold | 0, 0 | 0, 0 |
| Paying to having tickets, p50 / p95 / longest | 1.1 s / 3.8 min / 5.2 min | 1.2 s / 3.0 s / 52 s |

The first column is the sweep alone: it first asks three minutes after
checkout. B with the same failures (before the last changes): 43 paid, 13 of
them left unanswered by the webhooks, all found within 3.5 minutes, none
oversold.

## The new breaking points

For Round 3, by impact:

1. **The event page.** Two counts on every view, of the day's tickets and of
   its guests, are most of the database's work and slow every other request
   down with them. B from the page still fails completely. Without the page
   (from the quote), warm reaches 1,789 a minute instead of about 1,000. The
   day's tickets are now in `EventDayTicketCount`, ready to be read there.
2. **The backend's one CPU**, at 75% on average and full at peaks from about
   1,400 buyers a minute without the page.
3. **The queue for the 10 database connections** still has no limit.
4. **Checkout counts the attending guests of the day** each time (12 to 29 ms,
   growing with buyers, since a buyer is a guest).
5. **Emails at a sale's peak.** The queue sends at most 6 a second, shared with
   invitations (Resend allows 10), and managed about 2 a second while the
   server was at its limit. 20,000 orders would take an hour or more. Tickets
   are on the order page within seconds either way.

## Found along the way

Fixed here:

1. The webhook answering 200 to a payment it had failed on (audit, 2).
2. **"Nothing was charged", told to people who had paid.** When Paystack didn't
   answer the order page's check, the page got a 503 with those words and
   stopped looking. It now shows the order as it stands, keeps looking, and the
   sweep asks again within a minute.
3. **Two missing indexes.** Each payment read every invitation on the platform
   and every guest of the event to find the buyer's: 11 ms and up to 121 ms
   inside the transaction, growing with sales. Now under 1 ms.
4. **A second cause of 502s**: Node lets 511 new connections wait, and 2,000 at
   once overflowed it (up to 9 buyers in one run of B). Now 4,096
   (`LISTEN_BACKLOG`); none in the final runs.

Not fixed:

5. `tests/ticket-sales/legal-checks.test.ts` can fail by chance: its organiser
   has a random name, and a wide one is shortened in the PDF's footer. Seen once
   in eight runs.

## Tests

- New: `eg-80-paid-without-tickets.test.ts` (19), `eg-80-stock-concurrency.test.ts`
  (11), `eg-80-ticket-queue.test.ts` (7), all in `tests/ticket-sales/`, and
  `tests/server/http-server.test.ts` (3).
- Changed: the tests of the old "honoured and flagged oversold" rule.
- Revert-and-fail: 27 broken versions, all caught (the last 6 are the sold-out
  emails: the buyer, the organiser, one admin only, a shared key, an inactive
  admin, an order already refunded), and an unbroken control that
  passes. The lock-order test at first waited on the wrong row, so only the
  stress test caught that one; fixed, and now both do.
- Full suite, 269 files, on mains and awake: 3,121 passed, 10 skipped, 2 failed,
  the two known `db-guard` ones.
- Typechecks, source and tests: clean. `npm run db:check-drift`: no drift.

## Open items / next

1. **An organiser can't record that they refunded a sold-out payment.** A refund
   is recorded by cancelling tickets, and this order has none. Paid by EFT, the
   order stays `refundDue` for the buyer and in system health's `refundsDue`; only
   a refund made in Paystack closes it. It needs a "mark as refunded" action.
   The payment is also left out of the organiser's statement, although Paystack
   did pay it to them.
2. The frontend changes above. Until then buyers see their tickets as before,
   without the PDF download.
3. `keepAliveTimeout` rests on a comment in Render's guide. Ask Render's support
   to confirm 75 seconds before the first stadium sale.
4. The migration adds an index to `Invite` and one to `Guest`. Writes to each
   wait while it is built: seconds at today's size, so deploy it at a quiet time.
5. During a deploy the old server doesn't write the day counters. They are
   recounted within ten minutes; don't deploy during a big sale.
6. An RSVP changing its plus-ones at the same instant as the same guest's
   payment can still deadlock in theory. Paystack or the sweep tries again.
7. Other payment alerts (a wrong amount, a loss) are still emailed inside the
   webhook, after the commit. They are rare.
8. Round 3: speed, then several instances, the hour's soak and the capacity
   table.
