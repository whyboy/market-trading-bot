import {
  useCallback,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { windowContentBounds } from "./windowContentBounds";

type Position = { x: number; y: number };
type Bounds = { area: DOMRectReadOnly; width: number; height: number };
type Drag = {
  handle: HTMLElement;
  pointerId: number;
  pointerStart: Position;
  panelStart: Position;
  latest: Position | null;
};

/** 公共浮层在正文内放置，标题拖动和视口调整共用同一边界。 */
export function usePanelDrag(restoreFocus: boolean) {
  const panel = useRef<HTMLDialogElement>(null);
  const bounds = useRef<Bounds | null>(null);
  const manualPosition = useRef<Position | null>(null);
  const drag = useRef<Drag | null>(null);

  const place = useCallback((preferred: Position | null) => {
    const dialog = panel.current;
    const measured = bounds.current;
    if (!dialog || !measured) return null;
    const { area, width, height } = measured;
    const x = Math.max(
      area.left,
      Math.min(preferred?.x ?? area.left + (area.width - width) / 2, area.right - width),
    );
    const y = Math.max(
      area.top,
      Math.min(preferred?.y ?? area.top + (area.height - height) / 2, area.bottom - height),
    );
    dialog.style.left = `${x}px`;
    dialog.style.top = `${y}px`;
    return { x, y };
  }, []);

  const finish = useCallback(
    (commit: boolean) => {
      const active = drag.current;
      if (!active) return false;
      drag.current = null;
      if (active.handle.hasPointerCapture(active.pointerId))
        active.handle.releasePointerCapture(active.pointerId);
      if (commit && active.latest) manualPosition.current = active.latest;
      else if (active.latest) place(manualPosition.current);
      return true;
    },
    [place],
  );

  const move = useCallback(
    (event: PointerEvent) => {
      const active = drag.current;
      if (active?.pointerId !== event.pointerId) return;
      const dx = event.clientX - active.pointerStart.x;
      const dy = event.clientY - active.pointerStart.y;
      if (!active.latest && Math.hypot(dx, dy) < 3) return;
      active.latest = place({ x: active.panelStart.x + dx, y: active.panelStart.y + dy });
    },
    [place],
  );

  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    const doc = dialog.ownerDocument;
    const win = doc.defaultView!;
    const { element } = windowContentBounds(doc);
    const opener = doc.activeElement;
    const refresh = () => {
      const { bounds: viewport } = windowContentBounds(doc);
      dialog.style.setProperty("--settings-area-width", `${viewport.width}px`);
      dialog.style.setProperty("--settings-area-height", `${viewport.height}px`);
      const { width, height } = dialog.getBoundingClientRect();
      if (!width || !height) return;
      bounds.current = { area: viewport, width, height };
      const preferred = drag.current?.latest ?? manualPosition.current;
      const placed = place(preferred);
      if (!drag.current && manualPosition.current) manualPosition.current = placed;
    };
    // 商品搜索由外部点击决定后续焦点，使用非模态 open 避开浏览器的自动焦点归还。
    if (restoreFocus) dialog.show();
    else dialog.setAttribute("open", "");
    refresh();
    dialog.focus({ preventScroll: true });
    const resize = new ResizeObserver(refresh);
    resize.observe(dialog);
    if (element) resize.observe(element);
    const cancel = () => finish(false);
    const cancelPointer = (event: PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) cancel();
    };
    const lostCapture = (event: PointerEvent) => {
      if (event.target === drag.current?.handle) cancelPointer(event);
    };
    const end = (event: PointerEvent) => {
      if (drag.current?.pointerId !== event.pointerId) return;
      move(event);
      finish(true);
    };
    doc.addEventListener("pointermove", move, true);
    doc.addEventListener("pointerup", end, true);
    doc.addEventListener("pointercancel", cancelPointer, true);
    doc.addEventListener("lostpointercapture", lostCapture, true);
    win.addEventListener("resize", refresh);
    win.addEventListener("blur", cancel);
    doc.addEventListener("fullscreenchange", refresh);
    return () => {
      resize.disconnect();
      doc.removeEventListener("pointermove", move, true);
      doc.removeEventListener("pointerup", end, true);
      doc.removeEventListener("pointercancel", cancelPointer, true);
      doc.removeEventListener("lostpointercapture", lostCapture, true);
      win.removeEventListener("resize", refresh);
      win.removeEventListener("blur", cancel);
      doc.removeEventListener("fullscreenchange", refresh);
      finish(false);
      if (!restoreFocus) {
        dialog.removeAttribute("open");
        return;
      }
      const focused = doc.activeElement;
      dialog.close();
      if (
        (focused === doc.body || dialog.contains(focused)) &&
        opener instanceof HTMLElement &&
        opener.isConnected
      )
        opener.focus({ preventScroll: true });
    };
  }, [finish, move, place, restoreFocus]);

  return {
    panel,
    cancelDrag: () => finish(false),
    dragHandle: {
      onPointerDown(event: ReactPointerEvent<HTMLElement>) {
        const dialog = panel.current;
        if (
          !dialog ||
          drag.current ||
          !event.isPrimary ||
          event.button !== 0 ||
          (event.target instanceof Element && event.target.closest("button, input, label"))
        )
          return;
        const { left, top } = dialog.getBoundingClientRect();
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        drag.current = {
          handle,
          pointerId: event.pointerId,
          pointerStart: { x: event.clientX, y: event.clientY },
          panelStart: { x: left, y: top },
          latest: null,
        };
        if (!dialog.contains(dialog.ownerDocument.activeElement))
          dialog.focus({ preventScroll: true });
        event.preventDefault();
      },
    },
  };
}
