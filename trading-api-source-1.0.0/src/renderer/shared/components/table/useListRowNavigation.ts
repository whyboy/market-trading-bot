import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { planListDataWindow } from "../../../../shared/domain/planListDataWindow";
import type { ListDataWindow } from "../../../../shared/domain/listDataWindow";
import { listRowScrollDelta } from "./listRowScrollDelta";

interface NavigableListRow<Row> {
  index: number;
  child: number;
  row: Row;
  key: string;
}
interface PendingNavigation {
  kind: "data" | "mount";
  scope: string;
  filter: unknown;
  rowHeight: number;
  index: number;
  key?: string;
  direction: number;
  arrow: boolean;
  sourceWindow: ListDataWindow;
  targetWindow?: ListDataWindow;
}
interface ArrowNavigation {
  pressed: Set<string>;
  previewKey?: string;
}
const PREVIEW_ROW = "data-list-row-preview";
const sameWindow = (a: ListDataWindow, b: ListDataWindow) =>
  a.start === b.start && a.count === b.count;

/** 记录行身份；数据就绪、DOM提交和业务选择是三个独立步骤。 */
export function useListRowNavigation<Row extends { code: string }>({
  scrollRef,
  items,
  selectedCode,
  scope,
  filter,
  enabled,
  ready,
  loading,
  failed,
  windowed,
  total,
  totalKnown,
  requested,
  loaded,
  maximumWindowCount,
  rowHeight,
  viewportHeight,
  reveal,
  onWindowChange,
  onEndReached,
  onSelect,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  items: readonly NavigableListRow<Row>[];
  selectedCode: string | null;
  scope: string;
  filter: unknown;
  enabled: boolean;
  ready: boolean;
  loading: boolean;
  failed: boolean;
  windowed: boolean;
  total: number | null;
  totalKnown: boolean;
  requested: ListDataWindow;
  loaded: ListDataWindow;
  maximumWindowCount: number;
  rowHeight: number;
  viewportHeight: number;
  reveal: (index: number, child: number, element?: HTMLTableRowElement) => void;
  onWindowChange?: (window: ListDataWindow) => void;
  onEndReached?: () => void;
  onSelect: (row: Row) => void;
}) {
  const [pending, renderPending] = useState<PendingNavigation | null>(null);
  const waiting = useRef<PendingNavigation | null>(null);
  const setPending = useCallback((next: PendingNavigation | null) => {
    if (waiting.current === next) return;
    waiting.current = next;
    renderPending(next);
  }, []); // 紧邻的按下和松开也能读到最新的等待意图。
  const arrows = useRef<ArrowNavigation | null>(null);
  const previewElement = useRef<HTMLTableRowElement | null>(null);
  const observedLoading = useRef<PendingNavigation | null>(null);
  const active = useRef<{ scope: string; key: string; code: string } | null>(null);
  const restoringFocus = useRef(false);
  const positions = useMemo(() => new Map(items.map((item, index) => [item.key, index])), [items]);
  const highlight = useCallback(
    (element: HTMLTableRowElement | null) => {
      const previous = previewElement.current;
      if (previous === element) return;
      previous?.removeAttribute(PREVIEW_ROW);
      element?.setAttribute(PREVIEW_ROW, "");
      previewElement.current = element;
      if (!previous || !element)
        scrollRef.current?.toggleAttribute("data-row-navigation-preview", element !== null);
    },
    [scrollRef],
  ); // 高频换行只更新前后两个 DOM 标记。
  const endArrowNavigation = useCallback(() => {
    arrows.current = null;
    highlight(null);
  }, [highlight]);
  const cancelNavigation = useCallback(() => {
    if (arrows.current) active.current = null;
    endArrowNavigation();
    setPending(null);
  }, [endArrowNavigation, setPending]);
  useLayoutEffect(() => {
    cancelNavigation();
    if (
      active.current &&
      (active.current.scope !== scope ||
        (selectedCode !== null && active.current.code !== selectedCode))
    )
      active.current = null;
  }, [scope, filter, rowHeight, enabled, selectedCode, cancelNavigation]);

  const elementFor = useCallback(
    (item: NavigableListRow<Row>) =>
      scrollRef.current?.querySelector<HTMLTableRowElement>(
        `tbody tr[data-list-row-index="${item.index}"][data-list-child-index="${item.child}"]`,
      ),
    [scrollRef],
  );
  const remember = useCallback(
    (item: NavigableListRow<Row>) => {
      active.current = { scope, key: item.key, code: item.row.code };
    },
    [scope],
  );
  const onRowActivate = (rowKey: string) => {
    if (!enabled) return;
    cancelNavigation();
    const index = positions.get(rowKey);
    if (index !== undefined) remember(items[index]);
  };
  const captureRow = (event: SyntheticEvent<HTMLDivElement>) => {
    if (restoringFocus.current) return;
    const element =
      event.target instanceof Element
        ? event.target.closest<HTMLTableRowElement>("tr[data-list-row-key]")
        : null;
    if (element && event.currentTarget.contains(element))
      onRowActivate(element.dataset.listRowKey!);
    else cancelNavigation();
  };
  const restoreFocus = useCallback((element: HTMLElement) => {
    restoringFocus.current = true;
    try {
      element.focus({ preventScroll: true });
    } finally {
      restoringFocus.current = false;
    }
  }, []);
  useLayoutEffect(() => {
    const key = arrows.current?.previewKey;
    if (key === undefined) return;
    const element = previewElement.current;
    if (element?.isConnected && element.dataset.listRowKey === key) return;
    const index = positions.get(key);
    const target = index === undefined ? null : (elementFor(items[index]) ?? null);
    highlight(target);
    if (target && element && element.ownerDocument.activeElement === element) restoreFocus(target);
  }); // 行被行情重排或虚拟裁剪时，按行身份恢复高亮。
  const moveTo = useCallback(
    (item: NavigableListRow<Row>, element: HTMLTableRowElement, preview: boolean) => {
      remember(item);
      if (preview && arrows.current) {
        arrows.current.previewKey = item.key;
        highlight(element);
      }
      restoreFocus(element); // 焦点事件无需再次记录同一行。
      if (windowed) reveal(item.index, item.child, element);
      else {
        const viewport = scrollRef.current!;
        const delta = listRowScrollDelta(viewport, element);
        if (delta) viewport.scrollTop += delta;
      }
    },
    [remember, highlight, restoreFocus, scrollRef, windowed, reveal],
  );
  const commitSelection = useCallback(
    (row: Row) => {
      endArrowNavigation();
      onSelect(row);
    },
    [endArrowNavigation, onSelect],
  );

  useEffect(() => {
    const view = scrollRef.current?.ownerDocument.defaultView;
    view?.addEventListener("blur", cancelNavigation);
    return () => view?.removeEventListener("blur", cancelNavigation);
  }, [scrollRef, cancelNavigation]);
  useLayoutEffect(() => {
    if (!pending || waiting.current !== pending) return;
    const viewport = scrollRef.current;
    const gesture = arrows.current;
    if (
      !enabled ||
      !viewport ||
      (pending.arrow && !gesture) ||
      pending.scope !== scope ||
      pending.filter !== filter ||
      pending.rowHeight !== rowHeight ||
      !viewport.ownerDocument.hasFocus() ||
      viewport.ownerDocument.activeElement !== viewport
    ) {
      cancelNavigation();
      return;
    }
    if (pending.kind === "data") {
      if (
        failed ||
        (!sameWindow(requested, pending.sourceWindow) &&
          pending.targetWindow &&
          !sameWindow(requested, pending.targetWindow))
      ) {
        cancelNavigation();
        return;
      }
      if (loading) {
        observedLoading.current = pending;
        return;
      }
    }
    if (!ready) return;
    const position = pending.key === undefined ? undefined : positions.get(pending.key);
    const target =
      pending.key !== undefined
        ? position === undefined
          ? undefined
          : items[position]
        : pending.direction > 0
          ? items.find((item) => item.index >= pending.index)
          : items.findLast((item) => item.index <= pending.index);
    if (!target) {
      const completed =
        observedLoading.current === pending ||
        loaded.count === 0 ||
        (pending.index >= loaded.start && pending.index < loaded.start + loaded.count) ||
        (totalKnown && total !== null && pending.index >= total);
      if (pending.kind === "mount" || completed) cancelNavigation();
      return;
    }
    const element = elementFor(target);
    if (!element) {
      reveal(target.index, target.child);
      if (pending.kind === "data") setPending({ ...pending, kind: "mount", key: target.key });
      return;
    }
    setPending(null);
    const preview = pending.arrow && !!gesture?.pressed.size;
    moveTo(target, element, preview);
    if (pending.arrow && !preview) commitSelection(target.row);
  }, [
    pending,
    scrollRef,
    enabled,
    scope,
    filter,
    rowHeight,
    failed,
    loading,
    ready,
    requested,
    loaded,
    positions,
    items,
    totalKnown,
    total,
    elementFor,
    reveal,
    moveTo,
    setPending,
    cancelNavigation,
    commitSelection,
  ]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const pending = waiting.current;
    if (event.key === "Tab" && arrows.current) {
      cancelNavigation();
      if (pending) return;
    }
    const tab = event.key === "Tab" && windowed && !!filter;
    if (
      (!tab && event.key !== "ArrowUp" && event.key !== "ArrowDown") ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (!tab && event.shiftKey) ||
      event.nativeEvent.isComposing ||
      !enabled
    )
      return;
    const viewport = event.currentTarget;
    const target = event.target;
    if (!(target instanceof HTMLElement) || viewport.ownerDocument.activeElement !== target) return;
    if (target !== viewport && !target.matches("tbody tr[data-list-row-index]")) return;
    const direction = (tab ? !event.shiftKey : event.key === "ArrowDown") ? 1 : -1;
    if (!tab) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !arrows.current?.pressed.has(event.key)) return;
      arrows.current ??= { pressed: new Set() };
      arrows.current.pressed.add(event.key);
    }
    if (!ready) return;
    if (pending) {
      if (tab) {
        setPending(null);
        return;
      }
      if (pending.direction === direction) return;
      setPending(null); // 反向移动撤销旧导航意图，迟到响应不会继续选行。
    }
    const focused = target === viewport ? undefined : positions.get(target.dataset.listRowKey!);
    let current = focused ?? -1;
    if (!tab) {
      const remembered =
        active.current?.scope === scope ? positions.get(active.current.key) : undefined;
      if (remembered !== undefined) current = remembered;
      else if (selectedCode !== null) {
        const selected = items.findIndex((item) => item.row.code === selectedCode);
        if (selected >= 0) current = selected;
      }
    }
    const next =
      current < 0 ? (direction > 0 ? items[0] : items.at(-1)) : items[current + direction];
    if (tab) {
      if (current < 0 || !next) return;
      if (elementFor(next)) return; // 屏内Tab及首尾进出保留原生控件顺序。
      event.preventDefault();
      event.stopPropagation();
    }
    if (next) {
      const element = elementFor(next);
      if (element) moveTo(next, element, !tab);
      else {
        restoreFocus(viewport);
        setPending({
          kind: "mount",
          scope,
          filter,
          rowHeight,
          index: next.index,
          key: next.key,
          direction,
          arrow: !tab,
          sourceWindow: requested,
        });
        reveal(next.index, next.child);
      }
      return;
    }
    if (tab || current < 0 || !windowed || failed) return;
    const index = items[current].index + direction;
    if (index < 0) return;
    const atEnd = totalKnown && total !== null && index >= total;
    const canAppend = direction > 0 && !!onEndReached;
    if (atEnd && !canAppend) return;
    const waitingForPreload =
      loading &&
      !atEnd &&
      !!onWindowChange &&
      index >= requested.start &&
      index < requested.start + requested.count;
    if (loading && !waitingForPreload && !(canAppend && !onWindowChange)) return;
    const plannedWindow =
      !loading && !atEnd && onWindowChange
        ? planListDataWindow(
            index,
            index,
            Math.max(1, Math.ceil(viewportHeight / rowHeight)),
            requested,
            totalKnown ? total : null,
            direction,
            maximumWindowCount,
          )
        : null;
    const nextWindow =
      plannedWindow && !sameWindow(plannedWindow, requested) ? plannedWindow : null;
    if (!waitingForPreload && !nextWindow && !canAppend) return;
    remember(items[current]);
    restoreFocus(viewport);
    setPending({
      kind: "data",
      scope,
      filter,
      rowHeight,
      index,
      direction,
      arrow: true,
      sourceWindow: requested,
      targetWindow: waitingForPreload ? requested : (nextWindow ?? undefined),
    });
    if (loading) return;
    if (nextWindow) onWindowChange?.(nextWindow);
    else onEndReached?.();
  }

  function onKeyUp(event: KeyboardEvent<HTMLDivElement>) {
    const gesture = arrows.current;
    if (!gesture?.pressed.delete(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (gesture.pressed.size || waiting.current) return; // 翻页中松手时，由目标行就绪后提交。
    const position =
      gesture.previewKey === undefined ? undefined : positions.get(gesture.previewKey);
    if (position === undefined) endArrowNavigation();
    else commitSelection(items[position].row);
  }
  return {
    pending: pending !== null,
    onKeyDown,
    onKeyUp,
    onFocusCapture: captureRow,
    onRowActivate,
    restoreFocus,
    onBlur: cancelNavigation,
  };
}
