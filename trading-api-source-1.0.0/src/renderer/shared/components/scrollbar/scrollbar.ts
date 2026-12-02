import styles from "./Scrollbar.module.css";

const MIN_THUMB_LENGTH = 48;
const THUMB_HIT_SIZE = 12;
export const allowsScroll = (overflow: string) => /^(auto|scroll|overlay)$/.test(overflow);

export interface ScrollbarMount {
  host: HTMLElement;
  popup: boolean;
}
export interface ScrollbarDrag {
  start(): void;
  end(): void;
}
export interface Scrollbar {
  host: HTMLElement;
  layer: HTMLElement;
  update(): void;
  finish(): void;
  destroy(): void;
}

export function scrollbarHost(viewport: HTMLElement, mount?: ScrollbarMount) {
  // 浏览器顶层的弹窗由自身承载滑块，覆盖层才可接收交互。
  return mount?.host ?? (viewport.matches("dialog,[popover]") ? viewport : viewport.parentElement);
}
const controllers = new WeakMap<HTMLElement, Scrollbar>();
const dragHandlers = new WeakMap<HTMLElement, () => ScrollbarDrag | null>();

export function registerScrollbarDrag(viewport: HTMLElement, getDrag: () => ScrollbarDrag | null) {
  dragHandlers.set(viewport, getDrag);
  return () => {
    if (dragHandlers.get(viewport) !== getDrag) return;
    controllers.get(viewport)?.finish();
    dragHandlers.delete(viewport);
  };
}

