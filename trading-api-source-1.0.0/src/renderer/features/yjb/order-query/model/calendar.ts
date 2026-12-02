/** 仅在 UTC 中计算自然日，避免本机时区与夏令时改变查询日期。 */
export function shiftMonth(month: string, offset: number) {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, index! - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function shiftDay(date: string, offset: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

export function monthDays(month: string) {
  const first = `${month}-01`;
  const offset = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => shiftDay(first, index - offset));
}

export function dayDistance(first: string, second: string) {
  return Math.abs(Date.parse(first) - Date.parse(second)) / 86_400_000;
}
