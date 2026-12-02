export function previousTradingDay(days: readonly string[], date: string) {
  return [...days].reverse().find((day) => day < date) ?? null; // 升序日历中严格前一交易日。
}
export function nextTradingDay(days: readonly string[], date: string) {
  return days.find((day) => day > date) ?? null; // 严格后一交易日。
}
export function closestTradingDay(days: readonly string[], date: string) {
  return [...days].reverse().find((day) => day <= date) ?? days[0] ?? null; // 非交易日向前对齐，早于目录时取最早日。
}
