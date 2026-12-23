type QueryScope = 'events' | 'heatmap';
type CacheEntry = { value: unknown; expiresAt: number; size: number };

const maxEntries = 256;
const maxBytes = 4 * 1024 * 1024;
const maxTtlMs = 15_000;

export function getQueryCacheTtl(referenceTime: Date, oldestCreatedAt: Date, hours: number, elapsedMs: number) {
  return Math.min(
    maxTtlMs,
    oldestCreatedAt.getTime() + hours * 60 * 60 * 1000 - referenceTime.getTime() - elapsedMs - 50,
  );
}

export function createQueryCache(now: () => number = () => performance.now()) {
  const entries = new Map<string, CacheEntry>();
  const generations: Record<QueryScope, number> = { events: 0, heatmap: 0 };
  let storedBytes = 0;

  function remove(key: string) {
    const entry = entries.get(key);
    if (entry) storedBytes -= entry.size;
    entries.delete(key);
  }

  return {
    generation(scope: QueryScope) {
      return generations[scope];
    },
    get<T>(scope: QueryScope, key: string): T | undefined {
      const cacheKey = `${scope}\0${key}`;
      const entry = entries.get(cacheKey);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        remove(cacheKey);
        return undefined;
      }
      entries.delete(cacheKey);
      entries.set(cacheKey, entry);
      return entry.value as T;
    },
    set(scope: QueryScope, key: string, value: unknown, ttlMs: number, generation: number) {
      if (generation !== generations[scope] || !Number.isFinite(ttlMs) || ttlMs <= 0) return;
      const serialized = JSON.stringify(value);
      if (serialized === undefined) return;
      const size = Buffer.byteLength(serialized, 'utf8');
      if (size > maxBytes) return;

      const cacheKey = `${scope}\0${key}`;
      remove(cacheKey);
      while (entries.size >= maxEntries || storedBytes + size > maxBytes) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) return;
        remove(oldest);
      }
      entries.set(cacheKey, { value, size, expiresAt: now() + ttlMs });
      storedBytes += size;
    },
    invalidate(scope: QueryScope) {
      generations[scope] += 1;
      for (const key of entries.keys()) {
        if (key.startsWith(`${scope}\0`)) remove(key);
      }
    },
  };
}
