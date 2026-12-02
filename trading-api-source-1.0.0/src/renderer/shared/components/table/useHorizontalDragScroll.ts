import { useLayoutEffect, type RefObject } from "react";
import styles from "./HorizontalDragScroll.module.css";

const DRAG_THRESHOLD = 6;
const INTERACTIVE =
  'button, a, input, textarea, select, [role="button"], [role="separator"], [draggable="true"], [contenteditable]:not([contenteditable="false"])';

/** 直接移动原生横向滚动位置，沿用表格的可视列计算与滚动事件。 */
export function useHorizontalDragScroll(
  scrollRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  scope = "",
) {
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const document = element?.ownerDocument;
    const window = document?.defaultView;
    if (!enabled || !element || !document || !window) return;
    let press: {
      id: number;
      x: number;
      y: number;
      left: number;
      maximum: number;
      dragging: boolean;
    } | null = null;
    let suppressClick = false;

    const finish = () => {
      const previous = press;
      press = null;
      element.classList.remove(styles.dragging);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", finish);
      if (previous?.dragging) {
        suppressClick = true;
        if (element.hasPointerCapture?.(previous.id)) element.releasePointerCapture(previous.id);
      }
    };
    const move = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.id) return;
      if (!(event.buttons & 1)) {
        finish();
        return;
      }
      const delta = event.clientX - press.x;
      if (!press.dragging) {
        if (
          Math.abs(delta) < DRAG_THRESHOLD ||
          Math.abs(delta) <= Math.abs(event.clientY - press.y)
        )
          return;
        press.dragging = true;
        element.classList.add(styles.dragging);
        element.setPointerCapture?.(event.pointerId);
      }
      event.preventDefault();
      element.scrollLeft = Math.max(0, Math.min(press.maximum, press.left - delta));
    };
    const up = (event: PointerEvent) => {
      if (press?.id === event.pointerId) finish();
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType !== "mouse" || event.defaultPrevented) return;
      suppressClick = false;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const control = target.closest(INTERACTIVE);
      if (control && element.contains(control)) return;
      const maximum = element.scrollWidth - element.clientWidth;
      if (maximum <= 0) return;
      if (target === element) {
        const rect = element.getBoundingClientRect();
        const x = event.clientX - rect.left - element.clientLeft;
        const y = event.clientY - rect.top - element.clientTop;
        if (x < 0 || y < 0 || x >= element.clientWidth || y >= element.clientHeight) return;
      } // 原生横向、纵向滚动条保留浏览器自己的拖动。
      finish();
      suppressClick = false;
      press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: element.scrollLeft,
        maximum,
        dragging: false,
      };
      document.addEventListener("pointermove", move, { capture: true, passive: false });
      document.addEventListener("pointerup", up, true);
      document.addEventListener("pointercancel", up, true);
      window.addEventListener("blur", finish);
    };
    const click = (event: MouseEvent) => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }; // 拦截拖动后的合成点击，保留下一次正常按下与键盘操作。
    const nativeDrag = (event: DragEvent) => {
      if (press) event.preventDefault();
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("lostpointercapture", up);
    element.addEventListener("click", click, true);
    element.addEventListener("dragstart", nativeDrag);
    return () => {
      finish();
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("lostpointercapture", up);
      element.removeEventListener("click", click, true);
      element.removeEventListener("dragstart", nativeDrag);
    };
  }, [scrollRef, enabled, scope]); // 隐藏、业务范围切换及卸载均结束拖动，不绑定行情更新。
}
