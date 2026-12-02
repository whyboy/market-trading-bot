import { marketClock } from "./marketClock";

const chinaOffset = 8 * 60 * 60 * 1000;

export function marketDate(now = marketClock.now()) {
  return new Date(now + chinaOffset).toISOString().slice(0, 10);
}

/** Weekday session only; callers must also check the official holiday calendar. */
export function isTradingSession(now = marketClock.now()) {
  const date = new Date(now + chinaOffset);
  const weekday = date.getUTCDay();
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  return (
    weekday >= 1 &&
    weekday <= 5 &&
    ((minute >= 9 * 60 + 15 && minute < 11 * 60 + 35) ||
      (minute >= 13 * 60 && minute < 15 * 60 + 5))
  );
}

export function nextMinuteDelay(now = marketClock.now()) {
  return 60_000 - (now % 60_000);
}
