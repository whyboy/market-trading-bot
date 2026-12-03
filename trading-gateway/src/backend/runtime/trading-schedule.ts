import { marketClock } from "@shared/domain/marketClock";
import { isTradingSession, marketDate } from "@shared/domain/tradingTime";

/**
 * Local A-share trading session detector (Beijing time Mon-Fri 09:15-11:35 / 13:00-15:05).
 * Decoupled from external market-data providers so Trading_API runs standalone.
 */
export class TradingSchedule {
  async get(limit = 1, signal?: AbortSignal, today = marketDate()): Promise<string[]> {
    signal?.throwIfAborted();
    const days: string[] = [];
    for (let time = Date.parse(`${today}T00:00:00Z`); days.length < limit; time -= 86_400_000) {
      const date = new Date(time);
      const day = date.getUTCDay();
      if (day !== 0 && day !== 6) days.push(date.toISOString().slice(0, 10));
    }
    return days.reverse();
  }

  async isTradingTime(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const now = marketClock.now();
    if (!isTradingSession(now)) return false;
    const today = marketDate(now);
    const days = await this.get(1, signal, today);
    const current = marketClock.now();
    return days.at(-1) === today && today === marketDate(current) && isTradingSession(current);
  }

  dispose() {
    // No external cache to dispose.
  }
}
