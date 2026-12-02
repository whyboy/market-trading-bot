import type { BrokerQueryKeysListener } from "../../../../shared/query/useBrokerRefresh";
import { formatRecord } from "../../../../shared/components/broker/format";
import { listRowNumberColumn } from "@shared/domain/listTable";
import type { ColumnPreferences } from "../../../../shared/components/settings/CategorizedColumnSettings";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  brokerQueryScopeSchema,
  type BrokerQueryKind,
  type BrokerQueryScope,
} from "@shared/contracts/broker-query";
import { ListFrame } from "../../../../shared/components/table/ListFrame";
import { TableToolbar } from "../../../../shared/components/table/TableToolbar";
import { ListTable } from "../../../../shared/components/table/ListTable";
import tableStyles from "../../../../shared/components/table/ListTable.module.css";
import { defaultScope, datedQuery, profitTargetPrice, type QueryDateCache } from "../model/records";
import { recordColumnLabel, recordColumns } from "../model/recordColumns";
import { useBrokerRecords } from "../data/queries";
import { useSelectedStock } from "../../../../shared/context/StockSelectionContext";
import { QueryRange } from "./QueryRange";
import { ProfitValue, profitColor } from "../../../../shared/components/broker/ProfitValue";
import { defaultRecordColumnWidth, type QueryColumnLayout } from "../model/columns";
import styles from "./OrderQuery.module.css";

function orderTextClass(
  kind: BrokerQueryKind,
  column: string,
  cells: Record<string, string | null>,
) {
  if (!["todayOrders", "todayTrades", "historyOrders", "historyTrades"].includes(kind)) return;
  if (column === "side") {
    if (cells.side === "买入") return styles.orderBuy;
    if (cells.side === "卖出") return styles.orderSell;
  }
  if (cells.side === "撤单" || ["已撤", "部撤"].includes(cells.status ?? ""))
    return styles.orderCancelled;
  const value = cells[column];
  if (column === "status" && value) {
    if (value.includes("待撤")) return styles.orderCancelling;
  }
}

