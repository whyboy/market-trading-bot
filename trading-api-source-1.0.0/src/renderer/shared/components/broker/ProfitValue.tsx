import { formatRecord } from "./format";
import styles from "./BrokerControls.module.css";

export function profitColor(value: string) {
  return /^[+-]?0*(?:\.0*)?$/.test(value)
    ? styles.flat
    : value.startsWith("-")
      ? styles.negative
      : styles.positive;
}

export function ProfitValue({
  value,
  rate,
}: {
  value: string | null | undefined;
  rate: string | null | undefined;
}) {
  return (
    <span className={value ? profitColor(value) : undefined}>
      {formatRecord(value, "profit")}
      {value && (
        <>
          {" "}
          <span className={styles.profitRate}>({formatRecord(rate, "percent")})</span>
        </>
      )}
    </span>
  );
}
