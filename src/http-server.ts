import { createServer, type RequestListener, type Server } from 'http';
import { type AddressInfo, type ListenOptions } from 'net';

// ─────────────────────────────────────────
//  THE HTTP SERVER'S TIMEOUTS (EG-80, Round 2)
//
//  Render's proxy keeps its connections to the app open and reuses them,
//  for up to 75 seconds unused. Node closes an unused one after 5 by
//  default, sometimes in the instant the proxy sends the next request down
//  it: the visitor gets a 502 for a request the app never saw. So the app
//  must always be the one that waits longer. Render recommends 120 seconds
//  (render.com/tutorials/when-deploys-go-wrong/runtime-errors, "Render's
//  edge waits up to 75s. Match or exceed that"; read 2026-12-29).
//
//  headersTimeout, the time a request's headers may take, just above it:
//  on some Node versions it also ran while a connection waited unused, and
//  cut it short.
//
//  LISTEN_BACKLOG, how many new connections may wait to be accepted: Node's
//  511 overflowed when 2,000 buyers came at once, and a few got a 502 (the
//  load test's B). 4096 is the most Linux allows by default.
//
//  LISTENERS (EG-80, Round 3), how many sockets share the port. Node takes
//  one new connection per socket on each turn of its event loop (libuv, since
//  1.45), and in a rush a turn takes some 15 ms: with one socket, the last of
//  2,000 people arriving together waited 30 seconds to be let in, while those
//  already connected were served at once, and Paystack's webhooks waited with
//  them. The kernel shares new connections out between the sockets
//  (SO_REUSEPORT). Linux only; elsewhere, and where it is refused, one.
//
//  Its own file, since importing server.ts starts the server.
// ─────────────────────────────────────────
export const KEEP_ALIVE_TIMEOUT_MS = 120_000;
export const HEADERS_TIMEOUT_MS = 125_000;
export const LISTEN_BACKLOG = 4096;

export const LISTENERS = 16;

export const createHttpServer = (app: RequestListener): Server => {
  const server = createServer(app);
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
};

const listen = (server: Server, options: ListenOptions): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options, () => {
      server.off('error', reject);
      resolve();
    });
  });

// Every server listening on `port`, once they all are.
export const startHttpServers = async (app: RequestListener, port: number | string, platform: NodeJS.Platform = process.platform): Promise<Server[]> => {
  const first = createHttpServer(app);
  if (platform === 'linux') {
    try {
      await listen(first, { port: Number(port), backlog: LISTEN_BACKLOG, reusePort: true });
    } catch (err) {
      // In use is in use; anything else means the kernel can't share a port.
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw err;
      console.warn('[server] this system does not share a port between sockets: listening on one');
      const only = createHttpServer(app);
      await listen(only, { port: Number(port), backlog: LISTEN_BACKLOG });
      return [only];
    }
    const taken = (first.address() as AddressInfo).port;
    const others = Array.from({ length: LISTENERS - 1 }, () => createHttpServer(app));
    await Promise.all(others.map((server) => listen(server, { port: taken, backlog: LISTEN_BACKLOG, reusePort: true })));
    return [first, ...others];
  }
  await listen(first, { port: Number(port), backlog: LISTEN_BACKLOG });
  return [first];
};
