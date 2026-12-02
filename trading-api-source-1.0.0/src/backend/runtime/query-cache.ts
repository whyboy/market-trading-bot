import { readWithSignal } from "./abort";

interface Entry<T> {
  expires: number;
  value?: T;
  error?: Error;
  promise?: Promise<T>;
  controller: AbortController;
  readers: number;
}
/** Bounded single-flight cache. Cancelling one reader never cancels other readers. */
export class QueryCache<T> {
  private entries = new Map<string, Entry<T>>();
  private expiryTimer?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly capacity = 128,
    private readonly errorTtl = 3000,
  ) {}
  async get(
    key: string,
    ttl: number,
    signal: AbortSignal,
    fetch: (signal: AbortSignal) => Promise<T>,
    start: "deferred" | "immediate" = "deferred",
  ): Promise<T> {
    signal.throwIfAborted();
    let entry = this.entries.get(key);
    if (entry && !entry.promise && entry.expires > Date.now()) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      if (entry.error) throw entry.error;
      return entry.value!;
    }
    if (!entry?.promise) {
      if (!entry && this.entries.size >= this.capacity) {
        const idle = [...this.entries].find(([, entry]) => !entry.readers);
        if (!idle) throw new Error("行情请求过多，请稍后重试。");
        idle[1].controller.abort();
        this.entries.delete(idle[0]);
      }
      entry = { expires: 0, controller: new AbortController(), readers: 0 };
      this.entries.set(key, entry);
      const current = entry;
      // Ordered broker queues must register reads before a subsequent write is submitted.
      const read = () => fetch(current.controller.signal);
      current.promise = (
        start === "immediate"
          ? new Promise<T>((resolve) => resolve(read()))
          : Promise.resolve().then(read)
      )
        .then(
          (value) => {
            current.value = value;
            current.expires = Date.now() + ttl;
            return value;
          },
          (error) => {
            current.error = error instanceof Error ? error : new Error("行情查询失败。");
            current.expires = Date.now() + this.errorTtl;
            throw current.error;
          },
        )
        .finally(() => {
          current.promise = undefined;
        });
    }
    const current = entry;
    current.readers++;
    try {
      return await readWithSignal(signal, () => current.promise!);
    } finally {
      current.readers--;
      if (!current.readers && current.promise) {
        current.controller.abort();
        if (this.entries.get(key) === current) this.entries.delete(key);
      }
      this.collectExpired();
    }
  }
  private collectExpired() {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    const now = Date.now();
    let next = Infinity;
    for (const [key, entry] of this.entries) {
      if (entry.readers || entry.promise) continue;
      if (entry.expires <= now) this.entries.delete(key);
      else next = Math.min(next, entry.expires);
    }
    if (Number.isFinite(next)) {
      this.expiryTimer = setTimeout(() => this.collectExpired(), next - now);
      this.expiryTimer.unref();
    }
  }
  values() {
    return [...this.entries.values()]
      .filter((entry) => !entry.error && entry.value !== undefined)
      .map((entry) => entry.value!);
  }
  clear() {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear();
  }
}

/** Share concurrent reads without retaining a completed payload or failure. */
export class InFlightQueries<T> {
  private readonly queries = new QueryCache<T>(128, 0);

  get(
    key: string,
    signal: AbortSignal,
    fetch: (signal: AbortSignal) => Promise<T>,
    start?: "deferred" | "immediate",
  ) {
    return this.queries.get(key, 0, signal, fetch, start);
  }

  clear() {
    this.queries.clear();
  }
}
