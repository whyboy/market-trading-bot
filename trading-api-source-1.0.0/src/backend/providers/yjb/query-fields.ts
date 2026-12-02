import type { BrokerQueryKind, BrokerRecordColumn } from "@shared/contracts/broker-query";
import { BrokerFailure } from "./tcp/connection";
import { cancelTarget } from "./cancellation";
import { tradeSide } from "./fields";

export type JsonRow = Record<string, unknown>;
type Field = readonly [string, string, string, BrokerRecordColumn["format"]?];
const stock: Field[] = [
  ["stockName", "证券名称", "stock_name"],
  ["stockCode", "证券代码", "stock_code"],
];
const historyOrder: Field[] = [
  ["date", "委托日期", "entrustDate", "date"],
  ["time", "委托时间", "entrustTime", "time"],
  ["stockCode", "证券代码", "stockCode"],
  ["stockName", "证券名称", "stockName"],
  ["side", "类型", "entrustBs"],
  ["status", "状态", "entrustStatus"],
  ["quantity", "委托数量", "entrustAmount", "number"],
  ["filled", "成交数量", "businessAmount", "number"],
  ["price", "委托价格", "entrustPrice", "price"],
  ["averagePrice", "成交均价", "businessPrice", "price"],
  ["amount", "成交金额", "businessBalance", "money"],
  ["entrustNo", "合同编号", "entrustNo"],
  ["market", "交易市场", "exchangeType"],
  ["remark", "说明", "remark"],
];
const trade: Field[] = [
  ["time", "成交时间", "business_time", "time"],
  stock[1]!,
  stock[0]!,
  ["side", "类型", "entrust_bs"],
  ["quantity", "成交数量", "business_amount", "number"],
  ["price", "成交均价", "business_price", "price"],
  ["amount", "成交金额", "business_balance", "money"],
  ["entrustNo", "合同编号", "entrust_no"],
  ["businessNo", "成交编号", "business_no"],
];
const camel = (value: string) =>
  value.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase());
const historical = (fields: Field[]): Field[] =>
  fields.map(([id, label, key, format]) => [id, label, camel(key), format]);
