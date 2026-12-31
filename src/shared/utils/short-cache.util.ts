// ─────────────────────────────────────────
//  SHORT CACHES IN MEMORY (EG-80, Round 3)
//
//  For answers a crowd asks for at once (the public event page). Each server
//  keeps its own; nothing is stored longer than its few seconds, a failed
//  load is never kept, and the number of keys is bounded.
//
//  One load serves everyone who asks within `ttlMs` of its start, and those
//  who ask while it runs. `keep` false: it serves only the latter, whose
//  answer is then no older than the one the first of them is waiting for.
//  ttlMs 0 (the tests) keeps and shares nothing.
//
//  `changed` is for whoever writes what a key loads: anyone who asks after it
//  gets a load that started after it. That load waits its turn, so there is
//  still at most one every `ttlMs`, shared by all who are waiting.
// ─────────────────────────────────────────

export interface ShortCache<T> {
  get: (key: string, load: () => Promise<T>) => Promise<T>;
  changed: (key: string) => void;
}

interface Entry<T> {
  until: number;
  value: Promise<T>;
  outOfDate: boolean;
}

export const createShortCache = <T>(ttlMs: () => number, { maxKeys = 500, keep = () => true }: { maxKeys?: number; keep?: (value: T) => boolean } = {}): ShortCache<T> => {
  const entries = new Map<string, Entry<T>>();
  const start = (key: string, load: () => Promise<T>, ttl: number): Promise<T> => {
    const until = Date.now() + ttl;
    const value = load();
    const entry: Entry<T> = { until, value, outOfDate: false };
    entries.delete(key);
    entries.set(key, entry);
    // The oldest first (a Map keeps the order things were put in).
    if (entries.size > maxKeys) entries.delete(entries.keys().next().value!);
    const drop = (): void => { if (entries.get(key) === entry) entries.delete(key); };
    value.then((v) => { if (!keep(v)) drop(); }, drop);
    return value;
  };
  return {
    get: (key, load) => {
      const ttl = ttlMs();
      if (ttl <= 0) return load();
      const hit = entries.get(key);
      const left = hit ? hit.until - Date.now() : 0;
      if (!hit || left <= 0) return start(key, load, ttl);
      if (!hit.outOfDate) return hit.value;
      return new Promise((wake) => { setTimeout(wake, Math.min(left, ttl)); }).then(() => {
        // The first whose time is up starts it; the others find it here.
        const latest = entries.get(key);
        return latest && latest !== hit ? latest.value : start(key, load, ttl);
      });
    },
    changed: (key) => {
      const hit = entries.get(key);
      if (hit) hit.outOfDate = true;
    },
  };
};
