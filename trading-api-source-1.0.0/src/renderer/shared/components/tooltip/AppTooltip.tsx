import { fitFloatingPosition, windowContentBounds } from "../window/windowContentBounds";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./AppTooltip.module.css";

interface TooltipState {
  text: string;
  x: number;
  y: number;
  placement: "bottom" | "top";
}

export function AppTooltip() {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const activeTargetRef = useRef<Element | null>(null);

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      activeTargetRef.current = null;
      setTooltip(null);
    };
    const handlePointerOver = (event: PointerEvent) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-tooltip]");
      if (!target) return;
      const text = target.getAttribute("data-tooltip");
      if (!text) return;

      if (activeTargetRef.current === target) return;
      activeTargetRef.current = target;

      if (timerRef.current !== null) window.clearTimeout(timerRef.current);

      timerRef.current = window.setTimeout(() => {
        if (!document.body.contains(target)) return;
        const rect = target.getBoundingClientRect();
        const { bounds } = windowContentBounds(target.ownerDocument);
        const spaceBelow = bounds.bottom - rect.bottom;
        const placement = spaceBelow < 35 ? "top" : "bottom";
        const x = rect.left + rect.width / 2;
        const y = placement === "bottom" ? rect.bottom + 6 : rect.top - 6;

        setTooltip({ text, x, y, placement });
      }, 180);
    };

    const handlePointerOut = (event: PointerEvent) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-tooltip]");
      if (target && target === activeTargetRef.current) {
        const related = event.relatedTarget;
        if (related instanceof Element && related.closest("[data-tooltip]") === target) return;
        clear();
      }
    };

    const handlePointerDown = clear;

    document.addEventListener("pointerover", handlePointerOver, true);
    document.addEventListener("pointerout", handlePointerOut, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("blur", clear);
    window.addEventListener("resize", clear);

    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      document.removeEventListener("pointerover", handlePointerOver, true);
      document.removeEventListener("pointerout", handlePointerOut, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", clear);
    };
  }, []);

  useLayoutEffect(() => {
    const element = popup.current;
    if (!tooltip || !element) return;
    const { bounds } = windowContentBounds(element.ownerDocument);
    element.style.maxWidth = Math.max(0, bounds.width - 8) + "px";
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const above = tooltip.placement === "top";
    const position = fitFloatingPosition(
      bounds,
      { left: tooltip.x - width / 2, top: tooltip.y - (above ? height : 0) },
      { width, height },
      4,
    );
    element.style.left = position.left + width / 2 + "px";
    element.style.top = position.top + (above ? height : 0) + "px";
  }, [tooltip]);

  if (!tooltip || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={styles["app-tooltip-popup"]}
      data-placement={tooltip.placement}
      role="tooltip"
      ref={popup}
    >
      {tooltip.text}
    </div>,
    document.body,
  );
}
