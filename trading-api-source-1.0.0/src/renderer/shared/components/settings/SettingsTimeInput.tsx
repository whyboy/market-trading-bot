import { useRef } from "react";
import styles from "./SettingsTimeInput.module.css";

const segments = ["小时", "分钟", "秒"] as const;
const placeholders = ["时", "分", "秒"] as const;

/** 保留条件原文；整侧留空为不限，缺省分段由业务校验按零处理。 */
export function SettingsTimeInput({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const parts = value ? value.split(":") : ["", "", ""];
  if (parts.length === 2) parts.push("00"); // 兼容已有 HH:mm 条件。
  const update = (index: number, next: string) => {
    if (!/^\d{0,2}$/.test(next)) return;
    const changed = segments.map((_, part) => (part === index ? next : (parts[part] ?? "")));
    onChange(changed.some(Boolean) ? changed.join(":") : "");
  };
  return (
    <span className={styles.time} role="group" aria-label={label}>
      {segments.map((segment, index) => (
        <span className={styles.segment} key={segment}>
          {index > 0 && <span aria-hidden="true">:</span>}
          <input
            className={styles.value}
            ref={(node) => {
              inputs.current[index] = node;
            }}
            type="text"
            inputMode="numeric"
            maxLength={2}
            aria-label={`${label}${segment}`}
            placeholder={placeholders[index]}
            value={parts[index] ?? ""}
            disabled={disabled}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              const next = event.target.value;
              update(index, next);
              if (/^\d{2}$/.test(next)) inputs.current[index + 1]?.focus();
            }}
            onKeyDown={(event) => {
              if (event.key === "Backspace" && !event.currentTarget.value && index > 0) {
                event.preventDefault();
                inputs.current[index - 1]?.focus();
              }
            }}
            onBlur={(event) => {
              const part = event.currentTarget.value;
              if (part?.length === 1) update(index, part.padStart(2, "0"));
            }}
          />
        </span>
      ))}
    </span>
  );
}
