import { useCallback, useMemo, useState } from "react"; // 公共表格交互状态。
import type { ListSettings } from "../../../../shared/domain/listTable"; // 共享尺寸契约。
import {
  LIST_WINDOW_COUNT,
  MARKET_LIST_WINDOW_COUNT,
  type ListDataWindow,
} from "../../../../shared/domain/listDataWindow";
import type { ListSort } from "../../../../shared/domain/listRequest"; // 共享排序状态。
import { nextListSort } from "../../../../shared/domain/listPresentation"; // 共享标题点击规则。
const NO_DESCENDING_ONLY: readonly string[] = []; // 默认规则保持稳定引用。
const NO_LOCAL_TYPES: readonly string[] = [];

export interface ListSorting extends ListSort {
  onSort: (typeId: string) => void;
}

export interface ListSelection<Row> {
  code: string | null;
  select: (row: Row) => void;
  navigate?: (row: Row) => void;
}

export function useListSort(
  scope: string,
  initial: ListSort,
  descendingOnly: readonly string[] = NO_DESCENDING_ONLY,
  cycleToInitial = false,
  localTypeIds: readonly string[] = NO_LOCAL_TYPES,
) {
  const [sorts, setSorts] = useState<Record<string, { sort: ListSort; requestSort: ListSort }>>({}); // 各范围共用一份点击状态，本地计算列保留最近的服务端取数顺序。
  const { typeId: initialType, order: initialOrder } = initial; // 回调只依赖初始值，不依赖临时对象引用。
  const onSort = useCallback(
    (typeId: string) =>
      setSorts((previous) => {
        const initial = { typeId: initialType, order: initialOrder };
        const current = previous[scope]?.sort ?? initial; // 首次范围使用业务默认指标。
        const next =
          cycleToInitial && current.typeId === typeId && current.order === 0
            ? { typeId: initialType, order: initialOrder }
            : nextListSort(current, typeId, descendingOnly); // 可选三态循环：降序、升序、业务默认顺序。
        if (next.typeId === current.typeId && next.order === current.order) return previous; // 相同有效排序不触发新请求。
        const requestSort = localTypeIds.includes(next.typeId)
          ? (previous[scope]?.requestSort ?? initial)
          : next;
        return { ...previous, [scope]: { sort: next, requestSort } }; // 只更新当前业务范围的排序状态。
      }),
    [scope, initialType, initialOrder, descendingOnly, cycleToInitial, localTypeIds],
  );
  return {
    sorting: { ...(sorts[scope]?.sort ?? initial), onSort },
    requestSort: sorts[scope]?.requestSort ?? initial,
  }; // 表头使用当前排序，请求使用来源支持的排序。
}

export function useListColumnWidths<Id extends string>(
  appearance: Pick<ListSettings<Id>, "columnWidths"> & {
    onColumnWidthsChange?: (widths: Partial<Record<Id, number>>) => void;
  },
  saved: ListSettings<Id>["columnWidths"],
  onSave: (widths: Partial<Record<Id, number>>) => void,
) {
  const [liveWidths, setLiveWidths] = useState<Partial<Record<Id, number>>>({}); // 拖动草稿。
  const columnWidths = useMemo(
    () => ({ ...appearance.columnWidths, ...liveWidths }),
    [appearance.columnWidths, liveWidths],
  ); // 预览、持久化和拖动共用同一覆盖顺序。
  function persist(id: Id, width?: number) {
    setLiveWidths((current) => {
      const next = { ...current }; // 保留其他列的草稿。
      delete next[id]; // 提交后清除本列草稿。
      return next;
    });
    const current = appearance.onColumnWidthsChange ? appearance.columnWidths : saved;
    if (current?.[id] === width) return; // 相同列宽或已是默认值，不重复写设置。
    const next: Partial<Record<Id, number>> = { ...current }; // 预览修改基于当前草稿，避免恢复已清空的手动列宽。
    if (width === undefined) delete next[id];
    else next[id] = width; // 只更新本次操作列。
    if (appearance.onColumnWidthsChange) appearance.onColumnWidthsChange(next);
    else onSave(next); // 设置预览内只改草稿，确认保存或取消由设置窗口处理。
  }
  return {
    columnWidths,
    onColumnWidthChange: (id: Id, width: number) =>
      setLiveWidths((current) => ({ ...current, [id]: width })),
    onColumnWidthCommit: (id: Id, width: number) => persist(id, width),
    onColumnWidthReset: (id: Id) => persist(id),
  }; // 表格仅负责指针手势，业务负责保存设置。
}

export function useListWindow(scope: string, initialCount = LIST_WINDOW_COUNT) {
  const [request, setRequest] = useState({ scope, initialCount, offset: 0, count: initialCount });
  const changedPolicy = request.initialCount !== initialCount;
  const count = changedPolicy ? initialCount : request.count;
  if (request.scope !== scope || changedPolicy)
    setRequest({ scope, initialCount, offset: 0, count });
  return {
    requestedWindow: {
      start: request.scope === scope && !changedPolicy ? request.offset : 0,
      count,
    },
    onWindowChange: ({ start, count }: ListDataWindow) =>
      setRequest((current) =>
        current.scope === scope &&
        current.initialCount === initialCount &&
        current.offset === start &&
        current.count === count
          ? current
          : { scope, initialCount, offset: start, count },
      ),
  }; // 同一策略保留扩容；切历史/实时重置容量，避免HTTP继承TCP大窗。
}

export function useMarketListWindow<Count extends number = typeof MARKET_LIST_WINDOW_COUNT>(
  scope: string,
  windowCount?: Count,
) {
  const count = windowCount ?? MARKET_LIST_WINDOW_COUNT;
  const { requestedWindow, onWindowChange } = useListWindow(scope, count);
  return {
    requestedWindow: { start: requestedWindow.start, count } as const,
    maximumWindowCount: count,
    onWindowChange: ({ start }: ListDataWindow) => onWindowChange({ start, count }),
  };
}

export function useListSelection<Row extends { code: string }>(
  context = "",
  onActivate?: (row: Row) => void,
) {
  const [selection, setSelection] = useState<{ context: string; code: string | null }>({
    context,
    code: null,
  });
  if (selection.context !== context) setSelection({ context, code: null }); // 上下文变化同步清除，切回也不恢复旧选择。
  const setSelected = useCallback(
    (code: string | null) =>
      setSelection((current) =>
        current.context === context && current.code === code ? current : { context, code },
      ),
    [context],
  );
  const select = useCallback(
    (row: Row) => {
      setSelected(row.code);
      onActivate?.(row);
    },
    [setSelected, onActivate],
  );
  const listSelection: ListSelection<Row> = {
    code: selection.context === context ? selection.code : null,
    select,
  };
  return { selection: listSelection, setSelected };
}
