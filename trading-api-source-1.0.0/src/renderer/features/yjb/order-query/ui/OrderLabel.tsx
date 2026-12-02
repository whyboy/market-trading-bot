import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { measureTextInk } from "../../../../shared/fonts/measureTextInk";
import styles from "./OrderQuery.module.css";

const measurements = new Map<string, NonNullable<ReturnType<typeof measureTextInk>>>();

/** 表格保留正文基线；独立按钮可按实际字形上下界居中。 */
export function OrderLabel({
  children,
  scalePercent,
  visible = true,
  decorated = true,
  centerInk = false,
  alignmentText,
}: {
  children: string;
  scalePercent: number;
  visible?: boolean;
  decorated?: boolean;
  centerInk?: boolean;
  /** 同组按钮共用字形参照，避免按文案分别居中产生不同的像素基线。 */
  alignmentText?: string;
}) {
  const label = useRef<HTMLSpanElement>(null);
  const baseline = useRef<HTMLSpanElement>(null);
  const [geometry, setGeometry] = useState<{ height: number; top: number; offset: number }>();
  useLayoutEffect(() => {
    if (!visible || (!decorated && !centerInk)) return;
    const element = label.current!,
      marker = baseline.current!;
    const measure = () => {
      const style = getComputedStyle(element);
      const fontSize = Number.parseFloat(style.fontSize);
      const rect = element.getBoundingClientRect();
      // 基线与正文保持一致；同时换算祖先 transform 的坐标比例。
      const layoutHeight = Number.parseFloat(style.height);
      if (!(fontSize > 0 && layoutHeight > 0 && rect.height > 0)) return;
      const ratio = rect.height / layoutHeight;
      const baselineY = (marker.getBoundingClientRect().top - rect.top) / ratio;
      const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const measuredText = centerInk ? (alignmentText ?? children) : children;
      const key = `${font}\n${measuredText}`;
      let bounds = measurements.get(key);
      if (!bounds) {
        bounds = measureTextInk(measuredText, font);
        if (!bounds) return;
        if (measurements.size >= 128) measurements.delete(measurements.keys().next().value!);
        measurements.set(key, bounds);
      }
      // 背景围绕字形绘制，文字及其行框不参与位移或裁剪。
      const { ascent, height } = bounds;
      const top = baselineY - ascent;
      // 只移动文字层；基线标记留在原位，避免测量反馈。上下空隙均为 (容器高 - 字形高) / 2。
      const dpr = window.devicePixelRatio || 1;
      const pixelScale = ratio * dpr;
      const idealOffset = (layoutHeight - height) / 2 - top;
      const baselineScreen = rect.top * dpr + baselineY * pixelScale;
      const offset = centerInk
        ? (Math.round(baselineScreen + idealOffset * pixelScale) - baselineScreen) / pixelScale
        : 0;
      const next = { height, top, offset };
      setGeometry((current) =>
        current?.height === next.height &&
        current.top === next.top &&
        current.offset === next.offset
          ? current
          : next,
      );
    };
    measure();
    // 行高变化只重算装饰位置；装饰层不影响观测尺寸，不产生布局反馈循环。
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [children, scalePercent, visible, decorated, centerInk, alignmentText]);
  return (
    <span
      ref={label}
      className={styles.orderLabel}
      data-decorated={decorated}
      style={
        geometry
          ? ({
              "--order-ink-height": `${geometry.height}px`,
              "--order-ink-top": `${geometry.top}px`,
              "--order-ink-offset": `${geometry.offset}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {centerInk ? <span className={styles.centeredOrderText}>{children}</span> : children}
      <span ref={baseline} className={styles.orderLabelBaseline} aria-hidden="true" />
    </span>
  );
}
