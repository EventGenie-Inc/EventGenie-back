import { vi } from 'vitest';
import { eventPassRetirement } from '../../src/modules/event-pass/event-pass.service.js';

// ─────────────────────────────────────────
//  Event Passes and SMS bundles are no longer sold (Ticket 14, Round 8:
//  410 EVENT_PASS_RETIRED / SMS_BUNDLE_RETIRED). A checkout started before
//  the retirement can still be paid, confirmed, reconciled, swept and
//  refunded, and the suites that test those paths start their checkouts
//  the old way, with sales reopened for the test. Call in beforeEach (a
//  file's vi.restoreAllMocks() undoes it).
// ─────────────────────────────────────────
export const reopenEventPassSales = () => vi.spyOn(eventPassRetirement, 'assertOpen').mockImplementation(() => undefined);
