import {
  fitFloatingPosition,
  windowContentBounds,
} from "../../../../shared/components/window/windowContentBounds";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ToolbarDate } from "../../../../shared/components/table/TableToolbar";
import {
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import { dayDistance, monthDays, shiftDay, shiftMonth } from "../model/calendar";
import styles from "./QueryCalendar.module.css";

type Range = { startDate: string | null; endDate: string | null };
type Side = "start" | "end";
type Dates = { startDate: string; endDate: string };
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

export function QueryCalendar({
  value,
  today,
  onChange,
  mode = "range",
  maxSpanDays,
}: {
  value: Range;
  today: string;
  onChange: (value: { startDate: string; endDate: string }) => void;
  mode?: "range" | "month";
  maxSpanDays?: number;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [months, setMonths] = useState({ start: today.slice(0, 7), end: today.slice(0, 7) });
  const [draft, setDraft] = useState<Dates>({ startDate: today, endDate: today });
  const [focus, setFocus] = useState({ side: "start" as Side, date: today });
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(
    null,
  );
  const placed = position !== null;
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const popup = panel.current,
      anchor = trigger.current;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const { bounds } = windowContentBounds(popup.ownerDocument);
      const above = Math.max(0, rect.top - bounds.top - 12);
      const below = Math.max(0, bounds.bottom - rect.bottom - 12);
      const upward = popup.scrollHeight > below && above > below;
      const maxHeight = Math.max(0, bounds.height - 16);
      const height = Math.min(popup.scrollHeight, maxHeight);
      popup.style.maxWidth = Math.max(0, bounds.width - 16) + "px";
      setPosition({
        ...fitFloatingPosition(
          bounds,
          { left: rect.left, top: upward ? rect.top - height - 6 : rect.bottom + 6 },
          { width: popup.offsetWidth, height },
        ),
        maxHeight,
      });
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(popup);
    observer?.observe(anchor);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !placed) return;
    const prefix = mode === "month" ? "" : `[data-side="${focus.side}"] `;
    panel.current
      ?.querySelector<HTMLButtonElement>(`${prefix}[data-date="${focus.date}"]:not(:disabled)`)
      ?.focus({ preventScroll: true });
  }, [open, placed, focus, mode]);
  const error =
    draft.startDate > draft.endDate
      ? "开始日期不能晚于结束日期。"
      : maxSpanDays !== undefined && dayDistance(draft.startDate, draft.endDate) > maxSpanDays
        ? `日期跨度不能超过${maxSpanDays}天。`
        : null;
  const setMonth = (side: Side, month: string) =>
    setMonths((current) => ({ ...current, [side]: month }));
  const historical =
    mode === "month"
      ? value.startDate && value.startDate.slice(0, 7) < today.slice(0, 7)
      : value.endDate && value.endDate < today;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-label={mode === "month" ? "转账流水月份" : "选择查询日期范围"}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-toolbar-date
        data-historical={historical || undefined}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          const startDate = value.startDate && value.startDate <= today ? value.startDate : today;
          const endDate = value.endDate && value.endDate <= today ? value.endDate : today;
          setMonths({ start: startDate.slice(0, 7), end: endDate.slice(0, 7) });
          setDraft({ startDate, endDate });
          setFocus({
            side: "start",
            date: mode === "month" ? `${startDate.slice(0, 7)}-01` : startDate,
          });
          setPosition(null);
          setScale(
            Number.parseFloat(
              getComputedStyle(trigger.current!).getPropertyValue("--query-scale"),
            ) || 1,
          );
          setOpen(true);
        }}
      >
        {mode === "month" ? (
          <ToolbarDate value={value.startDate?.slice(0, 7)} />
        ) : (
          <>
            <ToolbarDate value={value.startDate} />
            <ArrowRight size={12} aria-hidden="true" />
            <ToolbarDate value={value.endDate} />
          </>
        )}
        <CalendarDays size={13} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            aria-modal="false"
            aria-label={mode === "month" ? "选择月份" : "选择日期范围"}

            data-mode={mode}
            className={styles.panel}
            style={
              {
                "--calendar-scale": scale,
                ...position,
                visibility: position ? "visible" : "hidden",
              } as CSSProperties
            }
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget) &&
                !trigger.current?.contains(event.relatedTarget)
              )
                close();
            }}
          >
            {mode === "month" ? (
              <>
                <MonthHeader
                  month={months.start}
                  today={today}
                  yearOnly
                  onChange={(month) => setMonth("start", month)}
                />
                <div className={styles.monthGrid}>
                  {Array.from(
                    { length: 12 },
                    (_, index) =>
                      `${months.start.slice(0, 4)}-${String(index + 1).padStart(2, "0")}`,
                  ).map((item) => (
                    <button
                      key={item}
                      type="button"
                      data-date={`${item}-01`}
                      disabled={item > today.slice(0, 7)}
                      data-endpoint={item === value.startDate?.slice(0, 7)}
                      onClick={() => {
                        onChange({ startDate: `${item}-01`, endDate: `${item}-01` });
                        close(true);
                      }}
                    >
                      {Number(item.slice(5))}月
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className={styles.months}>
                  {(["start", "end"] as const).map((side) => (
                    <DatePanel
                      key={side}
                      side={side}
                      month={months[side]}
                      draft={draft}
                      today={today}
                      focusDate={
                        focus.side === side
                          ? focus.date
                          : draft[side === "start" ? "startDate" : "endDate"]
                      }
                      onMonthChange={(month) => setMonth(side, month)}
                      onFocus={(date) =>
                        setFocus((current) =>
                          current.side === side && current.date === date ? current : { side, date },
                        )
                      }
                      onChange={(date) =>
                        setDraft((current) => ({
                          ...current,
                          [side === "start" ? "startDate" : "endDate"]: date,
                        }))
                      }
                    />
                  ))}
                </div>
                <div className={styles.actions}>
                  {error && <span role="alert">{error}</span>}
                  <button type="button" onClick={() => close(true)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className={styles.apply}
                    disabled={!!error}
                    onClick={() => {
                      onChange(draft);
                      close(true);
                    }}
                  >
                    应用
                  </button>
                </div>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

function MonthHeader({
  month,
  today,
  onChange,
  yearOnly = false,
}: {
  month: string;
  today: string;
  onChange: (month: string) => void;
  yearOnly?: boolean;
}) {
  const canNavigate = (offset: number) => {
    const next = shiftMonth(month, offset);
    return (
      next >= "1900-01" &&
      (yearOnly ? next.slice(0, 4) <= today.slice(0, 4) : next <= today.slice(0, 7))
    );
  };
  return (
    <div className={styles.monthHeader}>
      <div className={styles.previous}>
        <button
          type="button"
          aria-label="上一年"
          disabled={!canNavigate(-12)}
          onClick={() => onChange(shiftMonth(month, -12))}
        >
          <ChevronsLeft size={15} />
        </button>
        {!yearOnly && (
          <button
            type="button"
            aria-label="上一月"
            disabled={!canNavigate(-1)}
            onClick={() => onChange(shiftMonth(month, -1))}
          >
            <ChevronLeft size={15} />
          </button>
        )}
      </div>
      <h3 aria-live="polite">
        {month.slice(0, 4)}年{!yearOnly && ` ${Number(month.slice(5))}月`}
      </h3>
      <div className={styles.next}>
        {!yearOnly && (
          <button
            type="button"
            aria-label="下一月"
            disabled={!canNavigate(1)}
            onClick={() => onChange(shiftMonth(month, 1))}
          >
            <ChevronRight size={15} />
          </button>
        )}
        <button
          type="button"
          aria-label="下一年"
          disabled={!canNavigate(12)}
          onClick={() => onChange(shiftMonth(month, 12))}
        >
          <ChevronsRight size={15} />
        </button>
      </div>
    </div>
  );
}

function DatePanel({
  side,
  month,
  draft,
  today,
  focusDate,
  onMonthChange,
  onFocus,
  onChange,
}: {
  side: Side;
  month: string;
  draft: Dates;
  today: string;
  focusDate: string;
  onMonthChange: (month: string) => void;
  onFocus: (date: string) => void;
  onChange: (date: string) => void;
}) {
  const label = side === "start" ? "开始日期" : "结束日期";
  const selected = draft[side === "start" ? "startDate" : "endDate"];
  const dates = monthDays(month);
  const unavailable = (date: string) => date < "1900-01-01" || date > today;
  return (
    <section data-side={side} aria-label={label}>
      <div className={styles.endpointLabel}>
        <span>{label}</span>
        <strong>{selected}</strong>
      </div>
      <MonthHeader month={month} today={today} onChange={onMonthChange} />
      <div
        role="grid"
        aria-label={`${label}日历`}
        className={styles.days}
        onKeyDown={(event) => {
          const date = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-date]")
            ?.dataset.date;
          if (!date) return;
          const offsets: Record<string, number> = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -7,
            ArrowDown: 7,
          };
          const offset = offsets[event.key];
          if (offset === undefined) return;
          event.preventDefault();
          const next = shiftDay(date, offset);
          if (unavailable(next)) return;
          if (next.slice(0, 7) !== month) onMonthChange(next.slice(0, 7));
          onFocus(next);
        }}
      >
        <div role="row" className={styles.weekdays}>
          {weekdays.map((day) => (
            <span key={day} role="columnheader">
              {day}
            </span>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, week) => (
          <div key={week} role="row" className={styles.week}>
            {dates.slice(week * 7, week * 7 + 7).map((date) => {
              const inside = date.slice(0, 7) === month;
              const inRange =
                draft.startDate <= draft.endDate &&
                date >= draft.startDate &&
                date <= draft.endDate;
              return (
                <button
                  key={date}
                  type="button"
                  role="gridcell"
                  aria-label={date}
                  aria-selected={inside && date === selected}
                  aria-current={date === today ? "date" : undefined}
                  data-date={date}
                  data-outside={!inside}
                  data-in-range={inside && inRange}
                  data-endpoint={inside && date === selected}
                  data-range-start={inside && date === draft.startDate}
                  data-range-end={inside && date === draft.endDate}
                  tabIndex={inside && date === focusDate ? 0 : -1}
                  disabled={!inside || unavailable(date)}
                  onFocus={() => onFocus(date)}
                  onClick={() => onChange(date)}
                >
                  {Number(date.slice(-2))}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
