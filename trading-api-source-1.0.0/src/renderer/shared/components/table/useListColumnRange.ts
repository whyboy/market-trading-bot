import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { planListColumnRange } from "../../../../shared/domain/listColumnRange";

export function useListColumnRange(
  scrollRef: RefObject<HTMLDivElement | null>,
  widths: readonly number[],
  scalePercent: number,
  enabled: boolean,
) {
  const offsets = useMemo(() => {
    const next = [0];
    for (const width of widths) next.push(next[next.length - 1] + (width * scalePercent) / 100);
    return next;
  }, [widths, scalePercent]); // 同一列宽序列只计算一次实际像素前缀和。
  const [range, setRange] = useState({ start: 0, end: widths.length });
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!enabled || !element) return;
    const targetWindow = element.ownerDocument.defaultView;
    let lastLeft: number | undefined;
    const measure = (left: number) => {
      const width = element.clientWidth;
      if (width <= 0) return; // 零宽度保留已有范围，恢复可见后重新测量。
      lastLeft = left;
      const next = planListColumnRange(offsets, left, width);
      setRange((current) =>
        current.start === next.start && current.end === next.end ? current : next,
      );
    };
    const onScroll = () => {
      const left = element.scrollLeft;
      if (left !== lastLeft) measure(left);
    }; // 纵向滚动不读取宽度或计算列范围。
    const onResize = () => measure(element.scrollLeft);
    onResize();
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer = targetWindow?.ResizeObserver
      ? new targetWindow.ResizeObserver(onResize)
      : null;
    observer?.observe(element, { box: "content-box" });
    if (!observer) targetWindow?.addEventListener("resize", onResize);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      if (!observer) targetWindow?.removeEventListener("resize", onResize);
    };
  }, [scrollRef, enabled, offsets]); // 表体只读原生位置，不写入滚动坐标或触发分页。
  const start = Math.min(range.start, widths.length);
  const end = Math.min(range.end, widths.length);
  return start < end || widths.length === 0 ? { start, end } : { start: 0, end: widths.length };
}
