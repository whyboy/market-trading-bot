import { marketClock } from "@shared/domain/marketClock";
import { marketDate, isTradingSession } from "@shared/domain/tradingTime";
import type { BrokerPositionSummary } from "@shared/contracts/broker-query";
import { BrokerFailure, BrokerSessionExpired, type BrokerTransport } from "./tcp/connection";
import { rows } from "./fields";
import { array, cell, object, type JsonRow } from "./query-fields";
import { YongjinbaoQueryService } from "./query-service";
import type { Row } from "./protocol";

// Fixed decimal arithmetic: prices/amounts have at most 12 places; products retain all 24.
const unit = 10n ** 12n;
function value(input: unknown) {
  const text = cell(input);
  if (!text || !/^-?\d{1,24}(?:\.\d{1,12})?$/.test(text))
    throw new BrokerFailure("盈亏计算缺少有效金额或数量。");
  const [whole, fraction = ""] = text.replace(/^-/, "").split(".");
  return BigInt(whole! + fraction.padEnd(12, "0")) * (text.startsWith("-") ? -1n : 1n);
}
function fixed(number: bigint, scale: bigint, places = 2) {
  const factor = 10n ** BigInt(places),
    absolute = number < 0n ? -number : number;
  const rounded = (absolute * factor + scale / 2n) / scale;
  const digits = rounded.toString().padStart(places + 1, "0");
  return `${number < 0n && rounded ? "-" : ""}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}
function sum(values: string[]) {
  return fixed(
    values.reduce((total, current) => total + value(current), 0n),
    unit,
  );
}
export function dailyPositionProfit(
  position: JsonRow,
  reference: JsonRow,
  compatible: boolean,
): string {
  const source = compatible ? reference : position;
  // jm.g0.z: asset_price * current_amount + real_sell_balance - dr_price * hold_amount - real_buy_balance.
  return fixed(
    value(source.asset_price) * value(source.current_amount) +
      value(source.real_sell_balance) * unit -
      value(compatible ? source.dr_price : reference.drPrice) * value(source.hold_amount) -
      value(source.real_buy_balance) * unit,
    unit * unit,
  );
}
export function sumPositionValues(positions: Row[], field: string): string | null {
  try {
    if (positions.some((row) => !["0", "1", "2"].includes(String(row.money_type)))) return null;
    return sum(
      positions.filter((row) => row.money_type === "0").map((row) => cell(row[field]) ?? ""),
    );
  } catch {
    return null;
  }
}
/** Per authenticated client: cache only stable reference inputs, never live balances. */
export class PositionReferences {
  private boundary = "";
  private clock?: Row;
  private prices = new Map<string, JsonRow>();
  private priceDate = "";
  async date(connection: BrokerTransport, auth: Record<string, string>, signal: AbortSignal) {
    const now = marketClock.now();
    const boundary = `${marketDate(now)}:${isTradingSession(now)}`;
    if (boundary !== this.boundary) {
      this.boundary = boundary;
      this.clock = undefined;
      this.prices.clear();
    }
    if (this.clock) return this.clock;
    const clock = rows(await connection.request("systemTime", { ...auth }, signal));
    if (
      clock.length !== 1 ||
      !/^\d{8}$/.test(String(clock[0]!.curr_date)) ||
      !/^\d{8}$/.test(String(clock[0]!.init_date))
    )
      throw new BrokerFailure("柜台账务日期无效，今日盈亏未汇总。");
    const current = clock[0]!;
    const date = `${current.curr_date}:${current.init_date}`;
    if (date !== this.priceDate) {
      this.prices.clear();
      this.priceDate = date;
    }
    if (
      current.curr_date === current.init_date &&
      current.curr_date === marketDate().replaceAll("-", "")
    )
      this.clock = current;
    return current;
  }
  async getPrices(pairs: string[], services: YongjinbaoQueryService, signal: AbortSignal) {
    const missing = pairs.filter((pair) => !this.prices.has(pair));
    if (missing.length) {
      const result = array(
        await services.request(
          "historyPrice",
          { exch_stock: missing.join(","), trd_date: "" },
          signal,
        ),
      );
      const additions = new Map<string, JsonRow>();
      for (const row of result) {
        const key = `${cell(row.exchangeType)}|${cell(row.stockCode)}`;
        if (additions.has(key)) throw new BrokerFailure("今日盈亏参考价返回重复证券。");
        value(row.drPrice);
        additions.set(key, row);
      }
      if (missing.some((key) => !additions.has(key)))
        throw new BrokerFailure("今日盈亏参考价未返回完整持仓。");
      // Bound the per-day cache to securities in this account's current snapshot.
      for (const key of this.prices.keys()) if (!pairs.includes(key)) this.prices.delete(key);
      for (const key of missing) this.prices.set(key, additions.get(key)!);
    }
    return this.prices;
  }
}
export async function positionSummary(
  connection: BrokerTransport,
  auth: Record<string, string>,
  services: YongjinbaoQueryService,
  positions: Row[],
  signal: AbortSignal,
  references = new PositionReferences(),
): Promise<Omit<BrokerPositionSummary, "sessionId" | "receivedAt">> {
  if (positions.some((row) => !["0", "1", "2"].includes(String(row.money_type))))
    throw new BrokerFailure("持仓缺少有效币种，无法汇总人民币盈亏。");
  const selected = positions.filter((row) => row.money_type === "0");
  let holdingProfit: string | null = null,
    todayProfit: string | null = null;
  const notes: string[] = [];
  try {
    holdingProfit = sum(selected.map((row) => cell(row.income_balance) ?? ""));
  } catch {
    notes.push("持仓盈亏字段不完整");
  }
  try {
    if (!selected.length) todayProfit = "0.00";
    else {
      if (selected.some((row) => !["1", "2", "9"].includes(String(row.exchange_type))))
        throw new BrokerFailure("当前存在未支持的市场，今日盈亏未汇总。");
      const clock = await references.date(connection, auth, signal);
      let compatible: JsonRow | null = null;
      if (clock.curr_date !== clock.init_date) {
        const result = object(
          await services.request("holdProfitLoss", { money_type: "0" }, signal),
        );
        if (String(result.available_flag) === "0") compatible = result;
        else if (String(result.available_flag) !== "1")
          throw new BrokerFailure("今日盈亏服务缺少有效标志。");
      }
      if (compatible) {
        const references = array(compatible.data, 10000),
          indexed = new Map<string, JsonRow>();
        for (const row of references) {
          const key = cell(row.position_str);
          if (!key || indexed.has(key)) throw new BrokerFailure("今日盈亏持仓定位重复或缺失。");
          indexed.set(key, row);
        }
        todayProfit = sum(
          selected.map((row) => {
            const reference = indexed.get(cell(row.position_str) ?? "");
            if (!reference) throw new BrokerFailure("今日盈亏服务未返回完整持仓。");
            return dailyPositionProfit(row, reference, true);
          }),
        );
      } else {
        const pairs = [
          ...new Set(
            selected.map((row) => {
              if (!/^\d{6}$/.test(String(row.stock_code)))
                throw new BrokerFailure("持仓证券代码无效。");
              return `${row.exchange_type}|${row.stock_code}`;
            }),
          ),
        ];
        if (pairs.length > 1000)
          throw new BrokerFailure("持仓超过参考价单次查询范围，今日盈亏未汇总。");
        const indexed = await references.getPrices(pairs, services, signal);
        todayProfit = sum(
          selected.map((row) => {
            const reference = indexed.get(`${row.exchange_type}|${row.stock_code}`);
            if (!reference) throw new BrokerFailure("今日盈亏参考价未返回完整持仓。");
            if (
              (row.exchange_type === "1" && row.stock_code === "888880") ||
              (row.exchange_type === "2" && row.stock_code === "131990") ||
              (row.stock_type === "Z" && row.sub_stock_type === "Z1")
            )
              throw new BrokerFailure("持仓包含官方不计算今日盈亏的品种。");
            return dailyPositionProfit(row, reference, false);
          }),
        );
      }
    }
  } catch (error) {
    if (error instanceof BrokerSessionExpired) throw error;
    signal.throwIfAborted();
    notes.push(error instanceof BrokerFailure ? error.message : "今日盈亏计算失败");
  }
  return {
    currency: "CNY",
    holdingProfit,
    todayProfit,
    note: notes.length ? notes.join("；") : null,
  };
}
