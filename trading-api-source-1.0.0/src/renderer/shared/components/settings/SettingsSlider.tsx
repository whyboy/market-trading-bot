import React from "react";
import styles from "./SettingsSlider.module.css";

export interface SettingsSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  ariaLabel?: string;
  className?: string;
}

export function SettingsSlider({
  value,
  min,
  max,
  step = 1,
  onChange,
  ariaLabel,
  className,
}: SettingsSliderProps) {
  const progressPercent = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  return (
    <div className={`${styles["slider-root"]} ${className ?? ""}`}>
      <input
        type="range"
        className={styles["slider-input"]}
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={
          {
            "--progress": `${progressPercent}%`,
          } as React.CSSProperties
        }
      />
    </div>
  );
}
