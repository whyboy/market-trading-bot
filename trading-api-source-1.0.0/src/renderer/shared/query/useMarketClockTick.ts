import { useEffect, useReducer, useSyncExternalStore } from "react";
import { marketClock } from "@shared/domain/marketClock";

export function useMarketClockTick(interval: number | null) {
  const revision = useSyncExternalStore(
    marketClock.subscribe,
    marketClock.getRevision,
    marketClock.getRevision,
  );
  const [, tick] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (interval === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      tick();
      schedule();
    };
    const schedule = () => {
      timer = setTimeout(refresh, Math.ceil(interval - (marketClock.now() % interval)));
    };
    schedule();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [interval, revision]);
}
