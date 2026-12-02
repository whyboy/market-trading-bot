import type { BrokerRecordColumn } from "@shared/contracts/broker-query";
export function formatRecord(
  value: string | null | undefined,
  format: BrokerRecordColumn["format"],
) {
  if (value === null || value === undefined) return "-";
  const trimmed = value.trim();
  if (trimmed === "") return "-";
  if (format === "date" && /^\d{8}$/.test(trimmed))
    return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6)}`;
  if (format === "time" && /^\d{1,6}$/.test(trimmed)) {
    const time = trimmed.padStart(6, "0");
    return `${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}`;
  }
  if (format === "number" && /^[+-]?\.\d+$/.test(trimmed))
    return trimmed.replace(/^([+-]?)\./, "$10.");
  if (
    ["money", "profit", "price", "percent"].includes(format) &&
    /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)
  ) {
    const negative = trimmed.startsWith("-");
    const [wholeRaw, fraction = ""] = trimmed.replace(/^[+-]/, "").split(".");
    const whole = wholeRaw || "0";
    const places = 2;
    const digits = BigInt(whole + fraction),
      denominator = 10n ** BigInt(fraction.length),
      factor = 10n ** BigInt(places);
    const rounded = (digits * factor + denominator / 2n) / denominator;
    const raw = rounded.toString().padStart(places + 1, "0");
    const sign = negative && rounded ? "-" : trimmed.startsWith("+") ? "+" : "";
    return `${sign}${raw.slice(0, -places).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${raw.slice(-places)}${format === "percent" ? "%" : ""}`;
  }
  return trimmed;
}

/** 展示收益率：盈亏 /（当前资产或市值 - 盈亏）；缺值或非正基数不计算。 */
export function profitPercentage(
  profit: string | null | undefined,
  currentValue: string | null | undefined,
  baselineProfit: string | null | undefined = profit,
): string | null {
  if (
    !profit ||
    !currentValue ||
    !baselineProfit ||
    ![profit, currentValue, baselineProfit].every((v) => /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v))
  )
    return null;
  const places = Math.max(
    ...[profit, currentValue, baselineProfit].map((v) => v.split(".")[1]?.length ?? 0),
  );
  const scaled = (v: string) => {
    const [wholeRaw, fraction = ""] = v.replace(/^-/, "").split(".");
    return (
      BigInt((wholeRaw || "0") + fraction.padEnd(places, "0")) * (v.startsWith("-") ? -1n : 1n)
    );
  };
  const income = scaled(profit),
    basis = scaled(currentValue) - scaled(baselineProfit);
  if (basis <= 0n) return null;
  const absolute = income < 0n ? -income : income;
  const rounded = (absolute * 10000n + basis / 2n) / basis;
  const digits = rounded.toString().padStart(3, "0");
  return `${income < 0n && rounded ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
