import { brokerPositionsSchema } from "@shared/contracts/broker";
import { brokerHoldingsSchema } from "@shared/contracts/broker-holdings";
import {
  BrokerFailure,
  stringField,
  presentRecords,
  type TradingClient,
  type Row,
  sumPositionValues,
} from "../../../providers/yjb";

export function presentPositions(
  sessionId: string,
  receivedAt: number,
  positions: { rows: Row[]; pages: number },
) {
  const optional = (row: Row, key: string) =>
    row[key] === undefined || row[key] === "" ? null : stringField(row, key);
  const parsed = brokerPositionsSchema.safeParse({
    sessionId,
    receivedAt,
    complete: true,
    pages: positions.pages,
    positions: positions.rows.map((row) => ({
      exchangeCode: stringField(row, "exchange_type"),
      stockAccount: optional(row, "stock_account"),
      currencyCode: typeof row.money_type === "string" && row.money_type ? row.money_type : null,
      stockType: typeof row.stock_type === "string" && row.stock_type ? row.stock_type : null,
      stockCode: stringField(row, "stock_code"),
      stockName: stringField(row, "stock_name"),
      quantity: stringField(row, "current_amount"),
      dayStartQuantity:
        typeof row.hold_amount === "string" && /^\d{1,15}(?:\.0+)?$/.test(row.hold_amount)
          ? String(Number(row.hold_amount))
          : undefined,
      availableQuantity: stringField(row, "enable_amount"),
      costPrice: optional(row, "cost_price"),
      lastPrice: optional(row, "last_price"),
      marketValue: optional(row, "market_value"),
      profit: optional(row, "income_balance"),
    })),
  });
  if (!parsed.success) throw new BrokerFailure("券商持仓字段不符合数据契约。");
  return parsed.data;
}
export async function readHoldings(client: TradingClient, sessionId: string, signal: AbortSignal) {
  const source = await client.positions(signal);
  const summary = await client.positionSummary(signal, source.rows);
  const receivedAt = Date.now();
  const scope = {
    kind: "positions" as const,
    startDate: null,
    endDate: null,
    stockCode: "",
    currency: "0" as const,
    cardId: null,
  };
  const recordPages = [];
  for (let offset = 0; offset < Math.max(1, source.rows.length); offset += 1000) {
    recordPages.push({
      sessionId,
      receivedAt,
      scope,
      ...presentRecords("positions", source.rows.slice(offset, offset + 1000), offset / 1000 + 1),
      nextCursor: null,
      note: null,
    });
  }
  return brokerHoldingsSchema.parse({
    sessionId,
    receivedAt,
    positions: presentPositions(sessionId, receivedAt, source),
    summary: {
      sessionId,
      receivedAt,
      ...summary,
      marketValue: sumPositionValues(source.rows, "market_value"),
    },
    recordPages,
  });
}
