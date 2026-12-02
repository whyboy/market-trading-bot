import type { ReactNode } from "react";
import styles from "./SettingsOption.module.css";

/** 同组按最长选项名称确定文字列宽，右侧控件统一左对齐。 */
export function SettingsOptionGroup({ children }: { children: ReactNode }) {
  return <div className={styles.group}>{children}</div>;
}

/** 选项名称单行完整展示，控件使用分组统一的右侧列。 */
export function SettingsOption({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.label}>{label}</span>
      <div className={styles.control}>{children}</div>
    </div>
  );
}
