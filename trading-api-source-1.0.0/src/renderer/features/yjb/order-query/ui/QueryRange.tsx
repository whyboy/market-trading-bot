import type { BrokerQueryScope } from "@shared/contracts/broker-query";
import { ToolbarLabel } from "../../../../shared/components/table/TableToolbar";
import { defaultScope } from "../model/records";
import { QueryCalendar } from "./QueryCalendar";
import styles from "./OrderQuery.module.css";

const presets = [
  { label: "1天", days: 1 },
  { label: "1周", days: 7 },
  { label: "1个月", months: 1 },
  { label: "3个月", months: 3 },
] as const;

export function QueryRange({
  scope,
  onChange,
}: {
  scope: BrokerQueryScope;
  onChange: (patch: Partial<BrokerQueryScope>) => void;
}) {
  const today = defaultScope("historyOrders").endDate!;
  if (scope.kind === "bankTransfers")
    return (
      <div className={styles.range}>
        <ToolbarLabel>月份</ToolbarLabel>
        <QueryCalendar mode="month" value={scope} today={today} onChange={onChange} />
      </div>
    );
  return (
    <div className={styles.range} aria-label="查询日期范围">
      {presets.map((preset) => {
        const start = new Date(`${today}T00:00:00Z`);
        if ("days" in preset) start.setUTCDate(start.getUTCDate() - preset.days + 1);
        else {
          const day = start.getUTCDate();
          start.setUTCDate(1);
          start.setUTCMonth(start.getUTCMonth() - preset.months);
          const last = new Date(
            Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
          ).getUTCDate();
          start.setUTCDate(Math.min(day, last));
        }
        const startDate = start.toISOString().slice(0, 10);
        return (
          <button
            key={preset.label}
            type="button"
            className={styles.rangePreset}
            aria-pressed={scope.startDate === startDate && scope.endDate === today}
            onClick={() => onChange({ startDate, endDate: today })}
          >
            <ToolbarLabel>{preset.label}</ToolbarLabel>
          </button>
        );
      })}
      <ToolbarLabel className={styles.rangeLabel}>时间</ToolbarLabel>
      <QueryCalendar
        value={scope}
        today={today}
        onChange={onChange}
        maxSpanDays={
          scope.kind === "cashFlows"
            ? 99
            : ["historyOrders", "historyTrades"].includes(scope.kind)
              ? 100
              : undefined
        }
      />
      {scope.kind === "cashFlows" && (
        <ToolbarLabel className={styles.cashNotice}>延迟15分钟</ToolbarLabel>
      )}
    </div>
  );
}
