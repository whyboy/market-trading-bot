import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

interface RowPosition {
  scope: string;
  rowIndex: number;
  childIndex: number;
}

export function useListRowFocus({
  scrollRef,
  restoreFocus,
  scope,
  enabled,
  ready,
  topHeight,
  rowHeight,
  viewportHeight,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  restoreFocus: (element: HTMLElement) => void;
  scope: string;
  enabled: boolean;
  ready: boolean;
  topHeight: number;
  rowHeight: number;
  viewportHeight: number;
}) {
  const removed = useRef<(RowPosition & { element: HTMLTableRowElement }) | null>(null);
  const onRowDetach = useCallback((element: HTMLTableRowElement, position: RowPosition) => {
    if (element.contains(element.ownerDocument.activeElement)) {
      removed.current = { ...position, element };
    }
  }, []); // ref清理发生在DOM移除前，只记录当时实际持有焦点的行。

  useLayoutEffect(() => {
    const source = removed.current;
    if (!source) return;
    const element = scrollRef.current;
    const document = source.element.ownerDocument;
    if (
      !enabled ||
      source.scope !== scope ||
      source.element.isConnected ||
      !element ||
      !document.hasFocus() ||
      (document.activeElement !== document.body && document.activeElement !== null)
    ) {
      removed.current = null;
      return;
    } // ref重绑、业务切换、隐藏或焦点已移到其他控件时不抢回焦点。
    if (!ready) return; // 缩放恢复完成后再使用已提交的滚动位置。
    removed.current = null;
    if (viewportHeight <= 0 || rowHeight <= 0) return;
    const rows = Array.from(
      element.querySelectorAll<HTMLTableRowElement>("tbody tr[data-list-row-index]"),
    );
    const first = Math.max(0, Math.floor((element.scrollTop - topHeight) / rowHeight + 1e-7));
    const end = Math.min(
      rows.length,
      Math.ceil((element.scrollTop + viewportHeight - topHeight) / rowHeight - 1e-7),
    );
    // 小数缩放的边界消除浮点误差，不把恰好离开视窗的行当作可视行。
    const candidates = rows.slice(first, end);
    if (!candidates.length) {
      restoreFocus(element); // 缓存外只有占位时仍保留表格焦点，允许返回原选中记录。
      return;
    }
    const positionOf = (row: HTMLTableRowElement) => ({
      rowIndex: Number(row.dataset.listRowIndex),
      childIndex: Number(row.dataset.listChildIndex),
    });
    const before = (position: RowPosition | ReturnType<typeof positionOf>) =>
      position.rowIndex < source.rowIndex ||
      (position.rowIndex === source.rowIndex && position.childIndex < source.childIndex);
    let target = candidates[0];
    const last = candidates[candidates.length - 1];
    if (before(positionOf(last))) target = last;
    else if (before(positionOf(target))) {
      target = candidates.reduce((nearest, candidate) => {
        const current = positionOf(candidate);
        const best = positionOf(nearest);
        const distance = Math.abs(current.rowIndex - source.rowIndex);
        const bestDistance = Math.abs(best.rowIndex - source.rowIndex);
        return distance < bestDistance ||
          (distance === bestDistance &&
            Math.abs(current.childIndex - source.childIndex) <
              Math.abs(best.childIndex - source.childIndex))
          ? candidate
          : nearest;
      });
    }
    restoreFocus(target); // 仅交接焦点，选择、联动、请求和滚动位置均由原交互处理。
  }); // 没有焦点行被移除时直接返回，不扫描DOM或增加滚动监听。

  return onRowDetach;
}