export function RecordList({
  onQueryKeysChange,
  columnLayout,
  columnPreferences,
  dateCache,
  sessionId,
  kind,
  scalePercent,
  visible,
  cardId = null,
  activeLinkGroup: _activeLinkGroup = 0,
  sourceId: _sourceId = "order-query",
  filterPrefix,
  onStrategyAdded: _onStrategyAdded,
}: {
  onQueryKeysChange?: BrokerQueryKeysListener;
  columnLayout?: QueryColumnLayout;
  columnPreferences?: ColumnPreferences<string>;
  dateCache?: QueryDateCache;
  sessionId: string;
  kind: BrokerQueryKind;
  scalePercent: number;
  visible: boolean;
  cardId?: string | null;
  activeLinkGroup?: number;
  sourceId?: string;
  filterPrefix?: ReactNode;
  onStrategyAdded?: () => void;
}) {
  const [applied, setApplied] = useState(() => ({
    ...defaultScope(kind),
    ...dateCache?.get(kind),
  }));
  const scope = useMemo(() => ({ ...applied, cardId }), [applied, cardId]);
  const [draft, setDraft] = useState(applied);
  const [error, setError] = useState<string | null>(null);
  const query = useBrokerRecords(sessionId, scope);
  useEffect(() => {
    if (scope.kind === "bankTransfers" && !scope.cardId) {
      onQueryKeysChange?.([]);
      return;
    }
    onQueryKeysChange?.([
      scope.kind === "positions"
        ? ["broker-holdings", sessionId]
        : ["broker-records", sessionId, scope],
    ]);
  }, [sessionId, scope, onQueryKeysChange]);
  const first = query.data?.pages[0],
    last = query.data?.pages.at(-1);
  const columns = useMemo(() => {
    const items = (first?.columns ?? []).filter(
      (column) =>
        (kind !== "positions" || column.id !== "profitRate") &&
        (kind !== "todayTrades" || column.id !== "date"),
    );
    const isTrade = kind === "todayTrades" || kind === "historyTrades";
    const baseIndex = items.findIndex((column) => column.id === (isTrade ? "price" : "costPrice"));
    if ((kind === "positions" || isTrade) && baseIndex >= 0)
      items.splice(baseIndex + 1, 0, {
        id: "profitTargetPrice",
        label: isTrade ? "3%收益价" : "3%收益价格",
        format: "price",
      });
    return items.map((column) => ({
      ...column,
      label:
        column.id === "side"
          ? "类型"
          : column.label === "备注"
            ? "状态"
            : kind === "historyTrades" && column.id === "transferFee"
              ? "其他杂费"
              : recordColumnLabel(column),
      numeric: !["text", "date", "time"].includes(column.format),
    }));
  }, [first, kind]);
  const tableColumns = useMemo(
    () => (first ? [listRowNumberColumn, ...columns] : recordColumns[kind]),
    [first, columns, kind],
  );
  const columnIds = tableColumns.map((column) => column.id);
  const rows = useMemo(
    () =>
      query.data?.pages.flatMap((page) => page.rows.map((row) => ({ ...row, code: row.id }))) ?? [],
    [query.data],
  );
  const { selectStock } = useSelectedStock();
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const selection = useMemo(
    () => ({
      code: selectedCode,
      select: (row: (typeof rows)[number]) => {
        setSelectedCode(row.code);
        const code = row.cells.stockCode;
        if (code && /^\d{6}$/.test(code)) {
          selectStock({ code, name: row.cells.stockName || code });
        }
      },
    }),
    [selectedCode, selectStock],
  );
  const change = (patch: Partial<BrokerQueryScope>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    const parsed = brokerQueryScopeSchema.safeParse(next);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "查询条件无效。");
      return;
    }
    setError(null);
    setSelectedCode(null);
    setApplied(parsed.data);
    if (datedQuery(kind))
      dateCache?.set(kind, { startDate: parsed.data.startDate, endDate: parsed.data.endDate });
  };
  return (
    <>
      <ListFrame
        label="券商查询记录"
        className={styles.records}
        scalePercent={scalePercent}
        busy={query.isFetching}
        errors={[
          error,
          query.error?.message,
          ["cashFlows", "closedPositions", "bankTransfers"].includes(kind) ? null : last?.note,
        ]}
        toolbar={
          datedQuery(kind) || kind === "cashFlows" ? (
            <TableToolbar
              className={`${styles.recordFilters} ${kind === "bankTransfers" ? styles.bankFilters : ""}`}
            >
              {filterPrefix}
              {datedQuery(kind) && <QueryRange scope={draft} onChange={change} />}
            </TableToolbar>
          ) : null
        }
        footer={null}
      >
        <ListTable
          styles={tableStyles}
          columns={tableColumns}
          columnOrder={columnPreferences?.columnOrder ?? columnIds}
          visibleColumns={columnPreferences?.visibleColumns ?? columnIds}
          rows={rows}
          resolveStockCode={(row) => row.cells.stockCode ?? undefined}
          titles={[]}
          nameColumnId="stockName"
          defaultColumnWidth={defaultRecordColumnWidth}
          resolveColumnLabel={(column) => column.label}
          resolveHeaderLines={(_column, label) => [label]}
          formatCell={(column, row) => {
            const definition = columns.find((item) => item.id === column.id)!;
            const value =
              column.id === "profitTargetPrice"
                ? profitTargetPrice(kind === "positions" ? row.cells.costPrice : row.cells.price)
                : row.cells[column.id];
            if (kind === "positions" && column.id === "profit")
              return <ProfitValue value={value} rate={row.cells.profitRate} />;
            const formatted = formatRecord(value, definition.format);
            const displayValue =
              kind === "historyOrders" && definition.format === "number"
                ? formatted.replace(/^([+-]?\d+)\.0+$/, "$1").replace(/^-0$/, "0")
                : formatted;
            return (
              <span
                className={[
                  column.id === "stockName"
                    ? styles.stockName
                    : column.id === "stockCode"
                      ? tableStyles.sectorCode
                      : ["profit", "percent"].includes(definition.format) && value
                        ? profitColor(value)
                        : undefined,
                  orderTextClass(kind, column.id, row.cells),
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {displayValue}
              </span>
            );
          }}
          isChildRow={() => false}
          selection={selection}
          {...columnLayout}
          scalePercent={scalePercent}
          viewportEnabled={visible}
          windowed
          total={rows.length}
          totalKnown={!query.hasNextPage}
          pendingWindow={query.isFetching}
          windowError={!!query.error}
          onEndReached={
            query.hasNextPage && !query.error
              ? () => {
                  if (!query.isFetching) void query.fetchNextPage?.({ cancelRefetch: false });
                }
              : undefined
          }
          scrollResetKey={JSON.stringify(scope)}
          fixedRowHeight
          emptyText={first ? "-" : undefined}
        />
      </ListFrame>
    </>
  );
}
