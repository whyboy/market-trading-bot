import { marketClock } from "./marketClock";
import { nextMinuteDelay } from "./tradingTime";

/** Load once, then refresh at the existing interval only while the calendar allows it. */
export function pollTradingSession(
  run: (signal: AbortSignal) => Promise<unknown>,
  interval: number | (() => number),
  fail: (error: Error) => void,
  canPoll: (signal: AbortSignal) => Promise<boolean>,
  options: { initial?: boolean } = {},
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let initial = options.initial !== false;
  const period = () => (typeof interval === "function" ? interval() : interval);
  let waitingForSession = false;
  const schedule = (delay: number) => {
    if (!controller.signal.aborted)
      timer = setTimeout(() => {
        void refresh();
      }, delay);
  };
  const refresh = async () => {
    waitingForSession = false;
    const revision = marketClock.getRevision();
    let delay: number | undefined;
    try {
      if (!initial) {
        delay = nextMinuteDelay();
        if (!(await canPoll(controller.signal))) return;
      }
      controller.signal.throwIfAborted();
      initial = false;
      delay = undefined;
      await run(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        fail(error instanceof Error ? error : new Error("行情刷新失败。"));
    } finally {
      waitingForSession = delay !== undefined;
      schedule(delay === undefined ? period() : revision === marketClock.getRevision() ? delay : 0);
    }
  };
  const unsubscribe = marketClock.subscribe(() => {
    if (waitingForSession) {
      clearTimeout(timer);
      void refresh();
    }
  });
  if (initial) void refresh();
  else schedule(period());
  return () => {
    unsubscribe();
    clearTimeout(timer);
    controller.abort();
  };
}
