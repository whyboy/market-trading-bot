// 容量按原始记录计算；HTTP 分片与最小逻辑窗口均为 60。
export const LIST_WINDOW_COUNT = 60;
export const MARKET_LIST_WINDOW_COUNT = 240;
export const MAX_LIST_WINDOW_COUNT = 500;
export interface RecordWindow {
  offset: number;
  limit: number;
}
export interface ListDataWindow<Count extends number = number> {
  start: number;
  count: Count;
}
export function toListDataWindow(buffer: RecordWindow, total: number | null): ListDataWindow {
  const count = Math.max(1, Math.min(MAX_LIST_WINDOW_COUNT, buffer.limit || LIST_WINDOW_COUNT));
  const maximum = total === null ? Number.MAX_SAFE_INTEGER - count : Math.max(0, total - count);
  return { start: Math.max(0, Math.min(buffer.offset, maximum)), count };
}

export function listWindowCount(
  capacity: number,
  current = LIST_WINDOW_COUNT,
  maximum = MAX_LIST_WINDOW_COUNT,
) {
  return Math.min(
    maximum,
    Math.max(
      current,
      LIST_WINDOW_COUNT,
      Math.ceil((capacity * 3) / LIST_WINDOW_COUNT) * LIST_WINDOW_COUNT,
    ),
  );
} // 同一业务范围只扩容，避免缩放和尺寸拖动反复收缩订阅。
