import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { windowContentBounds } from "../window/windowContentBounds";
import styles from "./SettingsSelect.module.css";

export interface SettingsSelectOption<Value extends string | number> {
  value: Value;
  label: string;
}

/** 公共离散选项下拉框：统一主题、弹层定位及键盘交互。 */
export function SettingsSelect<Value extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
  size = "default",
  variant = "default",
  menuMinWidth,
  menuLayout = "scroll",
  tone = "neutral",
  displayLabel,
}: {
  label: string;
  value: Value;
  options: readonly SettingsSelectOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  className?: string;
  size?: "default" | "small";
  variant?: "default" | "subtle" | "toolbar";
  menuMinWidth?: number;
  menuLayout?: "scroll" | "fit";
  tone?: "neutral" | "positive" | "negative";
  displayLabel?: string;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    height?: number;
    gridTemplateRows?: string;
  } | null>(null);
  const [{ index: active, byPointer }, setActive] = useState({ index: 0, byPointer: false });
  const open = !!position && !disabled && options.length > 0;
  const show = () => {
    if (disabled || !trigger.current || !options.length) return;
    const rect = trigger.current.getBoundingClientRect();
    const { bounds: area } = windowContentBounds(trigger.current.ownerDocument);
    const availableWidth = Math.max(1, area.width - 16);
    const availableHeight = Math.max(1, area.height - 16);
    const desiredHeight = Math.min(284, options.length * 30 + 10);
    const below = area.bottom - rect.bottom - 12;
    const above = rect.top - area.top - 12;
    const upward = below < desiredHeight && above > below;
    const height = Math.min(desiredHeight, availableHeight, Math.max(40, upward ? above : below));
    const width = Math.min(
      Math.max(menuMinWidth ?? (size === "small" ? 80 : 136), rect.width),
      availableWidth,
    );
    const leftFor = (width: number) =>
      Math.max(area.left + 8, Math.min(rect.left, area.right - width - 8));
    const topFor = (height: number) =>
      Math.max(
        area.top + 8,
        Math.min(upward ? rect.top - height - 4 : rect.bottom + 4, area.bottom - height - 8),
      );
    const next: NonNullable<typeof position> = {
      left: leftFor(width),
      top: topFor(height),
      width,
      maxHeight: height,
    };
    if (menuLayout === "fit") {
      // 短菜单在正文范围内避让，矮窗口按列排布。
      const rowsPerColumn = Math.max(1, Math.floor((availableHeight - 10) / 30));
      const maxColumns = Math.max(1, Math.floor(availableWidth / width));
      const columns = Math.min(maxColumns, Math.ceil(options.length / rowsPerColumn));
      const rows = Math.ceil(options.length / columns);
      next.width = width * columns;
      next.height = Math.min(availableHeight, rows * 30 + 10);
      next.maxHeight = next.height;
      next.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
      next.left = leftFor(next.width);
      next.top = topFor(next.height);
    }
    setPosition(next);
    setActive({
      index: Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
      byPointer: false,
    });
  };
  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setPosition(null);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const close = () => setPosition(null);
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [open]);
  useEffect(() => {
    if (open && !byPointer && menuLayout !== "fit")
      menu.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, byPointer, menuLayout]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        className={`${styles.trigger} ${className ?? ""}`}
        data-size={size}
        data-variant={variant}
        data-tone={tone}
        disabled={disabled}
        onClick={() => (open ? setPosition(null) : show())}
        onBlur={() => setPosition(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setPosition(null);
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            if (!open) show();
            else
              setActive({
                index:
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? options.length - 1
                      : Math.max(
                          0,
                          Math.min(
                            options.length - 1,
                            active + (event.key === "ArrowDown" ? 1 : -1),
                          ),
                        ),
                byPointer: false,
              });
          } else if ((event.key === "Enter" || event.key === " ") && open) {
            event.preventDefault();
            choose(active);
          } else if (/^[0-9]$/.test(event.key)) {
            const index = options.findIndex((option) => String(option.value) === event.key);
            if (index < 0) return;
            event.preventDefault();
            if (!open) show();
            setActive({ index, byPointer: false });
          }
        }}
      >
        <span>{displayLabel ?? options.find((option) => option.value === value)?.label ?? ""}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="listbox"
            aria-label={label}

            data-tone={tone}
            data-layout={menuLayout}
            data-keyboard-navigation={byPointer ? undefined : ""}
            className={styles.menu}
            style={position}
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((option, index) => (
              <div
                key={option.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={option.value === value}
                data-active={index === active && !byPointer}
                className={styles.option}
                onPointerMove={(event) => {
                  if (event.pointerType !== "touch" && (!byPointer || index !== active))
                    setActive({ index, byPointer: true });
                }}
                onClick={() => choose(index)}
              >
                <span>{option.label}</span>
                {option.value === value && <Check size={13} aria-hidden="true" />}
              </div>
            ))}
          </div>,
          document.fullscreenElement ?? document.body,
        )}
    </>
  );
}
