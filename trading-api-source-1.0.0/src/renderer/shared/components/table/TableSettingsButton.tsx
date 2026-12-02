import { SettingsIcon } from "../icons/SettingsIcon";
import { useSettingsDialogActions } from "../settings/SettingsDialogContext";
import styles from "./ListTable.module.css";

/** 与工作区编辑入口共用页面弹窗目标，聚合器子组件直接传自身实例 ID。 */
export function TableSettingsButton({ instanceId }: { instanceId: string }) {
  const dialogs = useSettingsDialogActions();
  return (
    <button
      type="button"
      className={`${styles.rangeToggle} ${styles.settingsButton}`}
      aria-label="组件设置"
      onClick={() => dialogs.open({ kind: "component", id: instanceId })}
    >
      <SettingsIcon className={styles.rangeToggleIcon} strokeWidth={2} />
    </button>
  );
}
