import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ListVisibleRange } from "../../../../shared/domain/listPreload";
import { groupListRows } from "./listDisplayWindow";

interface Options<Row> {
  scope: string;
  enabled: boolean;
  total: number | null;
  totalKnown: boolean;
  estimatedCount: number;
  start: number;
  rows: readonly Row[];
  isChild: (row: Row) => boolean;
  rowHeight: number;
  headerHeight: number;
  onProgrammaticScroll?: (offset: number) => void;
  preserveScrollOnPrepend?: boolean;
  measureGroupHeights: boolean; // 按来源位置翻页的父子表才维护来源行高。
}

export function useListVisibleRange<Row>({
  scope,
  enabled,
  total,
  totalKnown,
  estimatedCount,
  start,
  rows,
  isChild,
  rowHeight,
  headerHeight,
  onProgrammaticScroll,
  preserveScrollOnPrepend = false,
  measureGroupHeights,
}: Options<Row>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const previous = useRef({ scope, rowHeight, count: 0, measureGroupHeights });
  const [, setScrollRect] = useState({ width: 0, height: 0 });
  const groups = useMemo(() => groupListRows(rows, isChild, start), [rows, isChild, start]);
  const count = totalKnown
    ? (total ?? Math.max(1, estimatedCount, groups.length))
    : Math.max(total ?? estimatedCount, start + groups.length, 1);
  const geometryState = useRef({ measureGroupHeights, count, rowHeight });
  geometryState.current = { measureGroupHeights, count, rowHeight };
  const getItemKey = useCallback((index: number) => `${scope}:${index}`, [scope]); // 只保存当前范围；缩放时统一换算已确认的高度。
  const measuredHeaderHeight = useRef(headerHeight);
  const observed = useRef<{
    rect: { width: number; height: number };
    notify: (rect: { width: number; height: number }) => void;
  } | null>(null);
  useLayoutEffect(() => {
    if (measuredHeaderHeight.current === headerHeight) return;
    measuredHeaderHeight.current = headerHeight;
    const current = observed.current;
    if (current)
      current.notify({ ...current.rect, height: Math.max(0, current.rect.height - headerHeight) });
  }, [headerHeight]); // 外层高度未变化也要更新表头占用，不能只等待 ResizeObserver。
  const observeRect = useCallback<typeof observeElementRect>((instance, notify) => {
    const element = instance.scrollElement;
    const targetWindow = instance.targetWindow;
    if (!element || !targetWindow) return;
    const update = (rect: { width: number; height: number }) => {
      notify(rect);
      if (!geometryState.current.measureGroupHeights)
        setScrollRect((previous) =>
          previous.width === rect.width && previous.height === rect.height ? previous : rect,
        );
    };
    const measure = () => {
      const rect = { width: element.clientWidth, height: element.clientHeight };
      observed.current = { rect, notify: update };
      update({ ...rect, height: Math.max(0, rect.height - measuredHeaderHeight.current) });
    };
    measure();
    const observer = targetWindow.ResizeObserver ? new targetWindow.ResizeObserver(measure) : null;
    observer?.observe(element, { box: "content-box" });
    return () => observer?.disconnect();
  }, []); // 客户区排除滚条；内容区观察覆盖外框未变化的滚条显隐。
  const scrollTo = useCallback<typeof elementScroll>(
    (offset, options, instance) => {
      elementScroll(offset, options, instance);
      if (instance.scrollElement) onProgrammaticScroll?.(instance.scrollElement.scrollTop);
    },
    [onProgrammaticScroll],
  ); // 只在程序实际定位时同步方向基准，保留尚未派发事件的用户移动。
  const [, setScrollOffset] = useState(0);
  const observeOffset = useCallback<typeof observeElementOffset>(
    (instance, notify) =>
      observeElementOffset(instance, (offset, scrolling) => {
        notify(offset, scrolling);
        if (!geometryState.current.measureGroupHeights) setScrollOffset(offset);
      }),
    [],
  );
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: measureGroupHeights ? count : 0, // 筛选和定高表只复用尺寸与滚动观察。
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => (previous.current.scope === scope ? previous.current.rowHeight : rowHeight), // 捕获旧锚点前保留旧行高，避免总数变化提前混入新缩放。
    observeElementRect: observeRect,
    observeElementOffset: observeOffset,
    scrollToFn: scrollTo,
    overscan: 0, // 请求缓冲由公共分页规则按屏计算，不再固定额外条数。
    useFlushSync: false, // 滚动范围和请求状态由React一起提交，避免原生拖动的每个事件强制同步渲染。
  }); // 观察跟随挂载；隐藏不解绑原生滚动容器，避免重新观察时重置滚动位置。
  const geometry = useMemo(() => {
    const item = (index: number) => {
      const state = geometryState.current;
      if (state.measureGroupHeights) return virtualizer.measurementsCache[index];
      if (index < 0 || index >= state.count) return undefined;
      return {
        index,
        start: index * state.rowHeight,
        end: (index + 1) * state.rowHeight,
        size: state.rowHeight,
      };
    };
    return {
      item,
      get scrollRect() {
        return virtualizer.scrollRect;
      },
      get scrollOffset() {
        return virtualizer.scrollOffset;
      },
      getTotalSize: () =>
        geometryState.current.measureGroupHeights
          ? virtualizer.getTotalSize()
          : geometryState.current.count * geometryState.current.rowHeight,
      getVirtualItemForOffset: (offset: number) =>
        geometryState.current.measureGroupHeights
          ? virtualizer.getVirtualItemForOffset(offset)
          : item(
              Math.max(
                0,
                Math.min(
                  geometryState.current.count - 1,
                  Math.floor(offset / geometryState.current.rowHeight),
                ),
              ),
            ),
    };
  }, [virtualizer]); // 稳定句柄避免新成交反复重建滚动监听、取消分页调度。
  const [restore, setRestore] = useState<{ scope: string; index: number; offset: number } | null>(
    null,
  );
  const prepending =
    preserveScrollOnPrepend &&
    previous.current.scope === scope &&
    previous.current.count > 0 &&
    previous.current.count < count &&
    (virtualizer.scrollOffset ?? 0) > 0;
  const scrollToOffset = useCallback(
    (offset: number) => {
      const element = scrollRef.current;
      if (!element) return;
      element.scrollTo({ top: offset, behavior: "instant" });
      const actual = element.scrollTop;
      onProgrammaticScroll?.(actual);
      virtualizer.scrollOffset = actual;
      setScrollOffset(actual); // 程序滚轮定位不等待下一帧scroll事件。
    },
    [virtualizer, onProgrammaticScroll],
  ); // 表格已算出像素目标，直接定位并同步视口；浏览器负责裁剪到实际范围。
  useLayoutEffect(() => {
    const changedScope = previous.current.scope !== scope;
    const changedScale = previous.current.rowHeight !== rowHeight;
    const changedGeometry = previous.current.measureGroupHeights !== measureGroupHeights;
    const shrunk = previous.current.count > count;
    const measurements =
      measureGroupHeights && !changedScope && !changedGeometry && (changedScale || shrunk)
        ? virtualizer.takeSnapshot()
        : [];
    const ratio = rowHeight / previous.current.rowHeight;
    if (changedScope || changedScale || prepending) {
      const offset = virtualizer.scrollOffset ?? 0;
      const anchor = measureGroupHeights
        ? virtualizer.getVirtualItemForOffset(offset)
        : {
            index: Math.floor(offset / previous.current.rowHeight),
            start: Math.floor(offset / previous.current.rowHeight) * previous.current.rowHeight,
          };
      setRestore({
        scope,
        index: changedScope
          ? 0
          : (anchor?.index ?? 0) + (prepending ? count - previous.current.count : 0),
        offset: changedScope ? 0 : (offset - (anchor?.start ?? 0)) * ratio,
      });
    }
    if (changedScope || changedScale || shrunk) {
      previous.current.rowHeight = rowHeight;
      virtualizer.measure(); // 回收旧范围和越界键，重算缩放后的估算行。
      virtualizer.getTotalSize(); // 先刷新估算缓存，resizeItem 才能重新登记相同像素的既有子行。
    }
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
    measurements.forEach((item) => virtualizer.resizeItem(item.index, item.size * ratio)); // 还原既有几何，不重复补偿已有子行。
    const firstVisible = virtualizer.calculateRange()?.startIndex ?? 0;
    const anchorOffset =
      (virtualizer.scrollOffset ?? 0) - (virtualizer.measurementsCache[firstVisible]?.start ?? 0);
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, delta) => {
      if (changedScope || changedScale || changedGeometry) return false; // 切换筛选由公共表格恢复位置。
      if (item.index < firstVisible) return true; // 首个可视父记录之前的高度变化正常补偿。
      return item.index === firstVisible && delta < 0 && anchorOffset >= item.size + delta; // 当前可视子行消失时回到所属父行。
    };
    if (measureGroupHeights && enabled) {
      groups.forEach((group) => {
        const height = group.rows.length * rowHeight;
        if (virtualizer.measurementsCache[group.dataIndex]?.size !== height)
          virtualizer.resizeItem(group.dataIndex, height);
      }); // 一批更新复用同一个锚点，不逐条重算整表坐标。
    }
    previous.current = { scope, rowHeight, count, measureGroupHeights };
  }, [
    scope,
    groups,
    rowHeight,
    virtualizer,
    enabled,
    total,
    totalKnown,
    estimatedCount,
    preserveScrollOnPrepend,
    prepending,
    measureGroupHeights,
    count,
  ]);
  useLayoutEffect(() => {
    if (!restore || restore.scope !== scope) return;
    const viewportHeight =
      enabled && scrollRef.current
        ? Math.max(0, scrollRef.current.clientHeight - headerHeight)
        : (virtualizer.scrollRect?.height ?? 0);
    const maximum = Math.max(0, geometry.getTotalSize() - viewportHeight);
    const item = geometry.item(Math.min(restore.index, count - 1));
    const inside =
      item && restore.offset >= item.size ? restore.offset % rowHeight : restore.offset;
    const offset = Math.max(0, Math.min((item?.start ?? 0) + inside, maximum));
    scrollToOffset(offset); // 高度提交后读取浏览器实际位置，筛选可能缩短可滚动范围。
    setRestore(null);
  }, [
    restore,
    scope,
    rowHeight,
    headerHeight,
    enabled,
    virtualizer,
    geometry,
    count,
    scrollToOffset,
  ]);
  const capacity = Math.ceil((virtualizer.scrollRect?.height ?? 0) / rowHeight); // 实际尺寸变化会由 Virtualizer 触发渲染。
  const range = measureGroupHeights ? virtualizer.calculateRange() : null;
  const first = measureGroupHeights
    ? (range?.startIndex ?? 0)
    : (geometry.getVirtualItemForOffset(virtualizer.scrollOffset ?? 0)?.index ?? 0);
  const last = measureGroupHeights
    ? (range?.endIndex ?? Math.max(0, capacity - 1))
    : Math.max(
        0,
        Math.min(
          count - 1,
          Math.ceil(
            ((virtualizer.scrollOffset ?? 0) + (virtualizer.scrollRect?.height ?? 0)) / rowHeight,
          ) - 1,
        ),
      );
  const changingScope = previous.current.scope !== scope;
  const restoringPosition =
    changingScope || previous.current.rowHeight !== rowHeight || restore !== null || prepending;
  const visible: ListVisibleRange = { first, last, capacity };
  return {
    scrollRef,
    virtualizer,
    geometry,
    groups,
    visible,
    changingScope,
    restoringPosition,
    scrollToOffset,
  }; // 待执行的缩放与恢复提交都不能提前换窗。
}
