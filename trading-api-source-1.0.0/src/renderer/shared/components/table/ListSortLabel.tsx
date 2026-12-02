import { useLayoutEffect, useRef } from "react";
import { measureTextInk } from "../../fonts/measureTextInk";
import { DirectionArrow } from "./DirectionArrow";
import styles from "./ListTable.module.css";

export function ListSortLabel({
  lines,
  active,
  order,
  highlightedLine,
}: {
  lines: readonly string[]; // 完整标题及业务分行。
  active: boolean; // 是否为当前排序指标。
  order: number; // 1降序、0升序。
  highlightedLine?: number; // 合并排序指标只强调当前选中的标题行。
}) {
  const arrowLine = highlightedLine ?? 0;
  const arrowText = active ? lines[arrowLine] : undefined;
  const titleRef = useRef<HTMLSpanElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const title = titleRef.current;
    const arrow = arrowRef.current;
    if (!arrowText || !title || !arrow) return;
    const measure = () => {
      const { fontStyle, fontWeight, fontSize, fontFamily, color } = getComputedStyle(title);
      const ink = measureTextInk(
        arrowText,
        `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`,
        { pixelRatio: window.devicePixelRatio, color },
      );
      arrow.style.setProperty("--direction-arrow-height", `${ink?.height ?? 0}px`);
      arrow.style.setProperty("--header-sort-arrow-descent", `${ink?.descent ?? 0}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title, { box: "device-pixel-content-box" });
    const theme = new MutationObserver(measure);
    theme.observe(title.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      theme.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [arrowLine, arrowText]);

  return (
    <span
      className={`${styles.headerSortLabel} ${active && highlightedLine === undefined ? styles.headerSortActive : ""}`}
      data-list-header-content // 测量每组完整标题的自然宽度。
    >
      {lines.map((line, index) => (
        <span
          key={line}
          ref={index === arrowLine ? titleRef : undefined}
          className={`${styles.headerSortLine} ${active && index === highlightedLine ? styles.headerSortActive : ""}`}
          data-list-sort-line
        >
          {line}
        </span>
      ))}
      {arrowText && (
        <span ref={arrowRef} className={styles.headerSortArrow} style={{ gridRow: arrowLine + 1 }}>
          <DirectionArrow down={order === 1} className={styles.headerSortActive} />
        </span>
      )}
    </span>
  );
}
