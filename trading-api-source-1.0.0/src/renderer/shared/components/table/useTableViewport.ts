import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { registerScrollbarDrag } from "../scrollbar/scrollbar";
import {
  MAX_LIST_WINDOW_COUNT,
  listWindowCount,
  type ListDataWindow,
} from "../../../../shared/domain/listDataWindow";
import { planListDataWindow } from "../../../../shared/domain/planListDataWindow";
import { useListVisibleRange } from "./useListVisibleRange";
import { createListDisplayWindow } from "./listDisplayWindow";
import { listRowScrollDelta } from "./listRowScrollDelta";
const RENDER_OVERSCAN = 6; // 绘制缓冲独立于请求缓存，父子行按完整原始记录组保留。
const WINDOW_INTERVAL = 250;
const SCROLL_IDLE = 150;
type SourceRange = { first: number; last: number };
interface Options<Row> {
  scope: string;
  dataScope?: string;
  enabled: boolean;
  total: number | null;
  totalKnown?: boolean;
  start: number;
  rows: readonly Row[];
  isChild: (row: Row) => boolean;
  rowFilter?: (row: Row) => boolean;
  getRowKey?: (row: Row) => string;
  rowHeight: number;
  headerHeight: number;
  requested: ListDataWindow;
  pending: boolean;
  error?: boolean;
  maximumWindowCount?: number; // 窗口容量上限；TCP与HTTP共用逻辑容量，来源独立限制单次条数。
  prefetchWindow?: ListDataWindow;
  onWindowChange?: (window: ListDataWindow) => void;
  preserveScrollOnPrepend?: boolean;
  fixedRowHeight?: boolean;
}
export function useTableViewport<Row>(options: Options<Row>) {
  const scrollbarDrag = useRef<{ start(): void; end(): void } | null>(null);
  const {
    scope,
    dataScope = scope,
    enabled,
    total,
    totalKnown = true,
    start,
    rows,
    isChild,
    rowFilter,
    getRowKey,
    rowHeight,
    headerHeight,
    requested,
    pending,
    maximumWindowCount = MAX_LIST_WINDOW_COUNT,
  } = options;
  const bufferedWindow = !!options.prefetchWindow;
  const filtering = !!rowFilter;
  const [extent, setExtent] = useState({ scope, total: 0, known: false });
  const remembered = extent.scope === dataScope && !totalKnown;
  const effectiveTotal = remembered ? Math.max(total ?? 0, extent.total) : total;
  const effectiveTotalKnown = totalKnown || (remembered && extent.known);
  if (!pending && dataScope === scope && total !== null) {
    const same = extent.scope === scope;
    const next = {
      scope,
      total: totalKnown ? total : Math.max(total, same ? extent.total : 0),
      known: totalKnown || (same && extent.known),
    };
    if (!same || next.total !== extent.total || next.known !== extent.known) setExtent(next);
  } // 历史板块接口只返回已覆盖下界，直到短页才确认尾部。
  const position = useRef({ scope, offset: 0 });
  const deferred = useRef<{
    scope: string;
    direction: number;
    settled: boolean;
    offset?: number;
    source?: SourceRange;
  } | null>(null);
  const onProgrammaticScroll = useCallback((offset: number) => {
    position.current.offset = offset;
  }, []);
  const { scrollRef, geometry, groups, visible, changingScope, restoringPosition, scrollToOffset } =
    useListVisibleRange({
      scope: dataScope,
      enabled,
      total: effectiveTotal,
      totalKnown: effectiveTotalKnown,
      estimatedCount: requested.count,
      start,
      rows,
      isChild,
      rowHeight,
      headerHeight,
      onProgrammaticScroll,
      preserveScrollOnPrepend: options.preserveScrollOnPrepend,
      measureGroupHeights: !filtering && !options.fixedRowHeight,
    });
  const display = useMemo(
    () => createListDisplayWindow(groups, rowHeight, rowFilter, getRowKey),
    [groups, rowFilter, rowHeight, getRowKey],
  );
  const local = filtering || (totalKnown && start === 0 && total === groups.length);
  const submitted = useRef<{
    window: ListDataWindow;
    rows: readonly Row[];
    sawPending: boolean;
  } | null>(null);
  const origin = local ? 0 : (geometry.item(start)?.start ?? start * rowHeight);
  const totalHeight = local
    ? display.height
    : groups.length || (effectiveTotalKnown && effectiveTotal !== null)
      ? geometry.getTotalSize()
      : 0;
  const layout = { origin, end: origin + display.height, totalHeight };
  const demand = useRef({ scope, ...requested });
  const [dragging, setDragging] = useState(false);
  const previousRequested = useRef({ scope, ...requested });
  const live = useRef({
    options,
    local,
    effectiveTotal,
    effectiveTotalKnown,
    groups,
    restoringPosition,
    display,
    layout,
  });
  const activity = useRef({
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    scheduled: null as {
      at: number;
      direction: number;
      source?: SourceRange;
      offset?: number;
    } | null,
    dragging: false,
    direction: 0,
    committedAt: -Infinity,
    dirty: false,
    wheelUntil: 0,
  });
  useLayoutEffect(() => {
    activity.current.dragging = false;
    setDragging(false);
  }, [scope, enabled, filtering]);
  const flush = useRef<(direction: number, source?: SourceRange, offset?: number) => void>(
    () => {},
  );
  const cancelSchedule = useCallback(() => {
    clearTimeout(activity.current.timer);
    activity.current.timer = undefined;
    activity.current.scheduled = null;
  }, []);
  const schedule = useCallback(
    (direction: number, at: number, source?: SourceRange, offset?: number) => {
      const previous = activity.current.scheduled;
      activity.current.scheduled = { at, direction, source, offset };
      if (activity.current.timer !== undefined && previous?.at === at) return;
      clearTimeout(activity.current.timer);
      activity.current.timer = setTimeout(
        () => {
          const latest = activity.current.scheduled;
          activity.current.timer = undefined;
          activity.current.scheduled = null;
          if (latest && !activity.current.dragging)
            flush.current(latest.direction, latest.source, latest.offset);
        },
        Math.max(0, at - performance.now()),
      );
    },
    [],
  );
  const move = useCallback(
    (offset: number, direction: number, settled = false, source?: SourceRange) => {
      const {
        options: current,
        local,
        effectiveTotal: size,
        effectiveTotalKnown: known,
        groups: cache,
        restoringPosition: resetting,
      } = live.current;
      if (local || !current.enabled || !current.onWindowChange) return;
      if (activity.current.dragging) return; // 拖动暂停、回包和尺寸变化都不能提前提交。
      if (
        resetting ||
        (current.dataScope !== undefined && current.dataScope !== scope) ||
        (geometry.scrollRect?.height ?? 0) <= 0
      ) {
        cancelSchedule();
        deferred.current = { scope, direction, settled }; // 新范围基线到达后只处理最后一次拖动。
        return;
      }
      if (!cache.length && (!known || size === null)) return;
      deferred.current = null; // 就绪后的新移动覆盖等待期的旧方向。
      activity.current.direction = direction;
      const height = geometry.scrollRect?.height ?? 0;
      const indexAt = (value: number) =>
        geometry.getVirtualItemForOffset(Math.max(0, value))?.index ?? 0;
      const first = source?.first ?? indexAt(offset);
      const last = source?.last ?? indexAt(offset + Math.max(0, height - 1));
      const inFlight = demand.current;
      const pendingWindow = current.pending || submitted.current !== null;
      const passedRequest =
        bufferedWindow &&
        pendingWindow &&
        direction !== 0 &&
        (last < inFlight.start || first >= inFlight.start + inFlight.count);
      if (pendingWindow && !passedRequest) {
        cancelSchedule();
        deferred.current = { scope, direction, settled, offset, source: { first, last } }; // 保留用户实际选定的来源位置，回包压缩高度后也不漂移。
        return;
      }
      let next = planListDataWindow(
        first,
        last,
        Math.ceil(height / rowHeight),
        { start: inFlight.start, count: inFlight.count },
        known ? size : null,
        direction,
        maximumWindowCount,
        passedRequest ? undefined : current.prefetchWindow,
      );
      // 短尾窗修正也经过同一个在途锁与间隔限制。
      const tailStart = Math.max(0, (size ?? 0) - inFlight.count);
      if (
        known &&
        size !== null &&
        size > 0 &&
        current.start > tailStart &&
        cache.length < Math.min(Math.ceil(height / rowHeight), size)
      )
        next = { start: tailStart, count: inFlight.count };
      if (!next || (next.start === inFlight.start && next.count === inFlight.count)) {
        cancelSchedule();
        return;
      }
      if (!known) {
        // 总数未知时保留一屏及半屏缓冲，只探索当前逻辑窗需要的前方范围。
        const retained = Math.ceil((height / rowHeight) * 1.5);
        next.start = Math.min(next.start, Math.max(0, (size ?? 0) - retained));
      }
      if (next.start === inFlight.start && next.count === inFlight.count) {
        cancelSchedule();
        return;
      }
      const outsideCache = first < current.start || last >= current.start + cache.length;
      const wheelActive = performance.now() < activity.current.wheelUntil;
      if (outsideCache && direction !== 0 && !settled && !wheelActive) {
        schedule(direction, performance.now() + SCROLL_IDLE, { first, last }, offset); // 远跳只保留最终位置，拖动暂停不能提前发请求。
        return;
      }
      const nextAllowedAt = activity.current.committedAt + WINDOW_INTERVAL;
      if (performance.now() < nextAllowedAt) {
        schedule(direction, nextAllowedAt, { first, last }, offset);
        return;
      }
      cancelSchedule();
      activity.current.committedAt = performance.now();
      demand.current = { scope, ...next }; // 原生连续事件合并为同一个在途目标，不重复提交。
      submitted.current = {
        window: next,
        rows: current.rows,
        sawPending: false,
      };
      current.onWindowChange(next);
    },
    [scope, rowHeight, geometry, maximumWindowCount, bufferedWindow, schedule, cancelSchedule],
  );
  useLayoutEffect(() => {
    const previous = live.current;
    const element = scrollRef.current;
    const changedFilterMode = Boolean(previous.options.rowFilter) !== filtering;
    if (
      element &&
      previous.options.scope === scope &&
      previous.options.rowFilter !== rowFilter &&
      !activity.current.dragging &&
      display.groups.length
    ) {
      const offset = position.current.offset;
      const oldIndex = previous.display.range(
        offset - previous.layout.origin,
        offset - previous.layout.origin + 1,
      ).start;
      const source = previous.display.groups[oldIndex]?.dataIndex ?? start;
      const index = Math.min(
        display.groups.length - 1,
        display.sourceRange(source, Infinity).start,
      );
      scrollToOffset(
        Math.max(
          origin,
          Math.min(
            origin + display.heights[index],
            layout.end - (geometry.scrollRect?.height ?? 0),
          ),
        ),
      );
    }
    if (
      element &&
      rowFilter &&
      previous.options.rowFilter === rowFilter &&
      previous.options.scope === scope &&
      previous.options.dataScope === options.dataScope &&
      previous.display !== display &&
      display.groups.length &&
      !activity.current.dragging &&
      !restoringPosition
    ) {
      const offset = position.current.offset;
      const oldIndex = previous.display.range(
        offset - previous.layout.origin,
        offset - previous.layout.origin + 1,
      ).start;
      const oldGroup = previous.display.groups[oldIndex];
      const common = oldGroup
        ? display.groups.findIndex((group) => group.key === oldGroup.key)
        : -1;
      const index =
        common >= 0
          ? common
          : oldGroup
            ? Math.min(
                display.groups.length - 1,
                display.sourceRange(oldGroup.dataIndex, Infinity).start,
              )
            : -1;
      if (offset >= previous.layout.origin && offset < previous.layout.end && index >= 0) {
        const inside =
          common >= 0 ? offset - previous.layout.origin - previous.display.heights[oldIndex] : 0;
        const next = Math.max(
          origin,
          Math.min(
            origin + display.heights[index] + inside,
            layout.end - (geometry.scrollRect?.height ?? 0),
          ),
        );
        if (Math.abs(next - element.scrollTop) > 1e-7) scrollToOffset(next);
      }
    } // 优先保持共同记录的屏幕位置；被过滤时落到就近匹配行。
    if (local && element && geometry.scrollRect) {
      const maximum = Math.max(0, totalHeight - geometry.scrollRect.height);
      if (element.scrollTop > maximum) scrollToOffset(maximum);
    }
    live.current = {
      options,
      local,
      display,
      layout,
      effectiveTotal,
      effectiveTotalKnown,
      groups,
      restoringPosition,
    };
    flush.current = (direction, source, expectedOffset) => {
      const offset = scrollRef.current?.scrollTop ?? 0;
      move(offset, direction, true, offset === expectedOffset ? source : undefined);
    };
    if (
      previousRequested.current.scope === scope &&
      (previousRequested.current.start !== requested.start ||
        previousRequested.current.count !== requested.count)
    ) {
      // 键盘换窗和新成交前插也同步需求，后续滚轮不再沿用旧窗口。
      demand.current = { scope, ...requested };
      const sent = submitted.current;
      if (!sent || sent.window.start !== requested.start || sent.window.count !== requested.count) {
        submitted.current = null;
        if (!options.preserveScrollOnPrepend) activity.current.committedAt = performance.now();
      }
    }
    previousRequested.current = { scope, ...requested };
    if (demand.current.scope !== scope) {
      demand.current = { scope, ...requested };
      position.current = { scope, offset: 0 };
      deferred.current = null;
      submitted.current = null;
      cancelSchedule();
      activity.current.direction = 0;
      activity.current.committedAt = -Infinity;
      activity.current.dirty = false;
      activity.current.wheelUntil = 0;
      activity.current.dragging = false;
    }
    if (changedFilterMode) {
      demand.current = { scope, ...requested };
      deferred.current = null;
      submitted.current = null;
      cancelSchedule();
      activity.current.dirty = false;
    }
    if (filtering) return;
    const sent = submitted.current;
    if (sent) {
      sent.sawPending ||= pending;
      const end = Math.min(
        sent.window.start + sent.window.count,
        effectiveTotalKnown ? (effectiveTotal ?? Infinity) : Infinity,
      );
      const received = bufferedWindow
        ? requested.start === sent.window.start &&
          requested.count === sent.window.count &&
          start <= sent.window.start &&
          start + groups.length >= end
        : start === sent.window.start && rows !== sent.rows && start + groups.length >= end;
      if (!pending && (sent.sawPending || received || options.error)) {
        submitted.current = null;
        if (options.error || rows === sent.rows) {
          deferred.current = null;
          if (!bufferedWindow) cancelSchedule(); // 缓冲表此时可能已排好另一个可视区的请求。
        }
      }
    }
    const waiting = deferred.current;
    if (
      enabled &&
      !pending &&
      !submitted.current &&
      !activity.current.dragging &&
      dataScope === scope &&
      waiting?.scope === scope
    ) {
      if (!groups.length && !pending)
        deferred.current = null; // 空结果独立清理，不等待视口恢复。
      else if (
        !restoringPosition &&
        groups.length > 0 &&
        visible.capacity > 0 &&
        scrollRef.current &&
        scrollRef.current.clientHeight > headerHeight
      ) {
        const offset = scrollRef.current.scrollTop;
        if (Math.abs(offset - (geometry.scrollOffset ?? offset)) < 1.5) {
          deferred.current = null; // 等尺寸补偿落到实际位置再消费，兼容浏览器亚像素舍入。
          move(
            offset,
            waiting.direction,
            waiting.settled,
            waiting.offset === offset ? waiting.source : undefined,
          );
        }
      }
    }
    // 历史分页直到短页才确认总数；校正原始尾窗，避免整屏落在已确认的缓存范围之外。
    const tailStart = Math.max(0, (effectiveTotal ?? 0) - requested.count);
    if (
      enabled &&
      dataScope === scope &&
      !pending &&
      effectiveTotalKnown &&
      effectiveTotal !== null &&
      effectiveTotal > 0 &&
      start > tailStart &&
      groups.length < Math.min(visible.capacity, effectiveTotal) &&
      demand.current.start !== tailStart
    ) {
      move(scrollRef.current?.scrollTop ?? 0, 0, true);
      return;
    }
    if (
      enabled &&
      dataScope === scope &&
      !pending &&
      !restoringPosition &&
      groups.length &&
      (effectiveTotal === null || !effectiveTotalKnown || effectiveTotal > demand.current.count) &&
      listWindowCount(visible.capacity, demand.current.count, maximumWindowCount) >
        demand.current.count
    )
      move(scrollRef.current?.scrollTop ?? 0, 0);
  });
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!enabled || !element) return;
    return registerScrollbarDrag(element, () => scrollbarDrag.current);
  }, [scrollRef, enabled, scope]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!enabled || !element) return;
    const state = activity.current;
    let frame: number | undefined;
    let wheelDelta = 0;
    let applyingWheel = false;
    const applyWheel = () => {
      frame = undefined;
      const delta = wheelDelta;
      wheelDelta = 0;
      if (!delta || activity.current.dragging) return;
      const { options: current, layout: coordinates, restoringPosition: resetting } = live.current;
      if (resetting || (current.dataScope !== undefined && current.dataScope !== scope)) return;
      const maximum = Math.max(0, coordinates.totalHeight - (geometry.scrollRect?.height ?? 0));
      const offset = element.scrollTop;
      const target = Math.max(0, Math.min(offset + delta, maximum));
      applyingWheel = true;
      try {
        if (target !== offset) flushSync(() => scrollToOffset(target));
      } finally {
        applyingWheel = false;
      }
      move(target, Math.sign(delta), true);
    }; // 一帧只提交一次实际位置；历史回包只更新对应位置的行。
    const wheel = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
        activity.current.dragging
      )
        return;
      const height = geometry.scrollRect?.height ?? 0;
      if (height <= 0) return;
      const unit = event.deltaMode === 1 ? rowHeight : event.deltaMode === 2 ? height : 1;
      activity.current.wheelUntil = performance.now() + SCROLL_IDLE;
      if (!event.cancelable) return; // 原生惯性照常滚动，scroll只负责登记取数需求。
      event.preventDefault();
      wheelDelta += event.deltaY * unit;
      frame ??= requestAnimationFrame(applyWheel);
    }; // 同帧滚轮合并为最终位置，位置与加载状态一起绘制。
    const scroll = () => {
      if (applyingWheel) return;
      const offset = element.scrollTop;
      const previousOffset = position.current.offset;
      const direction = Math.sign(offset - previousOffset);
      position.current.offset = offset;
      if (!direction) return;
      activity.current.dirty = true;
      activity.current.direction = direction;
      move(offset, direction);
    };
    const end = () => {
      if (activity.current.dragging) return;
      if (!activity.current.dirty) return; // 松手已提交最终意图；随后scrollend不能覆盖限频中保存的来源位置。
      activity.current.dirty = false;
      cancelSchedule();
      flush.current(activity.current.direction);
    };
    const beginDrag = () => {
      activity.current.dragging = true;
      setDragging(true);
      cancelSchedule();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      wheelDelta = 0;
      deferred.current = null;
      activity.current.wheelUntil = 0;
    };
    const down = (event: MouseEvent) => {
      if (event.button !== 0 || event.target !== element) return;
      const rect = element.getBoundingClientRect();
      const verticalGutter = element.offsetWidth - element.clientWidth;
      if (verticalGutter > 0 && event.clientX >= rect.left + element.clientWidth) beginDrag();
    };
    const up = () => {
      if (!activity.current.dragging) return;
      activity.current.dragging = false;
      setDragging(false);
      end();
    };
    scrollbarDrag.current = {
      start: beginDrag,
      end: () => {
        scroll();
        up();
      },
    };
    element.addEventListener("scroll", scroll);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("scrollend", end);
    element.addEventListener("mousedown", down);
    window.addEventListener("mouseup", up);
    window.addEventListener("blur", up);
    return () => {
      scrollbarDrag.current = null;
      cancelSchedule();
      state.wheelUntil = 0;
      if (frame !== undefined) cancelAnimationFrame(frame);
      element.removeEventListener("scroll", scroll);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("scrollend", end);
      element.removeEventListener("mousedown", down);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("blur", up);
    };
  }, [
    enabled,
    scope,
    filtering,
    scrollRef,
    move,
    rowHeight,
    geometry,
    scrollToOffset,
    cancelSchedule,
  ]); // 切换筛选、隐藏和范围变化释放等待任务。
  const offset = geometry.scrollOffset ?? 0;
  const viewportHeight = geometry.scrollRect?.height ?? 0;
  const range = display.range(offset - origin, offset + viewportHeight - origin);
  const missing =
    !local &&
    !changingScope &&
    !restoringPosition &&
    dataScope === scope &&
    visible.capacity > 0 &&
    groups.length > 0 &&
    (!bufferedWindow || offset >= layout.end || offset + viewportHeight <= origin) &&
    (display.height >= viewportHeight ||
      offset >= layout.end ||
      offset + viewportHeight <= origin) &&
    (offset < origin || Math.min(offset + viewportHeight, totalHeight) > layout.end);
  const resetting = changingScope || restoringPosition || visible.capacity === 0;
  const renderStart = resetting ? 0 : Math.max(0, range.start - RENDER_OVERSCAN);
  const renderEnd = Math.min(
    display.groups.length,
    resetting
      ? Math.max(1, visible.capacity) + RENDER_OVERSCAN
      : Math.max(renderStart, range.end) + RENDER_OVERSCAN,
  ); // 首次测量、切范围与恢复位置也只画一屏，不能先挂载整窗500条再裁剪。
  const displayed = display.groups.slice(renderStart, renderEnd);
  const renderedHeight = display.heights[renderEnd] - display.heights[renderStart];
  const topHeight = local || display.groups.length ? origin + display.heights[renderStart] : offset;
  const entries = displayed.map((group) => ({
    index: group.dataIndex,
    rowIndex: group.dataIndex, // 来源位置供定位和导航；显示序号由表格决定。
    displayIndex: group.displayIndex,
    rows: group.rows,
  }));
  const loadingTop = Math.max(0, Math.min(offset, totalHeight - viewportHeight));
  const loadingHeight = missing ? Math.min(viewportHeight, totalHeight - loadingTop) : 0;
  const revealMatchingRow = useCallback(
    (index: number, child: number, row?: HTMLTableRowElement) => {
      const groupIndex = display.bySource.get(index);
      const element = scrollRef.current;
      if (!enabled || !element || groupIndex === undefined || viewportHeight <= 0) return;
      const offset = element.scrollTop;
      const delta = row ? listRowScrollDelta(element, row) : null;
      let next = offset + (delta ?? 0);
      if (delta === null) {
        const top = origin + display.heights[groupIndex] + child * rowHeight;
        const bottom = top + rowHeight;
        if (top < offset) next = top;
        else if (bottom > offset + viewportHeight) next = bottom - viewportHeight;
      } // 已挂载行使用真实边界，屏外行使用虚拟坐标。
      next = Math.max(0, next);
      if (Math.abs(next - offset) <= 1e-7) return;
      scrollToOffset(next);
      const actual = element.scrollTop;
      if (Math.abs(actual - offset) > 1e-7) move(actual, Math.sign(actual - offset), true);
    },
    [display, enabled, scrollRef, viewportHeight, origin, rowHeight, scrollToOffset, move],
  );
  // 程序定位已同步方向基准，键盘预取由实际位置直接触发。
  return {
    scrollRef,
    scrollbarDrag,
    entries: missing ? [] : entries,
    matchingGroups: display.groups,
    local,
    revealMatchingRow,
    topHeight: missing ? loadingTop : topHeight,
    loadingHeight,
    dragging,
    bottomHeight: Math.max(
      0,
      totalHeight - (missing ? loadingTop + loadingHeight : topHeight + renderedHeight),
    ),
    viewportHeight,
    restoringPosition,
  };
}
