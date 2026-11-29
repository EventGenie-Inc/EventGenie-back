import { describe, it, expect } from 'vitest';
import type { ErrorEvent, EventHint } from '@sentry/node';
import { scrubUrl } from '../../src/shared/monitoring/sentry-scrub.js';
import { buildSentryOptions } from '../../src/shared/monitoring/sentry.config.js';

// ─────────────────────────────────────────
//  A share link's code or token never reaches Sentry: /r/<code> (a text's
//  short link, which opens the invitation) and /e/<shareToken>, as a
//  request's path or after a host in any text. A Cloudinary folder's
//  "/e/<eventId>/" keeps its event id.
// ─────────────────────────────────────────

const CODE = 'AbC123xYz9';
const TOKEN = 'pubtokenNotHex-1234';

describe('share links in Sentry', () => {
  it('scrubUrl masks the code and the token, kept as a route placeholder', () => {
    expect(scrubUrl(`/r/${CODE}`)).toBe('/r/[Filtered]');
    expect(scrubUrl(`/e/${TOKEN}?utm=x`)).toBe('/e/[Filtered]');
    expect(scrubUrl('/r/:value')).toBe('/r/:value');
  });

  it('in an event: its request URL and its message, while a Cloudinary folder keeps its event id', () => {
    const beforeSend = buildSentryOptions('https://public@o0.ingest.sentry.io/0').beforeSend as (e: ErrorEvent, h: EventHint) => ErrorEvent | null;
    const out = beforeSend(
      {
        type: undefined,
        message: `failed for https://go.e-velope.co.za/r/${CODE} and https://go.e-velope.co.za/e/${TOKEN}; file dev/t/tenant1/e/event1/design-render/x`,
        request: { url: `https://go.e-velope.co.za/r/${CODE}`, method: 'GET' },
      } as ErrorEvent,
      {}
    )!;
    const text = JSON.stringify(out);
    expect(text).not.toContain(CODE);
    expect(text).not.toContain(TOKEN);
    expect(text).toContain('dev/t/tenant1/e/event1/design-render/x');
  });
});
