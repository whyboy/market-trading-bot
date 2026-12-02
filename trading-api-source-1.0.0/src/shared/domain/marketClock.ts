import type { MarketClockSnapshot } from "../contracts/market-clock";

/** Each process keeps a local monotonic projection of the main process clock. */
export class MarketClock {
  private revision = 0;
  private anchor?: { time: number; receivedAt: number };
  private readonly listeners = new Set<() => void>();

  now = () => {
    const anchor = this.anchor;
    return anchor ? anchor.time + (performance.now() - anchor.receivedAt) : Date.now();
  };

  snapshot = (): MarketClockSnapshot => ({
    revision: this.revision,
    calibratedTime: this.anchor ? this.now() : null,
  });

  apply({ revision, calibratedTime }: MarketClockSnapshot) {
    if (revision <= this.revision) return;
    this.revision = revision;
    this.anchor =
      calibratedTime === null ? undefined : { time: calibratedTime, receivedAt: performance.now() };
    for (const listener of this.listeners) listener();
  }

  getRevision = () => this.revision;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const marketClock = new MarketClock();
