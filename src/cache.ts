export type CacheOptions = {
  ttlMs: number;
  maxSize: number;
};

type Entry<T> = {
  value: T;
  expiresAt: number;
};

export class TtlCache<T> {
  #entries = new Map<string, Entry<T>>();
  #inflight = new Map<string, Promise<T>>();
  #ttlMs: number;
  #maxSize: number;

  constructor(options: CacheOptions) {
    this.#ttlMs = options.ttlMs;
    this.#maxSize = options.maxSize;
  }

  get(key: string): T | undefined {
    const entry = this.#entries.get(key);

    if (entry === undefined) {
      return undefined;
    }

    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(key);
      return undefined;
    }

    return entry.value;
  }

  set(key: string, value: T): void {
    const now = Date.now();

    for (const [existingKey, entry] of this.#entries) {
      if (entry.expiresAt <= now) {
        this.#entries.delete(existingKey);
      }
    }

    this.#entries.delete(key);

    while (this.#entries.size >= this.#maxSize) {
      const oldestKey = this.#entries.keys().next().value;

      if (oldestKey === undefined) {
        break;
      }

      this.#entries.delete(oldestKey);
    }

    this.#entries.set(key, {
      value,
      expiresAt: now + this.#ttlMs,
    });
  }

  async getOrFetch(key: string, fetcher: () => Promise<T>): Promise<T> {
    const cached = this.get(key);

    if (cached !== undefined) {
      return cached;
    }

    const pending = this.#inflight.get(key);

    if (pending !== undefined) {
      return pending;
    }

    const promise = fetcher()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        this.#inflight.delete(key);
      });

    this.#inflight.set(key, promise);

    return promise;
  }
}
