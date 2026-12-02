import type { SettingsSelectOption } from "./SettingsSelect";
import type { ReactNode } from "react";
import styles from "./SettingsCategoryTabs.module.css";

/** 设置中的平铺分类；只响应按钮自身，不扩大到整行空白。 */
export function SettingsCategoryTabs<Value extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  renderLabel,
  appearance,
}: {
  label: string;
  value: Value;
  options: readonly SettingsSelectOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  renderLabel?: (option: SettingsSelectOption<Value>) => ReactNode;
  appearance?: "heading";
}) {
  return (
    <div
      className={
        appearance === "heading" ? `${styles.categories} ${styles.heading}` : styles.categories
      }
      role="group"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {renderLabel ? renderLabel(option) : option.label}
        </button>
      ))}
    </div>
  );
}
