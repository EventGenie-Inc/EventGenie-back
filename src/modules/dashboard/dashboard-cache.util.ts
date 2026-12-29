// ─────────────────────────────────────────
//  THE DASHBOARD'S CACHE (EG-87): each user's last numbers, in memory on this
//  instance, for a minute. One entry a user, good only for the `access` it
//  was worked out with: a change of role, events, vendors, plan or money
//  access is a different one, and the numbers are read again at once.
// ─────────────────────────────────────────

export const DASHBOARD_CACHE_MS = 60_000;
const MAX_USERS = 1_000;

const entries = new Map<string, { access: string; expiresAt: number; value: Promise<unknown> }>();

// The promise is kept, not its answer, so two requests at once share one
// read. One that fails is forgotten.
export const cachedForUser = <T>(userId: string, access: string, compute: () => Promise<T>): Promise<T> => {
  const now = Date.now();
  const hit = entries.get(userId);
  if (hit && hit.access === access && hit.expiresAt > now) return hit.value as Promise<T>;

  const value = compute();
  const entry = { access, expiresAt: now + DASHBOARD_CACHE_MS, value };
  entries.delete(userId);
  if (entries.size >= MAX_USERS) entries.delete(entries.keys().next().value!);
  entries.set(userId, entry);
  value.catch(() => {
    if (entries.get(userId) === entry) entries.delete(userId);
  });
  return value;
};

// For tests.
export const clearDashboardCache = (): void => entries.clear();
