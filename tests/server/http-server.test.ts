import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import net, { type AddressInfo } from 'net';
import { createHttpServer, HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS, LISTENERS, LISTEN_BACKLOG, startHttpServers } from '../../src/http-server.js';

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
    expect(text).toMatch(/await startHttpServers\(app, PORT\)/);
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

// EG-80, Round 3: one socket lets in one new connection per turn of the event
// loop, so the last of 2,000 people arriving together waited 30 seconds.
describe('several sockets share the port', () => {
  afterEach(() => vi.restoreAllMocks());
  const asked: net.ListenOptions[] = [];
  // What the kernel would do: only Linux shares a port, so here each socket
  // gets one of its own (or is refused, as on a system that can't).
  const kernel = (refuse?: string) => {
    asked.length = 0;
    const real = net.Server.prototype.listen;
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server, options: unknown, done: unknown) {
      asked.push(options as net.ListenOptions);
      const { reusePort } = options as net.ListenOptions;
      if (reusePort && refuse) {
        queueMicrotask(() => this.emit('error', Object.assign(new Error(refuse), { code: refuse })));
        return this;
      }
      return (real as (...a: unknown[]) => net.Server).call(this, { port: 0, host: '127.0.0.1' }, done);
    } as never);
  };
  const close = (servers: { close: () => unknown }[]) => servers.forEach((s) => s.close());

  it('on Linux, several of them, each with the long backlog and the timeouts, each answering', async () => {
    kernel();
    const servers = await startHttpServers((_req, res) => res.end('ok'), '0', 'linux');
    try {
      expect(LISTENERS).toBeGreaterThanOrEqual(8);
      expect(servers).toHaveLength(LISTENERS);
      expect(asked.every((o) => o.reusePort === true && o.backlog === LISTEN_BACKLOG)).toBe(true);
      expect(new Set(asked.slice(1).map((o) => o.port)).size).toBe(1); // the first one's port
      for (const server of servers) {
        expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
        const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { connection: 'close' } });
        expect(await res.text()).toBe('ok');
      }
    } finally {
      close(servers);
    }
  });

  it('where a port can’t be shared, one socket; a port in use still stops the start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    kernel('ENOTSUP');
    const servers = await startHttpServers((_req, res) => res.end('ok'), 0, 'linux');
    close(servers);
    expect([servers.length, asked.at(-1)!.reusePort, asked.at(-1)!.backlog]).toEqual([1, undefined, LISTEN_BACKLOG]);
    kernel('EADDRINUSE');
    await expect(startHttpServers((_req, res) => res.end('ok'), 0, 'linux')).rejects.toMatchObject({ code: 'EADDRINUSE' });
    vi.restoreAllMocks();
    const elsewhere = await startHttpServers((_req, res) => res.end('ok'), 0, 'win32');
    close(elsewhere);
    expect(elsewhere).toHaveLength(1);
  });
});