/** 页面统一创建滑块，业务只登记拖动开始与结束的回调。 */
export function createScrollbar(viewport: HTMLElement, mount?: ScrollbarMount): Scrollbar {
  const host = scrollbarHost(viewport, mount);
  if (!host) throw new Error("滚动容器需要父元素");
  const insideViewport = host === viewport;
  const getDrag = () => dragHandlers.get(viewport)?.() ?? null;
  if (
    !host.hasAttribute("data-shared-scrollbar-host") &&
    getComputedStyle(host).position === "static"
  )
    host.setAttribute("data-shared-scrollbar-host", "");
  const layer = document.createElement("div");
  layer.className = styles.layer;
  layer.dataset.sharedScrollbar = "";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  const handles: HTMLElement[] = ["vertical", "horizontal"].map((axis) => {
    const handle = document.createElement("div");
    handle.className = `${styles.handle} ${styles[axis]}`;
    handle.dataset.scrollbarAxis = axis;
    handle.hidden = true;
    layer.append(handle);
    return handle;
  });
  host.append(layer);
  viewport.setAttribute("data-shared-scrollbar-viewport", "");
  let press: {
    handle: HTMLElement;
    id: number;
    vertical: boolean;
    point: number;
    offset: number;
    ratio: number;
  } | null = null;
  let pendingPoint: number | null = null;
  let frame: number | undefined;
  let hovered = viewport.matches(":hover");
  let metrics: ReturnType<typeof measure> | undefined;
  let geometryDirty = true;
  const isActive = () => hovered || Boolean(press);
  const syncVisibility = () => {
    let visible = false;
    handles.forEach((handle, index) => {
      const axis = metrics?.axes[index];
      handle.hidden = !axis?.maximum || !axis.travel || (!hovered && press?.handle !== handle);
      visible ||= !handle.hidden;
    });
    layer.hidden = !visible;
  };
  const measure = () => {
    const css = getComputedStyle(viewport);
    const rect = viewport.getBoundingClientRect();
    const hostRect = host === viewport ? rect : host.getBoundingClientRect();
    const scaleX = rect.width / viewport.offsetWidth || 1;
    const scaleY = rect.height / viewport.offsetHeight || 1;
    const hostScaleX = hostRect.width / host.offsetWidth || 1;
    const hostScaleY = hostRect.height / host.offsetHeight || 1;
    const sizes = [viewport.clientHeight, viewport.clientWidth];
    const full = [viewport.scrollHeight, viewport.scrollWidth];
    const directions = [
      allowsScroll(css.overflowY || css.overflow),
      allowsScroll(css.overflowX || css.overflow),
    ];
    const maximums = sizes.map((size, index) =>
      directions[index] ? Math.max(0, full[index] - size) : 0,
    );
    const axes = sizes.map((size, index) => {
      // 两轴共用右下角时为另一根滑块留出命中区。极小视口仍保留拖动余量。
      const track = Math.max(0, size - (maximums[1 - index] ? THUMB_HIT_SIZE : 0));
      const length = Math.min(
        Math.max(0, track - 1),
        Math.max(MIN_THUMB_LENGTH, Math.floor((track * size) / Math.max(1, full[index]))),
      );
      return { maximum: maximums[index], length, travel: track - length };
    });
    const x =
      (rect.left - hostRect.left + viewport.clientLeft * scaleX) / hostScaleX - host.clientLeft;
    const y = (rect.top - hostRect.top + viewport.clientTop * scaleY) / hostScaleY - host.clientTop;
    const bounds = {
      left: `${x + (insideViewport ? 0 : host.scrollLeft)}px`,
      top: `${y + (insideViewport ? 0 : host.scrollTop)}px`,
      width: `${(sizes[1] * scaleX) / hostScaleX}px`,
      height: `${(sizes[0] * scaleY) / hostScaleY}px`,
      zIndex: String(
        mount?.popup
          ? (parseInt(css.getPropertyValue("--dv-overlay-z-index")) || 999) + 1
          : Math.max(2, (parseInt(css.zIndex) || 0) + 1),
      ),
    };
    const colors = ["--scrollbar-thumb", "--scrollbar-thumb-hover"].map(
      (name) => [name, css.getPropertyValue(name)] as const,
    );
    return {
      axes,
      bounds,
      colors,
      scaleX,
      scaleY,
      lineHeight: parseFloat(css.lineHeight) || 24,
      height: sizes[0],
      directions,
      overscroll: css.overscrollBehavior,
    };
  };
  const render = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (!isActive()) return;
    if (geometryDirty || !metrics) {
      geometryDirty = false;
      const next = measure();
      metrics = next;
      Object.assign(layer.style, next.bounds);
      for (const [name, value] of next.colors) layer.style.setProperty(name, value);
      handles.forEach((handle, index) => {
        handle.style[index === 0 ? "height" : "width"] = `${next.axes[index].length}px`;
      });
      syncVisibility();
    }
    const { axes } = metrics;
    if (press && pendingPoint !== null) {
      const axis = axes[press.vertical ? 0 : 1];
      viewport[press.vertical ? "scrollTop" : "scrollLeft"] = Math.max(
        0,
        Math.min(axis.maximum, press.offset + (pendingPoint - press.point) * press.ratio),
      );
      pendingPoint = null;
    }
    const offsets = [viewport.scrollTop, viewport.scrollLeft];
    if (insideViewport) layer.style.translate = `${offsets[1]}px ${offsets[0]}px`;
    handles.forEach((handle, index) => {
      if (handle.hidden) return;
      const { maximum, travel } = axes[index];
      handle.style.transform = `translate${index === 0 ? "Y" : "X"}(${Math.max(0, Math.min(1, offsets[index] / maximum)) * travel}px)`;
    });
  };
  const schedule = () => {
    if (isActive()) frame ??= requestAnimationFrame(render);
  };
  const invalidate = () => {
    geometryDirty = true;
    schedule();
  };
  const observer = new ResizeObserver(invalidate);
  const textObserver = new MutationObserver(invalidate);
  const children = new Set<Element>();
  const observeChildren = () => {
    for (const child of children) {
      if (child.parentElement === viewport) continue;
      observer.unobserve(child);
      children.delete(child);
    }
    for (const child of viewport.children) {
      if (child === layer || children.has(child)) continue;
      children.add(child);
      observer.observe(child);
    }
    // 原生表格的宽高由 ResizeObserver 跟踪，行情改单元格不进文字观察。
    if (viewport.querySelector("table")) textObserver.disconnect();
    else textObserver.observe(viewport, { characterData: true, subtree: true });
  };
  const watch = () => {
    observer.observe(viewport);
    if (host !== viewport) observer.observe(host);
    observeChildren();
    if (mount) host.addEventListener("scroll", scrollAncestor, true);
  };
  const scrollAncestor = ({ target }: Event) => {
    if (target instanceof Element && target !== viewport && target.contains(viewport)) invalidate();
  };
  const disconnect = () => {
    observer.disconnect();
    textObserver.disconnect();
    if (mount) host.removeEventListener("scroll", scrollAncestor, true);
    children.clear();
  };
  const stopWatching = () => {
    if (isActive()) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    disconnect();
  };
  const finish = () => {
    const previous = press;
    if (!previous) return;
    if (pendingPoint !== null) render(); // 松手先提交最后一帧位置，再交回请求逻辑。
    press = null;
    previous.handle.removeAttribute("data-dragging");
    if (previous.handle.hasPointerCapture?.(previous.id))
      previous.handle.releasePointerCapture(previous.id);
    syncVisibility();
    stopWatching();
    window.removeEventListener("blur", blur);
    if (previous.vertical) getDrag()?.end();
  };
  const blur = () => {
    hovered = false;
    finish();
  };
  const enter = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || hovered) return;
    hovered = true;
    watch();
    geometryDirty = true;
    render();
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    const next = event.relatedTarget;
    // 滑块在视口外的覆盖层里，移到同一滚动区的滑块时保持显示。
    if (next instanceof Node && (viewport.contains(next) || layer.contains(next))) return;
    hovered = false;
    syncVisibility();
    stopWatching();
  };
  const down = (event: PointerEvent) => {
    const handle = event.target;
    if (
      event.button !== 0 ||
      !(handle instanceof HTMLElement) ||
      handle.hidden ||
      !handles.includes(handle)
    )
      return;
    if (geometryDirty) render();
    if (handle.hidden || !metrics) return;
    event.preventDefault();
    event.stopPropagation();
    finish();
    const vertical = handle === handles[0];
    const { maximum, travel } = metrics.axes[vertical ? 0 : 1];
    const scale = vertical ? metrics.scaleY : metrics.scaleX;
    press = {
      handle,
      id: event.pointerId,
      vertical,
      point: vertical ? event.clientY : event.clientX,
      offset: vertical ? viewport.scrollTop : viewport.scrollLeft,
      ratio: maximum / Math.max(1, travel) / (scale || 1),
    };
    handle.setAttribute("data-dragging", "");
    handle.setPointerCapture?.(event.pointerId);
    window.addEventListener("blur", blur);
    if (vertical) getDrag()?.start();
  };
  const move = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.id) return;
    if (!(event.buttons & 1)) {
      finish();
      return;
    }
    event.preventDefault();
    pendingPoint = press.vertical ? event.clientY : event.clientX;
    schedule();
  };
  const up = (event: PointerEvent) => {
    if (press?.id !== event.pointerId) return;
    if (event.type === "pointerup") pendingPoint = press.vertical ? event.clientY : event.clientX;
    finish();
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    const forwarded = new WheelEvent("wheel", {
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      shiftKey: event.shiftKey,
      cancelable: true,
      bubbles: true,
    });
    viewport.dispatchEvent(forwarded);
    if (!forwarded.defaultPrevented && metrics) {
      const unit =
        event.deltaMode === 1 ? metrics.lineHeight : event.deltaMode === 2 ? metrics.height : 1;
      const dx = (event.shiftKey ? event.deltaX || event.deltaY : event.deltaX) * unit;
      const dy = event.shiftKey ? 0 : event.deltaY * unit;
      for (let target: HTMLElement | null = viewport; target; target = target.parentElement) {
        const css = target === viewport ? null : getComputedStyle(target);
        const left = target.scrollLeft,
          top = target.scrollTop;
        if (css ? allowsScroll(css.overflowX || css.overflow) : metrics.directions[1])
          target.scrollLeft = Math.max(
            0,
            Math.min(target.scrollWidth - target.clientWidth, left + dx),
          );
        if (css ? allowsScroll(css.overflowY || css.overflow) : metrics.directions[0])
          target.scrollTop = Math.max(
            0,
            Math.min(target.scrollHeight - target.clientHeight, top + dy),
          );
        if (target.scrollLeft !== left || target.scrollTop !== top) break;
        if (/contain|none/.test(css?.overscrollBehavior ?? metrics.overscroll)) break;
      }
    }
  };
  layer.addEventListener("pointerdown", down);
  layer.addEventListener("pointerleave", leave);
  layer.addEventListener("pointermove", move);
  layer.addEventListener("pointerup", up);
  layer.addEventListener("pointercancel", up);
  layer.addEventListener("lostpointercapture", up);
  layer.addEventListener("wheel", wheel, { passive: false });
  const scroll = () => {
    if (!press) schedule();
  };
  viewport.addEventListener("scroll", scroll);
  viewport.addEventListener("input", invalidate);
  viewport.addEventListener("pointerenter", enter);
  viewport.addEventListener("pointerleave", leave);
  const destroy = () => {
    finish();
    if (frame !== undefined) cancelAnimationFrame(frame);
    disconnect();
    viewport.removeEventListener("scroll", scroll);
    viewport.removeEventListener("input", invalidate);
    viewport.removeEventListener("pointerenter", enter);
    viewport.removeEventListener("pointerleave", leave);
    viewport.removeAttribute("data-shared-scrollbar-viewport");
    layer.remove();
    if (!host.querySelector(`:scope > .${styles.layer}`))
      host.removeAttribute("data-shared-scrollbar-host");
  };

  if (isActive()) {
    watch();
    render();
  }
  const controller = {
    host,
    layer,
    finish,
    update: () => {
      if (isActive()) observeChildren();
      invalidate();
    },
    destroy: () => {
      destroy();
      controllers.delete(viewport);
    },
  };
  controllers.set(viewport, controller);
  return controller;
}
