// Loaded before the app (NODE_OPTIONS=--import) in the load-test container
// only; the app itself knows nothing about it. It gives the process:
//   - a throwaway Firebase service-account key, made at start, so no key file
//     exists anywhere (the emulator switch means it is never used to sign in);
//   - GET :9464/metrics   event-loop delay since the last read, memory, and
//                         the database pool (in use, idle, requests waiting);
//   - GET :9464/profile?seconds=15   where the CPU went, by package or file.
import crypto from 'node:crypto';
import http from 'node:http';
import inspector from 'node:inspector/promises';
import { createRequire } from 'node:module';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { isMainThread } from 'node:worker_threads';

if (process.env.LOAD_TEST === '1' && isMainThread && process.argv[1]?.endsWith('server.js')) {
  if (!process.env.FIREBASE_PRIVATE_KEY) {
    process.env.FIREBASE_PRIVATE_KEY = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey;
  }

  // Every pg pool the app opens, seen when it first connects.
  const pools = new Set();
  const { Pool } = createRequire('/app/')('pg');
  const connect = Pool.prototype.connect;
  Pool.prototype.connect = function (...args) {
    pools.add(this);
    return connect.apply(this, args);
  };

  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let elu = performance.eventLoopUtilization();
  const ms = (ns) => Math.round(ns / 1e5) / 10;

  const metrics = () => {
    const used = performance.eventLoopUtilization(elu);
    elu = performance.eventLoopUtilization();
    const out = {
      cpuMs: (({ user, system }) => (user + system) / 1000)(process.cpuUsage()),
      eventLoop: { p50: ms(delay.percentile(50)), p99: ms(delay.percentile(99)), max: ms(delay.max), utilisation: Math.round(used.utilization * 1000) / 1000 },
      memory: { rssMb: Math.round(process.memoryUsage.rss() / 1048576), heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1048576) },
      pools: [...pools].map((p) => ({ max: p.options.max, total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount })),
    };
    delay.reset();
    return out;
  };

  const owner = (url) => {
    if (!url) return '(native, idle, gc)';
    const pkg = [...url.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)].at(-1);
    if (pkg) return pkg[1];
    if (url.startsWith('node:')) return url;
    return url.replace(/^.*\/app\//, '');
  };

  const profile = async (seconds) => {
    const session = new inspector.Session();
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.start');
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const { profile: p } = await session.post('Profiler.stop');
    session.disconnect();
    // Self time per node, then two views: by owner, and each function's own.
    const self = new Map();
    p.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (p.timeDeltas[i] ?? 0)));
    const total = p.timeDeltas.reduce((a, b) => a + b, 0) || 1;
    const nodes = new Map(p.nodes.map((n) => [n.id, n]));
    const parent = new Map();
    for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const byOwner = new Map(), byFunction = new Map(), byAppFile = new Map();
    const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
    for (const [id, t] of self) {
      const { callFrame } = nodes.get(id);
      const special = callFrame.functionName.startsWith('(') ? callFrame.functionName : null;
      add(byOwner, special ?? owner(callFrame.url), t);
      add(byFunction, special ?? `${callFrame.functionName || 'anonymous'} [${owner(callFrame.url)}]`, t);
      // The nearest of our own files above it: which feature asked for it.
      let at = id;
      while (at !== undefined && !nodes.get(at).callFrame.url.includes('/app/dist/')) at = parent.get(at);
      add(byAppFile, special ?? (at === undefined ? '(async, no app frame)' : owner(nodes.get(at).callFrame.url)), t);
    }
    const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([name, t]) => ({ name, percent: Math.round((t / total) * 1000) / 10 }));
    return { seconds, byOwner: top(byOwner), byFunction: top(byFunction), byAppFile: top(byAppFile) };
  };

  http
    .createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x');
      try {
        const body = url.pathname === '/profile' ? await profile(Math.min(Number(url.searchParams.get('seconds')) || 15, 60)) : metrics();
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err));
      }
    })
    .listen(9464)
    .unref();
}
