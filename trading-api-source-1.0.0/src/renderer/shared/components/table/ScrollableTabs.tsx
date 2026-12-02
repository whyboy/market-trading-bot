import { Fragment, useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import styles from "./ScrollableTabs.module.css";
import { ToolbarLabel } from "./TableToolbar";

/** 工具栏标签共用样式、点击切换和键盘导航。 */
export function ScrollableTabs<T extends string | number>({
  value,
  onChange,
  options,
  label,
  orientation = "horizontal",
  compact = false,
  renderAfter,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  label: string;
  orientation?: "horizontal" | "vertical";
  compact?: boolean;
  renderAfter?: (value: T) => ReactNode;
}) {
  const canDrag = !compact && orientation === "horizontal";
  const tabListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 原生 focus-visible 可能由其他键触发；分类栏只在 Tab 导航后显示焦点框。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        tabListRef.current?.setAttribute("data-tab-navigation", "true");
      }
    };
    const onPointerDown = () => tabListRef.current?.removeAttribute("data-tab-navigation");
    // 捕获从分类栏外部按 Tab 进入的操作，不干预浏览器默认焦点移动。
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  const drag = useRef<{
    pointerId: number;
    x: number;
    scrollLeft: number;
    dragging: boolean;
  } | null>(null);
  const suppressPointerClick = useRef(false);
  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    suppressPointerClick.current = false;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const element = event.currentTarget;
    if (element.scrollWidth <= element.clientWidth) return;
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      scrollLeft: element.scrollLeft,
      dragging: false,
    };
  }
  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!(event.buttons & 1)) return endDrag(event);
    const delta = event.clientX - current.x;
    if (!current.dragging && Math.abs(delta) < 5) return;
    const element = event.currentTarget;
    if (!current.dragging) {
      current.dragging = true;
      suppressPointerClick.current = true;
      element.dataset.dragging = "true";
      element.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    element.scrollLeft = Math.max(
      0,
      Math.min(element.scrollWidth - element.clientWidth, current.scrollLeft - delta),
    );
  }
  return (
    <div
      ref={tabListRef}
      className={styles.tabList}
      role="tablist"
      aria-label={label}
      aria-orientation={orientation}
      data-compact={compact || undefined}
      data-hide-scrollbar
      onKeyDown={(event) => {
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.defaultPrevented
        )
          return;
        const button = event.target as HTMLElement;
        if (button.closest('[role="tablist"]') !== event.currentTarget) return;
        const backwards = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
        const forwards = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
        if (![backwards, forwards, "Home", "End"].includes(event.key)) return;
        const buttons = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
            ':scope > button[role="tab"]:not(:disabled)',
          ),
        ];
        const index = buttons.indexOf(button as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        event.stopPropagation();
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : Math.max(
                  0,
                  Math.min(buttons.length - 1, index + (event.key === forwards ? 1 : -1)),
                );
        buttons[next].focus({ preventScroll: true });
        buttons[next].scrollIntoView({ block: "nearest", inline: "nearest" });
        if (next !== index) buttons[next].click();
      }}
      onPointerDown={canDrag ? startDrag : undefined}
      onPointerMove={canDrag ? moveDrag : undefined}
      onClickCapture={(event) => {
        if (!suppressPointerClick.current || event.detail === 0) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onPointerLeave={(event) => {
        if (drag.current?.dragging) return;
        moveDrag(event);
        if (!drag.current?.dragging) endDrag(event);
      }}
    >
      {options.map((item) => (
        <Fragment key={item.value}>
          <button
            type="button"
            role="tab"
            className={styles.tab}
            aria-selected={item.value === value}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
          >
            <ToolbarLabel>{item.label}</ToolbarLabel>
          </button>
          {renderAfter?.(item.value)}
        </Fragment>
      ))}
    </div>
  );
}
