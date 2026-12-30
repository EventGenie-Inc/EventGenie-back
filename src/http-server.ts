import { createServer, type RequestListener, type Server } from 'http';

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
//  Its own file, since importing server.ts starts the server.
// ─────────────────────────────────────────
export const KEEP_ALIVE_TIMEOUT_MS = 120_000;
export const HEADERS_TIMEOUT_MS = 125_000;
export const LISTEN_BACKLOG = 4096;

export const createHttpServer = (app: RequestListener): Server => {
  const server = createServer(app);
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
};
