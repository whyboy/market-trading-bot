import type { ListDataWindow } from "./listDataWindow"; // 公共视窗在请求边界映射为既有分页字段。

export interface ListSort {
  typeId: string; // 当前整表排序指标，使用稳定业务字段。
  order: 0 | 1; // 1降序、0升序，保留既有请求字段类型。
}

export interface ListScopeRequest extends ListSort {
  date: string | null; // 最新交易日走实时，其他显式日期走历史。
  rangeStart: string | null; // 已提交区间起点，未提交为null。
  rangeEnd: string | null; // 已提交区间终点，未提交为null。
}

export interface ListWindowRequest {
  index?: number; // 从零开始的记录偏移，不是页码。
  count: number; // 逻辑窗口容量，来源独立处理单次请求上限。
}

export function isRealtimeListRequest(request: Partial<ListScopeRequest>) {
  return request.date == null && request.rangeStart == null && request.rangeEnd == null;
}

export function sameListWindow(a: ListWindowRequest, b: ListWindowRequest) {
  return (a.index ?? 0) === (b.index ?? 0) && a.count === b.count;
}

export function sameRankedListWindow(
  a: ListWindowRequest & ListSort & Partial<ListScopeRequest>,
  b: ListWindowRequest & ListSort & Partial<ListScopeRequest>,
) {
  return (
    sameListWindow(a, b) &&
    a.typeId === b.typeId &&
    a.order === b.order &&
    (a.date ?? null) === (b.date ?? null) &&
    (a.rangeStart ?? null) === (b.rangeStart ?? null) &&
    (a.rangeEnd ?? null) === (b.rangeEnd ?? null)
  );
}

export function listScopeRequest(
  selectedDate: string | null,
  latestTradingDay: string | null,
  sort: ListSort,
  range: Pick<ListScopeRequest, "rangeStart" | "rangeEnd">,
): ListScopeRequest {
  return {
    date: !selectedDate || selectedDate === latestTradingDay ? null : selectedDate,
    ...sort,
    ...range,
  }; // 两种列表共用日期、排序和已提交区间的参数组装。
}

export function listScopeKey(
  business: Record<string, string>,
  request: ListSort & Partial<ListScopeRequest>,
) {
  const { date = null, typeId, order, rangeStart = null, rangeEnd = null } = request; // 排除分页、缓存和展示配置。
  return JSON.stringify({ ...business, date, typeId, order, rangeStart, rangeEnd }); // 业务身份不同，公共范围字段一致。
}

export function withListWindow<Scope extends object, Count extends number>(
  scope: Scope,
  window: ListDataWindow<Count>,
) {
  return { ...scope, index: window.start, count: window.count }; // 保持既有API结构，只统一offset/limit边界映射。
}
