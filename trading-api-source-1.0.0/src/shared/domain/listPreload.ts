import {
  LIST_WINDOW_COUNT,
  listWindowCount,
  MAX_LIST_WINDOW_COUNT,
  MARKET_LIST_WINDOW_COUNT,
  type RecordWindow,
} from "./listDataWindow";
export interface ListVisibleRange {
  first: number; // 零基原始记录序号；子行、筛选均不改变坐标。
  last: number;
  capacity: number;
}
export function listPreloadBuffers(
  limit: number,
  span: number,
  capacity: number,
  fixedWindow = limit === MARKET_LIST_WINDOW_COUNT,
) {
  const spare = Math.max(0, limit - span);
  const half = Math.floor(spare / 2);
  const reverseRoom = fixedWindow ? Math.max(1, Math.ceil(capacity * 0.75)) : 1;
  const trigger = Math.max(
    1,
    fixedWindow
      ? Math.min(80, half - reverseRoom)
      : Math.min(Math.ceil(capacity * 0.75), Math.floor(half / 2)),
  );
  return {
    trigger,
    behind: Math.min(half, Math.max(trigger + reverseRoom, Math.floor(spare / 3))),
  }; // 固定行情窗口最多提前 80 条取数，反向仍留出安全距离。
}
export function planListPreloadRange(
  visible: ListVisibleRange,
  current: RecordWindow,
  total: number | null,
  direction: number,
  maximum = MAX_LIST_WINDOW_COUNT,
  loaded?: RecordWindow,
): RecordWindow | null {
  if (visible.capacity <= 0 || total === 0) return null;
  const span = Math.max(1, visible.last - visible.first + 1);
  const baseLimit =
    total !== null && total <= current.limit
      ? current.limit
      : listWindowCount(visible.capacity, current.limit, maximum);
  const coverage = loaded ?? current;
  const end = Math.min(coverage.offset + coverage.limit, total ?? Infinity);
  const { trigger: margin } = listPreloadBuffers(
    coverage.limit,
    span,
    visible.capacity,
    loaded ? coverage.limit >= MARKET_LIST_WINDOW_COUNT : undefined,
  );
  const outside = visible.first < coverage.offset || visible.last >= end;
  const forward = direction > 0 && end < (total ?? Infinity) && end - 1 - visible.last < margin;
  const backward = direction < 0 && coverage.offset > 0 && visible.first - coverage.offset < margin;
  if (!outside && !forward && !backward && baseLimit === current.limit) return current;
  // 滚动换窗时至少保持两个分片（120条）容量，兼顾小窗口低负载与前进缓冲。
  const limit =
    direction !== 0 && (total === null || total > current.limit)
      ? Math.min(maximum, Math.max(baseLimit, LIST_WINDOW_COUNT * 2))
      : baseLimit;
  const spare = Math.max(0, limit - span);
  const buffer = Math.floor(spare / 2);
  const { behind: backBuffer } = listPreloadBuffers(limit, span, visible.capacity);
  const lead =
    outside ||
    direction === 0 ||
    (current.offset === 0 && limit > current.limit && visible.first <= buffer)
      ? buffer
      : direction > 0
        ? backBuffer
        : spare - backBuffer;
  // 触发边界小于新窗后方缓冲；前进方向保留更多余量，反向微滚不立即换参。
  return {
    offset: Math.max(0, visible.first - lead),
    limit,
  };
}
