import React from "react";
import { Check } from "lucide-react";
import styles from "./SettingsCheckbox.module.css";

export interface SettingsCheckboxProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  ariaLabel?: string;
  className?: string;
}

export function SettingsCheckbox({
  checked,
  disabled = false,
  onChange,
  label,
  ariaLabel,
  className,
}: SettingsCheckboxProps) {
  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange(!checked);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const boxClasses = `${styles["checkbox-box"]} ${checked ? styles["is-checked"] : ""}`;

  const button = (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      aria-label={ariaLabel || (typeof label === "string" ? label : undefined)}
      className={boxClasses}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
    >
      {checked ? <Check size={14} strokeWidth={3} /> : null}
    </button>
  );

  if (!label) {
    return button;
  }

  return (
    <label
      className={`${styles["checkbox-wrapper"]} ${className ?? ""}`}
      onClick={(e) => {
        // Prevent double toggle if label wraps button
        if (disabled || e.target !== e.currentTarget) return;
        onChange(!checked);
      }}
      onPointerDown={handlePointerDown}
    >
      {button}
      <span className={styles["checkbox-label"]}>{label}</span>
    </label>
  );
}
