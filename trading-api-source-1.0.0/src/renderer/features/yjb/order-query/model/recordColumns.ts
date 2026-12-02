import { migrateListRowNumber, normalizeListSettings } from "@shared/domain/listSettings";
import { listRowNumberColumn, type ListColumn } from "@shared/domain/listTable";
import type { ColumnPreferences } from "../../../../shared/components/settings/CategorizedColumnSettings";

// 可在尚未登录或查询前编辑；字段身份与券商展示契约一致。
const securityCode = { id: "stockCode", label: "代码" };
const securityName = { id: "stockName", label: "名称" };
export function recordColumnLabel(column: { id: string; label: string }) {
  if (column.id === securityCode.id) return securityCode.label;
  if (column.id === securityName.id) return securityName.label;
  return column.label;
}
export const recordColumns = {
  positions: [
    listRowNumberColumn,
    securityName,
    securityCode,
    { id: "marketValue", label: "市值" },
    { id: "profit", label: "持仓盈亏" },
    { id: "quantity", label: "持仓数量" },
    { id: "available", label: "可用数量" },
    { id: "lastPrice", label: "最新价格" },
    { id: "costPrice", label: "成本价格" },
    { id: "profitTargetPrice", label: "3%收益价格" },
    { id: "buyDate", label: "建仓日期" },
    { id: "buyTime", label: "建仓时间" },
  ],
  todayOrders: [
    listRowNumberColumn,
    { id: "time", label: "委托时间" },
    securityCode,
    securityName,
    { id: "side", label: "类型" },
    { id: "status", label: "状态" },
    { id: "quantity", label: "委托数量" },
    { id: "filled", label: "成交数量" },
    { id: "price", label: "委托价格" },
    { id: "averagePrice", label: "成交均价" },
    { id: "cancelledQuantity", label: "撤单数量" },
    { id: "entrustNo", label: "合同编号" },
    { id: "market", label: "交易市场" },
  ],
  todayTrades: [
    listRowNumberColumn,
    { id: "time", label: "成交时间" },
    securityCode,
    securityName,
    { id: "side", label: "类型" },
    { id: "quantity", label: "成交数量" },
    { id: "price", label: "成交均价" },
    { id: "profitTargetPrice", label: "3%收益价" },
    { id: "amount", label: "成交金额" },
    { id: "entrustNo", label: "合同编号" },
    { id: "businessNo", label: "成交编号" },
  ],
  historyOrders: [
    listRowNumberColumn,
    { id: "date", label: "委托日期" },
    { id: "time", label: "委托时间" },
    securityCode,
    securityName,
    { id: "side", label: "类型" },
    { id: "status", label: "状态" },
    { id: "quantity", label: "委托数量" },
    { id: "filled", label: "成交数量" },
    { id: "price", label: "委托价格" },
    { id: "averagePrice", label: "成交均价" },
    { id: "amount", label: "成交金额" },
    { id: "entrustNo", label: "合同编号" },
    { id: "market", label: "交易市场" },
    { id: "remark", label: "说明" },
  ],
  historyTrades: [
    listRowNumberColumn,
    { id: "date", label: "成交日期" },
    { id: "time", label: "成交时间" },
    securityCode,
    securityName,
    { id: "side", label: "类型" },
    { id: "quantity", label: "成交数量" },
    { id: "price", label: "成交均价" },
    { id: "profitTargetPrice", label: "3%收益价" },
    { id: "amount", label: "成交金额" },
    { id: "entrustNo", label: "合同编号" },
    { id: "commission", label: "手续费" },
    { id: "stampTax", label: "印花税" },
    { id: "transferFee", label: "其他杂费" },
    { id: "settlement", label: "发生金额" },
    { id: "market", label: "交易市场" },
  ],
  closedPositions: [
    listRowNumberColumn,
    securityName,
    securityCode,
    { id: "profit", label: "期间盈亏" },
    { id: "profitRate", label: "期间收益率" },
    { id: "holdStart", label: "持仓起始日" },
    { id: "holdEnd", label: "清仓日" },
    { id: "holdDays", label: "持仓天数" },
  ],
  cashFlows: [
    listRowNumberColumn,
    { id: "date", label: "业务日期" },
    { id: "business", label: "业务名称" },
    securityName,
    securityCode,
    { id: "amount", label: "发生金额" },
    { id: "quantity", label: "发生数量" },
    { id: "balance", label: "资金余额" },
  ],
  taxPending: [
    listRowNumberColumn,
    securityName,
    securityCode,
    { id: "amount", label: "税款金额" },
    { id: "date", label: "最迟扣款日" },
  ],
  taxOverdue: [
    listRowNumberColumn,
    securityName,
    securityCode,
    { id: "amount", label: "税款金额" },
    { id: "date", label: "最迟扣款日" },
  ],
  taxPaid: [
    listRowNumberColumn,
    securityName,
    securityCode,
    { id: "amount", label: "税款金额" },
    { id: "date", label: "扣款日期" },
  ],
  bankTransfers: [
    listRowNumberColumn,
    { id: "month", label: "月份" },
    { id: "time", label: "操作时间" },
    { id: "direction", label: "转账类型" },
    { id: "amount", label: "发生金额" },
    { id: "status", label: "状态" },
    { id: "bank", label: "银行" },
    { id: "remark", label: "说明" },
  ],
  cancelOrders: [
    listRowNumberColumn,
    { id: "quickActions", label: "快速操作" },
    { id: "time", label: "委托时间" },
    securityCode,
    securityName,
    { id: "side", label: "类型" },
    { id: "status", label: "状态" },
    { id: "quantity", label: "委托数量" },
    { id: "filled", label: "成交数量" },
    { id: "price", label: "委托价格" },
    { id: "averagePrice", label: "成交均价" },
    { id: "cancelledQuantity", label: "撤单数量" },
    { id: "entrustNo", label: "合同编号" },
    { id: "market", label: "交易市场" },
  ],
} satisfies Record<string, ListColumn[]>;
export type RecordPage = keyof typeof recordColumns;
export const compactCancelColumns = [
  listRowNumberColumn.id,
  "quickActions",
  "stockName",
  "side",
  "status",
  "quantity",
  "price",
].map((id) => recordColumns.cancelOrders.find((column) => column.id === id)!);
export function normalizeRecordColumns(
  value: unknown,
  columns: readonly ListColumn[],
): ColumnPreferences<string> {
  if (
    columns.some((column) => column.id === "quickActions") &&
    value &&
    typeof value === "object"
  ) {
    const source = value as Partial<ColumnPreferences<string>>;
    const migrate = (ids: unknown) =>
      Array.isArray(ids)
        ? [
            ...new Set(
              ids.map((id) =>
                id === "cancelAction" || id === "reenterAction" ? "quickActions" : id,
              ),
            ),
          ]
        : ids;
    value = {
      ...source,
      columnOrder: migrate(source.columnOrder),
      visibleColumns: migrate(source.visibleColumns),
    };
  }
  const { columnOrder, visibleColumns } = normalizeListSettings(
    migrateListRowNumber(value),
    columns,
  );
  return { columnOrder, visibleColumns };
}
export function normalizeRecordPages(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(recordColumns).map(([page, columns]) => {
      let preferences = value[page];
      if (page === "positions") {
        preferences = migrateRecordColumn(preferences, "buyDate");
        preferences = migrateRecordColumn(preferences, "buyTime", "buyDate");
      }
      if (page === "todayTrades" || page === "historyTrades")
        preferences = migrateRecordColumn(preferences, "profitTargetPrice", "price");
      if (page === "historyOrders") preferences = migrateHistoryOrdersColumns(preferences);
      return [page, normalizeRecordColumns(preferences, columns)];
    }),
  ) as Record<RecordPage, ColumnPreferences<string>>;
}