const tax: Field[] = [...stock, ["amount", "税款金额", "dividend_tax", "money"]];
export const recordFields: Record<BrokerQueryKind, Field[]> = {
  positions: [
    ...stock,
    ["marketValue", "市值", "market_value", "money"],
    ["profit", "持仓盈亏", "income_balance", "profit"],
    ["profitRate", "持仓盈亏比例", "profit_ratio", "percent"],
    ["quantity", "持仓数量", "current_amount", "number"],
    ["available", "可用数量", "enable_amount", "number"],
    ["lastPrice", "最新价格", "last_price", "price"],
    ["costPrice", "成本价格", "cost_price", "price"],
    ["buyDate", "建仓日期", "create_date", "date"],
    ["buyTime", "建仓时间", "create_time", "time"],
  ],
  todayOrders: [
    ["time", "委托时间", "entrust_time", "time"],
    stock[1]!,
    stock[0]!,
    ["side", "类型", "entrust_bs"],
    ["status", "状态", "entrust_status"],
    ["quantity", "委托数量", "entrust_amount", "number"],
    ["filled", "成交数量", "business_amount", "number"],
    ["price", "委托价格", "entrust_price", "price"],
    ["averagePrice", "成交均价", "business_price", "price"],
    ["cancelledQuantity", "撤单数量", "withdraw_amount", "number"],
    ["entrustNo", "合同编号", "entrust_no"],
    ["market", "交易市场", "exchange_type"],
  ],
  // 成交日期仍供图表成交标记使用；当日成交列表单独隐藏此列。
  todayTrades: [...trade, ["date", "成交日期", "business_date", "date"]],
  historyOrders: historyOrder,
  historyTrades: [
    ["date", "成交日期", "businessDate", "date"],
    ...historical(trade.filter(([id]) => id !== "businessNo")),
    ["commission", "手续费", "fare0", "money"],
    ["stampTax", "印花税", "fare1", "money"],
    ["transferFee", "其他杂费", "exchangeFare2", "money"],
    ["settlement", "发生金额", "occurBalance", "money"],
    ["market", "交易市场", "exchangeType"],
  ],
  closedPositions: [
    ["stockName", "证券名称", "securityName"],
    ["stockCode", "证券代码", "securityCode"],
    ["profit", "期间盈亏", "periodProfit", "profit"],
    ["profitRate", "期间收益率", "periodProfitRate", "percent"],
    ["holdStart", "持仓起始日", "holdStart", "date"],
    ["holdEnd", "清仓日", "holdEnd", "date"],
    ["holdDays", "持仓天数", "holdDays", "number"],
  ],
  cashFlows: [
    ["date", "业务日期", "init_date", "date"],
    ["business", "业务名称", "business_name"],
    ...stock,
    ["amount", "发生金额", "occur_balance", "money"],
    ["quantity", "发生数量", "occur_amount", "number"],
    ["balance", "资金余额", "post_balance", "money"],
  ],
  taxPending: [...tax, ["date", "最迟扣款日", "last_tax_date", "date"]],
  taxOverdue: [...tax, ["date", "最迟扣款日", "last_tax_date", "date"]],
  taxPaid: [...tax, ["date", "扣款日期", "tax_date", "date"]],
  bankTransfers: [
    ["month", "月份", "yearMonth"],
    ["time", "操作时间", "operateTime"],
    ["direction", "转账类型", "transType"],
    ["amount", "发生金额", "occurBalance", "money"],
    ["status", "状态", "transStatus"],
    ["bank", "银行", "bankName"],
    ["remark", "说明", "errorInfo"],
  ],
};
export function object(value: unknown): JsonRow {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BrokerFailure("券商查询响应格式无效。");
  return value as JsonRow;
}
export function array(value: unknown, limit = 1000): JsonRow[] {
  if (!Array.isArray(value) || value.length > limit)
    throw new BrokerFailure("券商查询列表缺失或超出分页限制。");
  return value.map(object);
}
export function cell(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number")
    throw new BrokerFailure("券商查询字段类型无效。");
  if (
    typeof value === "number" &&
    (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
  )
    throw new BrokerFailure("券商查询数值超出可精确处理范围。");
  const text = String(value).trim();
  if (text.length > 256 || /\p{Cc}/u.test(text))
    throw new BrokerFailure("券商查询字段长度或字符无效。");
  return text || null;
}
export function presentRecords(kind: BrokerQueryKind, source: JsonRow[], page: number) {
  const fields = recordFields[kind];
  return {
    columns: fields.map(([id, label, , format]) => ({
      id,
      label,
      format: format ?? ("text" as const),
    })),
    rows: source
      .filter((row) => kind !== "todayOrders" || visibleTodayOrder(row))
      .map((row, index) => ({
        id: `${page}:${index}`,
        ...(["todayTrades", "historyTrades"].includes(kind)
          ? { tradeSide: tradeSide(cell(row[kind === "todayTrades" ? "entrust_bs" : "entrustBs"])) }
          : {}),
        ...(kind === "todayOrders" ? { cancelTarget: cancelTarget(row) } : {}),
        cells: Object.fromEntries(
          fields.map(([id, , key]) => {
            const value = cell(row[key]);
            if (id === "status" && ["todayOrders", "historyOrders"].includes(kind))
              return [id, labelCode(entrustStatuses, value)];
            if (id === "side") {
              const type = cell(row[kind === "historyOrders" ? "entrustType" : "entrust_type"]);
              return [
                id,
                type === "2" && ["todayOrders", "historyOrders"].includes(kind)
                  ? "撤单"
                  : labelCode({ "1": "买入", "2": "卖出" }, value),
              ];
            }
            if (id === "market")
              return [id, labelCode({ "1": "沪市A股", "2": "深市A股", "9": "北京A股" }, value)];
            return [id, value];
          }),
        ),
      })),
  };
}

// Official EntrustPresenterImpl (j0/h0): omit instruction rows, but retain rejected cancels.
// KeysQuoteItem.LOW_PRICE is the string "9" (废单), not a numeric price here.
function visibleTodayOrder(row: JsonRow) {
  const type = cell(row.entrust_type);
  return type !== "M" && type !== "C" && (type !== "2" || cell(row.entrust_status) === "9");
}

// ni.c / EntrustStatus in the supplied official App.
const entrustStatuses: Record<string, string> = {
  "0": "未报",
  "1": "待报",
  "2": "已报",
  "3": "已报待撤",
  "4": "部成待撤",
  "5": "部撤",
  "6": "已撤",
  "7": "部成",
  "8": "已成",
  "9": "废单",
  A: "未报",
  B: "待报",
  C: "正报",
  D: "撤废",
  E: "部成待改",
  F: "预埋单废单",
  G: "单腿成交",
  H: "待审核",
  J: "复核未通过",
  K: "部成终止",
  M: "wait for Confirming",
  S: "已报待改",
  T: "部成待改",
  U: "已确认待撤",
  V: "已确认",
  W: "待确认",
  X: "预成交",
  Y: "购回待确认",
  Z: "已购回",
};
export function labelCode(labels: Record<string, string>, value: string | null) {
  return value === null ? null : (labels[value] ?? `未知（${value}）`);
}

export function bankTransferRow(
  row: JsonRow,
  month: string,
  fund: string,
  banks: Record<string, string>,
) {
  const internal = String(row.dataType) === "2";
  const direction = cell(row.transType);
  const amount = cell(row.occurBalance);
  const incoming = internal ? cell(row.fundAccountDest) === fund : direction === "01";
  const bank = cell(row.bankNoDest);
  return {
    ...row,
    yearMonth: `${month.slice(0, 4)}-${month.slice(4)}`,
    bankName: bank ? (banks[bank] ?? bank) : null,
    occurBalance:
      amount && /^[+-]?\d+(?:\.\d+)?$/.test(amount)
        ? `${incoming ? "+" : "-"}${amount.replace(/^[+-]/, "")}`
        : amount,
    transType: labelCode(
      { "01": "银行转证券", "02": "证券转银行", "03": "内部资金调拨", "04": "未知" },
      direction,
    ),
    transStatus: labelCode(
      internal
        ? { "0": "未处理", "1": "成功", "2": "失败" }
        : {
            "0": "未报",
            "1": "已报",
            "2": "成功",
            "3": "作废",
            "4": "待撤",
            "5": "撤销",
            "7": "待冲正",
            "8": "已冲正",
            A: "待报",
            P: "正报",
            Q: "已确认",
            x: "待确认",
          },
      cell(internal ? row.dealStatus : row.transStatus),
    ),
  };
}
