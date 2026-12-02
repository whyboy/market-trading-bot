import { marketDate } from "@shared/domain/tradingTime";
import type { BrokerQueryKind, BrokerQueryScope } from "@shared/contracts/broker-query";
export type QueryDateCache = Map<BrokerQueryKind, Pick<BrokerQueryScope, "startDate" | "endDate">>;
export const currencies = [
  { value: "0", label: "人民币 CNY" },
  { value: "1", label: "美元 USD" },
  { value: "2", label: "港币 HKD" },
] as const;

export const datedQuery = (kind: BrokerQueryKind) =>
  [
    "historyOrders",
    "historyTrades",
    "closedPositions",
    "cashFlows",
    "taxOverdue",
    "taxPaid",
    "bankTransfers",
  ].includes(kind);

/** 成本价乘以 1.03，保留十进制精度，展示时再统一舍入。 */
export function profitTargetPrice(cost: string | null | undefined): string | null {
  if (!cost || !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cost)) return null;
  const [wholeRaw, fraction = ""] = cost.replace(/^-/, "").split(".");
  const digits = (BigInt((wholeRaw || "0") + fraction) * 103n)
    .toString()
    .padStart(fraction.length + 3, "0");
  const places = fraction.length + 2;
  return `${cost.startsWith("-") ? "-" : ""}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}
export function defaultScope(
  kind: BrokerQueryKind,
  cardId: string | null = null,
): BrokerQueryScope {
  const today = marketDate();
  return {
    kind,
    startDate: datedQuery(kind) ? `${today.slice(0, 7)}-01` : null,
    endDate: datedQuery(kind) ? today : null,
    stockCode: "",
    currency: "0",
    cardId,
  };
}
