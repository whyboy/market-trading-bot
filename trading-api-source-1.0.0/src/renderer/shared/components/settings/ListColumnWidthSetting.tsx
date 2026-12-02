import { MAX_HEADER_GAP, MIN_HEADER_GAP } from "@shared/domain/listSettings";
import { SettingsSlider } from "./SettingsSlider";
import styles from "./ComponentSettingsPanel.module.css";

export function ListColumnWidthSetting({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className={styles["scale-row"]}>
      <span className={styles["scale-label"]}>统一列宽：{value}px</span>
      <SettingsSlider
        ariaLabel="统一列宽"
        min={MIN_HEADER_GAP}
        max={MAX_HEADER_GAP}
        step={1}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