export function normalizeCompactCancelColumns(value?: unknown) {
  const defaults = {
    columnOrder: compactCancelColumns.map((column) => column.id),
    visibleColumns: compactCancelColumns.map((column) => column.id),
  };
  return normalizeRecordColumns(value ?? defaults, recordColumns.cancelOrders);
}

/** 旧布局首次补入新列；已配置过该列后继续尊重用户的排序和显隐。 */
function insertColumnPreference(ids: unknown, columnId: string, afterColumnId?: string): unknown {
  if (!Array.isArray(ids) || !ids.length) return ids;
  const next = ids.filter((id) => id !== columnId);
  const index = afterColumnId ? next.indexOf(afterColumnId) : -1;
  next.splice(index < 0 ? next.length : index + 1, 0, columnId);
  return next;
}

function migrateRecordColumn(value: unknown, columnId: string, afterColumnId?: string) {
  if (!value || typeof value !== "object") return value;
  const source = value as Partial<ColumnPreferences<string>>;
  if (Array.isArray(source.columnOrder) && source.columnOrder.includes(columnId)) return value;
  return {
    ...source,
    columnOrder: insertColumnPreference(source.columnOrder, columnId, afterColumnId),
    visibleColumns: insertColumnPreference(source.visibleColumns, columnId, afterColumnId),
  };
}

function migrateHistoryOrdersColumns(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const source = value as Partial<ColumnPreferences<string>>;
  const hasOrder = Array.isArray(source.columnOrder);
  const addAmount = !hasOrder || !source.columnOrder!.includes("amount");
  const addRemark = !hasOrder || !source.columnOrder!.includes("remark");
  if (!addAmount && !addRemark) return value;
  let columnOrder: unknown = source.columnOrder;
  let visibleColumns: unknown = source.visibleColumns;
  if (addAmount) {
    columnOrder = insertColumnPreference(columnOrder, "amount", "averagePrice");
    visibleColumns = insertColumnPreference(visibleColumns, "amount", "averagePrice");
  }
  if (addRemark) {
    columnOrder = insertColumnPreference(columnOrder, "remark");
    visibleColumns = insertColumnPreference(visibleColumns, "remark");
  }
  return { ...source, columnOrder, visibleColumns };
}
