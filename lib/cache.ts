interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly inflight = new Map<string, Promise<T>>();

  constructor(
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh insertion order for simple LRU behavior
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number = this.defaultTtlMs): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  async getOrSet(
    key: string,
    loader: () => Promise<T>,
    ttlMs: number = this.defaultTtlMs
  ): Promise<{ value: T; cacheHit: boolean }> {
    const cached = this.get(key);
    if (cached !== undefined) {
      return { value: cached, cacheHit: true };
    }

    const pending = this.inflight.get(key);
    if (pending) {
      return { value: await pending, cacheHit: true };
    }

    const promise = loader()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return { value: await promise, cacheHit: false };
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }
}

export const staticCache = new TtlCache<unknown>(300, 5 * 60 * 1000);
export const liveCache = new TtlCache<unknown>(200, 6 * 1000);
