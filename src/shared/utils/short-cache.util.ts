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
// ─────────────────────────────────────────

export interface ShortCache<T> {
  get: (key: string, load: () => Promise<T>) => Promise<T>;
}

export const createShortCache = <T>(ttlMs: () => number, { maxKeys = 500, keep = () => true }: { maxKeys?: number; keep?: (value: T) => boolean } = {}): ShortCache<T> => {
  const entries = new Map<string, { until: number; value: Promise<T> }>();
  return {
    get: (key, load) => {
      const ttl = ttlMs();
      if (ttl <= 0) return load();
      const now = Date.now();
      const hit = entries.get(key);
      if (hit && hit.until > now) return hit.value;
      const value = load();
      const entry = { until: now + ttl, value };
      entries.delete(key);
      entries.set(key, entry);
      // The oldest first (a Map keeps the order things were put in).
      if (entries.size > maxKeys) entries.delete(entries.keys().next().value!);
      const drop = (): void => { if (entries.get(key) === entry) entries.delete(key); };
      value.then((v) => { if (!keep(v)) drop(); }, drop);
      return value;
    },
  };
};
