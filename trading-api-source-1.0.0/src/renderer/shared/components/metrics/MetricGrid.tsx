import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import styles from "./MetricGrid.module.css";

export interface MetricItem {
  id: string;
  label: string;
  value: ReactNode;
  valueClassName?: string;
  fullWidth?: boolean;
}

/** 所有行按最长的可见字段统一列数，标签和值保留各自的自然宽度。 */
export function MetricGrid({
  items,
  className,
  ariaLabel,
  maxColumns = items.length,
}: {
  items: readonly MetricItem[];
  className?: string;
  ariaLabel: string;
  maxColumns?: number;
}) {
  const ref = useRef<HTMLDListElement>(null);
  const [columns, setColumns] = useState(1);
  const itemKey = JSON.stringify(items.map((item) => [item.id, item.fullWidth]));
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const entries = Array.from(grid.children).filter(
      (entry) => entry.getAttribute("data-full-width") !== "true",
    );
    const measure = () => {
      const css = getComputedStyle(grid);
      const pixels = (value: string) => Number.parseFloat(value) || 0;
      const width = grid.clientWidth - pixels(css.paddingLeft) - pixels(css.paddingRight);
      if (width <= 0) return; // 隐藏面板保留上次列数，恢复尺寸后再校准。
      const gap = pixels(css.columnGap);
      let longest = 0;
      for (const entry of entries) {
        const label = entry.querySelector("dt");
        const value = entry.querySelector("dd");
        if (!label || !value) continue;
        longest = Math.max(
          longest,
          label.getBoundingClientRect().width +
            value.getBoundingClientRect().width +
            pixels(getComputedStyle(entry).columnGap),
        );
      }
      if (longest <= 0) return;
      const count = Math.max(
        1,
        Math.min(
          entries.length,
          maxColumns,
          Math.floor((width + gap) / (Math.ceil(longest) + gap)),
        ),
      );
      setColumns((current) => (current === count ? current : count));
    };
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    for (const entry of entries) {
      for (const text of entry.children) observer.observe(text);
    }
    document.fonts?.addEventListener("loadingdone", schedule);
    measure();
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [itemKey, maxColumns]);

  return (
    <dl
      ref={ref}
      className={`${styles.grid} ${className ?? ""}`}
      aria-label={ariaLabel}
      style={{ "--metric-columns": columns } as CSSProperties}
    >
      {items.map((item) => (
        <div
          key={item.id}
          className={`${styles.item} ${item.fullWidth ? styles.fullWidth : ""}`}
          data-full-width={item.fullWidth || undefined}
        >
          <dt className={styles.label}>{item.label}</dt>
          <dd className={`${styles.value} ${item.valueClassName ?? ""}`}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
