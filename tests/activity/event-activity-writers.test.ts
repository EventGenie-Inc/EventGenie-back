import { readdirSync, readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';

// ─────────────────────────────────────────
//  EG-84: no path changes an event without its activity.
//
//  Every source file that writes the Event or EventDay table is listed here
//  with why its activity stays right. A new writer fails this test until
//  someone decides: call syncEventActivity in its transaction, or list it.
// ─────────────────────────────────────────

const WRITES = /\b(event|eventDay)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|(UPDATE|INSERT INTO|DELETE FROM) "Event(Day)?"/;

const SYNCS = 'its transaction ends with syncEventActivity';
const KNOWN: Record<string, string> = {
  'event/event.repository.ts': 'create syncs itself; its other writes are synced by the callers below',
  'event-day/event-day.repository.ts': 'event-day.service.ts and the full update sync; setCapacity writes only capacity',
  'event-draft/event-draft.service.ts': SYNCS,
  'event-duplicate/event-duplicate.repository.ts': 'event-duplicate.service.ts syncs',
  'event/event-cover-image.util.ts': 'the cover only',
  'event-grant/event-grant.repository.ts': 'grantedInvitationDesigns only',
  'media-retention/media-retention.repository.ts': 'the cover only',
  'registration-settings/registration-settings.repository.ts': 'registration settings only',
  'ticket-sales/ticket-sales.service.ts': 'ticketing and the refund policy only',
  'public-website/public-events.service.ts': 'websiteId only',
};

// Each service, and how many of its writes must sync.
const CALLS: Record<string, number> = {
  'event/event.repository.ts': 1,
  'event/event.service.ts': 5,
  'event-day/event-day.service.ts': 3,
  'event-full-update/event-full-update.repository.ts': 1,
  'event-draft/event-draft.service.ts': 1,
  'event-duplicate/event-duplicate.service.ts': 1,
};

const files = readdirSync('src/modules', { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ path: f.replace(/\\/g, '/'), source: readFileSync(`src/modules/${f}`, 'utf8') }));

describe('every writer of an event or its days', () => {
  it('is known', () => {
    expect(files.filter((f) => WRITES.test(f.source)).map((f) => f.path).sort()).toEqual(Object.keys(KNOWN).sort());
  });

  it('syncs the activity wherever it changes what the calendar shows', () => {
    const calls = Object.fromEntries(
      files
        .filter((f) => !f.path.startsWith('activity/'))
        .map((f) => [f.path, f.source.split('await syncEventActivity(').length - 1] as const)
        .filter(([, count]) => count > 0)
    );
    expect(calls).toEqual(CALLS);
  });
});
