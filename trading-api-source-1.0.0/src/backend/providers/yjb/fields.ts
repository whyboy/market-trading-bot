import { BrokerFailure } from "./tcp/connection";
import type { Row, Table } from "./protocol";

export const rows = (tables: Table[]) => tables.flatMap((table) => table.rows);
export function stringField(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new BrokerFailure("券商响应缺少必要字段。");
  return value;
}

/** 来源方向仅在接入侧解释；其他业务操作与缺值不猜测为买卖。 */
export function tradeSide(value: unknown): "buy" | "sell" | null {
  return value === "1" ? "buy" : value === "2" ? "sell" : null;
}

export function cancellationState(value: unknown): "partial" | "full" | null {
  return value === "5" ? "partial" : value === "6" ? "full" : null;
}
