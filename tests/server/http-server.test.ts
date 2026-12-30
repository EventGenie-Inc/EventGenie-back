import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import net, { type AddressInfo } from 'net';
import { createHttpServer, HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS, LISTEN_BACKLOG } from '../../src/http-server.js';

// ─────────────────────────────────────────
//  KEEP-ALIVE (EG-80, Round 2, fix 5): Render's proxy reuses a connection
//  left unused for up to 75 seconds, so the app must keep it longer, or the
//  visitor gets a 502 for a request the app never saw.
// ─────────────────────────────────────────

const PROXY_IDLE_MS = 75_000;

describe('the server outlasts the proxy', () => {
  it('waits longer than Render’s proxy, and the headers’ limit is above that', () => {
    const server = createHttpServer((_req, res) => res.end('ok'));
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
    expect(server.headersTimeout).toBe(HEADERS_TIMEOUT_MS);
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(PROXY_IDLE_MS);
    expect(HEADERS_TIMEOUT_MS).toBeGreaterThan(KEEP_ALIVE_TIMEOUT_MS);
  });

  it('is the server that is started', () => {
    const text = readFileSync('src/server.ts', 'utf8');
    expect(text).toMatch(/createHttpServer\(app\)\.listen\(\{ port: PORT, backlog: LISTEN_BACKLOG \}/);
    expect(LISTEN_BACKLOG).toBeGreaterThan(511); // Node's own, which a rush overflows
    expect(text).not.toMatch(/\bapp\.listen\(/);
  });

  it('answers a second request on a connection left unused past Node’s own 5 seconds', async () => {
    const server = createHttpServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const socket = net.connect((server.address() as AddressInfo).port, '127.0.0.1');
    let answers = '';
    let closed = false;
    socket.on('data', (d) => (answers += d.toString())).on('close', () => (closed = true)).on('error', () => undefined);
    const ask = () => socket.write('GET / HTTP/1.1\r\nHost: test\r\n\r\n');
    const count = () => answers.match(/HTTP\/1\.1 200/g)?.length ?? 0;
    try {
      ask();
      await new Promise((resolve) => setTimeout(resolve, 8000));
      expect({ closed, answers: count() }).toEqual({ closed: false, answers: 1 });
      ask();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(count()).toBe(2);
    } finally {
      socket.destroy();
      server.closeAllConnections();
      server.close();
    }
  }, 20_000);
});
