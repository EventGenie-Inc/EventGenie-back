import { createShortCache } from '../../shared/utils/short-cache.util.js';
import { type DoorCounts } from './check-in.types.js';
import { countDoor } from './roster.repository.js';

// ─────────────────────────────────────────
//  THE DOOR'S NUMBERS, COUNTED ONCE FOR EVERY SCANNER (EG-80, Round 3c)
//
//  Every scanner asks how many are in after each scan. Each server counts a
//  day at most once a second, and everyone who asks meanwhile shares it.
//
//  A scanner's answer always has its own scan in it: whatever records or
//  undoes a check-in calls `changed`, and whoever asks after that waits for
//  the next count (a second at most) instead of getting the last one. Nothing
//  that records a check-in waits for anything: `changed` sets one flag.
//  A scan recorded by another server can be missing for that second.
//
//  Who may see the numbers is never shared: check-in.service.ts checks every
//  request before it asks here.
// ─────────────────────────────────────────

export const DOOR_COUNTED_EVERY_MS = 1000;

const shared = createShortCache<DoorCounts>(() => DOOR_COUNTED_EVERY_MS);

export const doorCounts = {
  get: (eventId: string, dayId: string): Promise<DoorCounts> => shared.get(dayId, () => countDoor(eventId, dayId)),
  changed: (dayId: string): void => shared.changed(dayId),
};
