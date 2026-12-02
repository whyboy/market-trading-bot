import { useEffect, type RefObject } from "react";

/** 原生 Splitview 负责几何；这里只维持抓取光标，并在失焦/卸载时结束原生拖动。 */
export function useSplitterInteraction(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const root = ref.current;
    if (!root || !enabled) return;
    const doc = root.ownerDocument;
    const win = doc.defaultView!;
    let active: { sash: HTMLElement; id: number; cursor: string; marker?: string } | null = null;
    const release = (event: PointerEvent) => {
      if (!active || event.pointerId !== active.id) return;
      const previous = active;
      active = null;
      doc.documentElement.style.setProperty("--active-splitter-cursor", previous.cursor);
      if (previous.marker === undefined) delete doc.documentElement.dataset.splitterDragging;
      else doc.documentElement.dataset.splitterDragging = previous.marker;
      previous.sash.removeEventListener("lostpointercapture", lostCapture);
      if (previous.sash.hasPointerCapture?.(previous.id))
        previous.sash.releasePointerCapture(previous.id);
    };
    const cancel = () => {
      if (!active) return;
      // Splitview 在 document 的 pointercancel 中释放尺寸锁和拖动监听。
      doc.dispatchEvent(new PointerEvent("pointercancel", { pointerId: active.id }));
    };
    const lostCapture = (event: PointerEvent) => {
      if (event.pointerId === active?.id) cancel();
    };
    const start = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const sash = target?.closest<HTMLElement>(".dv-sash");
      if (!sash || sash.closest("[data-splitter-scope]") !== root) return;
      if (
        event.button !== 0 ||
        active ||
        sash.classList.contains("dv-disabled") ||
        sash.parentElement?.parentElement?.classList.contains("dv-splitview-disabled")
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      active = {
        sash,
        id: event.pointerId,
        cursor: doc.documentElement.style.getPropertyValue("--active-splitter-cursor"),
        marker: doc.documentElement.dataset.splitterDragging,
      };
      doc.documentElement.style.setProperty(
        "--active-splitter-cursor",
        win.getComputedStyle(sash).cursor,
      );
      doc.documentElement.dataset.splitterDragging = "true";
      sash.setPointerCapture?.(event.pointerId);
      sash.addEventListener("lostpointercapture", lostCapture);
      event.preventDefault();
    };
    root.addEventListener("pointerdown", start, true);
    doc.addEventListener("pointerup", release);
    doc.addEventListener("pointercancel", release);
    doc.addEventListener("contextmenu", cancel, true);
    win.addEventListener("blur", cancel);
    win.addEventListener("resize", cancel);
    return () => {
      cancel();
      root.removeEventListener("pointerdown", start, true);
      doc.removeEventListener("pointerup", release);
      doc.removeEventListener("pointercancel", release);
      doc.removeEventListener("contextmenu", cancel, true);
      win.removeEventListener("blur", cancel);
      win.removeEventListener("resize", cancel);
    };
  }, [ref, enabled]);
}
