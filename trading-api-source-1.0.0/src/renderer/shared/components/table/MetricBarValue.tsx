import styles from "./ListTable.module.css";

const DOMINANCE_MIN_PEAK = 10;

/** 按当前可见行计算主力主导率（%）的归一化峰值，至少保留 10% 防止全表极小值被拉满。 */
export function computeDominancePeak<Row>(
  rows: readonly Row[],
  getValue: (row: Row) => number | null,
): number {
  let peak = DOMINANCE_MIN_PEAK;
  for (const row of rows) {
    const value = getValue(row);
    if (value !== null && Number.isFinite(value)) {
      const magnitude = Math.abs(value);
      if (magnitude > peak) peak = magnitude;
    }
  }
  return peak;
}

/** 方案 C：右对齐数值 + 右侧 28px 迷你进度槽，文字与进度槽分离不重叠。 */
export function MetricBarValue({
  text,
  value,
  peak,
  toneClass,
}: {
  text: string;
  value: number;
  peak: number;
  toneClass: string;
}) {
  const ratio = peak > 0 ? Math.min(1, Math.abs(value) / peak) : 0;
  const widthPercent = ratio > 0 ? Math.max(4, Math.round(ratio * 100)) : 0;
  const fillTone =
    value > 0 ? styles.metricTrackPositive : value < 0 ? styles.metricTrackNegative : "";
  return (
    <span className={styles.metricTrackCell}>
      <span className={toneClass}>{text}</span>
      <span className={styles.metricTrack} aria-hidden="true">
        {widthPercent > 0 && (
          <span
            className={`${styles.metricTrackFill} ${fillTone}`}
            style={{ width: `${widthPercent}%` }}
          />
        )}
      </span>
    </span>
  );
}
