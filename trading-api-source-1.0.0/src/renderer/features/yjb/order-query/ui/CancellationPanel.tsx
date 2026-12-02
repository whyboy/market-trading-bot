import type { BrokerQueryKeysListener } from "../../../../shared/query/useBrokerRefresh";
import { formatRecord } from "../../../../shared/components/broker/format";
import { listRowNumberColumn } from "@shared/domain/listTable";
import { recordColumnLabel, compactCancelColumns, recordColumns } from "../model/recordColumns";
import type { ColumnPreferences } from "../../../../shared/components/settings/CategorizedColumnSettings";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BrokerCancelTarget } from "@shared/contracts/broker-trading";
import { ListFrame } from "../../../../shared/components/table/ListFrame";
import { TableToolbar, ToolbarLabel } from "../../../../shared/components/table/TableToolbar";
import { ListTable } from "../../../../shared/components/table/ListTable";
import tableStyles from "../../../../shared/components/table/ListTable.module.css";
import { useSelectedStock } from "../../../../shared/context/StockSelectionContext";
import { useBrokerRecords } from "../data/queries";
import { useCancelOrders } from "../data/useCancelOrders";
import { defaultScope } from "../model/records";
import { defaultRecordColumnWidth, type QueryColumnLayout } from "../model/columns";
import { CancelOrderDialog } from "./CancelOrderDialog";
import { OrderLabel } from "./OrderLabel";
import styles from "./OrderQuery.module.css";

function rowActionKey(actionId: "cancelAction" | "reenterAction", target: BrokerCancelTarget) {
  return `${actionId}:${target.exchangeCode}:${target.stockAccount}:${target.entrustDate}:${target.entrustNo}`;
}

export function CancellationPanel({
  onQueryKeysChange,
  columnLayout,
  columnPreferences,
  headerGap,
  sessionId,
  scalePercent,
  visible,
  activeLinkGroup: _activeLinkGroup,
  sourceId: _sourceId,
  skipConfirmation = false,
  compact = false,
  onReenter,
}: {
  onQueryKeysChange?: BrokerQueryKeysListener;
  columnLayout?: QueryColumnLayout;
  columnPreferences?: ColumnPreferences<string>;
  headerGap?: number;
  sessionId: string;
  scalePercent: number;
  visible: boolean;
  activeLinkGroup: number;
  sourceId: string;
  skipConfirmation?: boolean;
  compact?: boolean;
  onReenter?: (target: BrokerCancelTarget) => void;
}) {
  const [intent, setIntent] = useState<{
    title: string;
    targets: BrokerCancelTarget[];
    anchor?: DOMRectReadOnly;
    actionKey: string;
    batch?: "buy" | "sell" | "all";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const running = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scope = useMemo(() => defaultScope("todayOrders"), []);
  const query = useBrokerRecords(sessionId, scope);
  useEffect(() => {
    onQueryKeysChange?.([["broker-records", sessionId, scope]]);
  }, [sessionId, scope, onQueryKeysChange]);
  const cancellation = useCancelOrders(sessionId, skipConfirmation);
  const first = query.data?.pages[0];
  const columns = useMemo(() => {
    const source = first?.columns ?? [];
    const items = [...source];
    items.unshift({ id: "quickActions", label: "快速操作", format: "text" });
    return items.map((column) => ({
      ...column,
      label:
        column.id === "side"
          ? "类型"
          : column.label === "备注"
            ? "状态"
            : recordColumnLabel(column),
      numeric: !["text", "date", "time"].includes(column.format),
    }));
  }, [first]);
  const tableColumns = useMemo(
    () => (first ? [listRowNumberColumn, ...columns] : recordColumns.cancelOrders),
    [first, columns],
  );
  const columnIds = (compact ? compactCancelColumns : tableColumns).map((column) => column.id);
  const { rows, targets } = useMemo(() => {
    const targets: Record<"buy" | "sell" | "all", BrokerCancelTarget[]> = {
      buy: [],
      sell: [],
      all: [],
    };
    const rows =
      query.data?.pages.flatMap((page) =>
        page.rows.flatMap((row) => {
          const target = row.cancelTarget;
          if (!target) return [];
          targets[target.side].push(target);
          targets.all.push(target);
          return [{ ...row, code: row.id, cancelTarget: target, single: [target] }];
        }),
      ) ?? [];
    return { rows, targets };
  }, [query.data]);
  const { selectStock } = useSelectedStock();
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const selection = useMemo(
    () => ({
      code: selectedCode,
      select: (row: (typeof rows)[number]) => {
        setSelectedCode(row.code);
        const target = row.cancelTarget;
        if (target) selectStock({ code: target.stockCode, name: target.stockName || target.stockCode });
      },
    }),
    [selectedCode, selectStock],
  );
  const publishStock = (stock: { code: string; name: string }, tradeSide: "buy" | "sell") => {
    selectStock({ ...stock, tradeSide });
  };
  const linkError: string | null = null;
  const blocked = busy || cancellation.locked || !!query.error;
  const refreshing = query.isFetching || query.isPaused;
  const disabled = blocked || query.isPaused || (query.isFetching && (!skipConfirmation || !first));
  const activeKey = submittingKey ?? intent?.actionKey ?? null;
  const unresolved = cancellation.results.filter((result) => result.outcome !== "accepted");
  const unknown = unresolved.some((result) => result.outcome === "unknown");
  const execute = async (
    chosen: BrokerCancelTarget[],
    reenter: boolean,
    actionKey: string,
    batch = false,
  ) => {
    if (running.current || cancellation.locked) return;
    running.current = true;
    setBusy(true);
    setSubmittingKey(actionKey);
    setMessage(null);
    try {
      const results = await (batch
        ? cancellation.submit(chosen, true)
        : cancellation.submit(chosen));
      if (!reenter || !mounted.current) return;
      const target = chosen[0];
      if (results?.length !== 1 || results[0].outcome !== "accepted") return;
      const confirmed = await cancellation.confirmCancelled(target);
      if (!mounted.current) return;
      if (!confirmed) {
        setMessage("撤单已提交，尚未确认最终撤销状态，请核对当日委托后重下。");
        return;
      }
      onReenter?.(target);
      publishStock(
        { code: target.stockCode, name: target.stockName || target.stockCode },
        target.side,
      );
    } catch (error) {
      if (mounted.current)
        setMessage(error instanceof Error ? error.message : "撤单状态确认失败，请核对当日委托。");
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setSubmittingKey(null);
        setIntent(null);
      }
    }
  };
  const preview = (
    title: string,
    chosen: BrokerCancelTarget[],
    anchor: HTMLElement | null,
    actionKey: string,
    reenter = false,
    batch?: "buy" | "sell" | "all",
  ) => {
    if (disabled || running.current || !chosen.length) return;
    if (skipConfirmation) {
      void execute(chosen, reenter, actionKey, !!batch);
      return;
    }
    setIntent({
      title,
      batch,
      targets: chosen,
      anchor: anchor?.getBoundingClientRect(),
      actionKey,
    });
  };
  return (
    <div
      className={`${styles.root} ${styles.cancelPanel}`}
      style={{ "--query-scale": scalePercent / 100 } as CSSProperties}
    >
      <ListFrame
        label="极速撤单"
        className={`${styles.records} ${styles.cancelRecords}`}
        scalePercent={scalePercent}
        busy={query.isFetching}
        errors={[
          query.error?.message,
          linkError,
          message,
          ...unresolved.map(
            (result) =>
              `${result.target.stockCode} · 委托号 ${result.target.entrustNo} · ${result.outcome === "rejected" ? "撤单失败" : "撤单结果未知"}：${result.message}`,
          ),
          cancellation.stopped && !cancellation.pending ? "后续委托尚未发送。" : null,
        ]}
        toolbar={
          unknown ? (
            <TableToolbar className={styles.recordFilters}>
              <button
                type="button"
                className={tableStyles.button}
                disabled={cancellation.pending}
                aria-disabled={cancellation.pending || refreshing}
                onClick={() => {
                  if (!cancellation.pending && !refreshing) cancellation.acknowledge();
                }}
              >
                <ToolbarLabel>已核对委托，解除提示</ToolbarLabel>
              </button>
            </TableToolbar>
          ) : null
        }
        footer={
          <div className={styles.cancelFooter} role="group" aria-label="批量撤单">
            <div className={styles.cancelBar}>
              {(
                [
                  ["撤买", "buy"],
                  ["撤卖", "sell"],
                  ["全部撤单", "all"],
                ] as const
              ).map(([title, side]) => {
                const chosen = targets[side];
                const actionKey = `batch:${title}`;
                return (
                  <button
                    key={title}
                    type="button"
                    className={
                      title === "全部撤单" ? styles.batchButtonPrimary : styles.batchButton
                    }
                    data-active={activeKey === actionKey ? "true" : undefined}
                    data-side={side}
                    disabled={
                      !!query.error ||
                      (cancellation.locked && !cancellation.pending) ||
                      !chosen.length
                    }
                    aria-disabled={disabled || !chosen.length}
                    onClick={(event) =>
                      preview(title, chosen, event.currentTarget, actionKey, false, side)
                    }
                  >
                    <OrderLabel
                      scalePercent={scalePercent}
                      visible={visible}
                      decorated={false}
                      centerInk
                      alignmentText="撤买撤卖"
                    >
                      {title}
                    </OrderLabel>
                  </button>
                );
              })}
            </div>
          </div>
        }
      >
        <ListTable
          styles={tableStyles}
          headerDivider={compact && !unknown}
          columns={tableColumns}
          columnOrder={columnPreferences?.columnOrder ?? columnIds}
          visibleColumns={columnPreferences?.visibleColumns ?? columnIds}
          headerGap={headerGap}
          rows={rows}
          resolveStockCode={(row) => row.cells.stockCode ?? undefined}
          titles={[]}
          nameColumnId="stockName"
          defaultColumnWidth={defaultRecordColumnWidth}
          resolveColumnLabel={(column) => column.label}
          resolveHeaderLines={(_column, label) => [label]}
          formatCell={(column, row) => {
            const target = row.cancelTarget;
            if (column.id === "quickActions") {
              return (
                <div className={`${styles.cancelCell} ${styles.quickActions}`}>
                  {([false, true] as const).map((isReenter) => {
                    const actionKey = rowActionKey(
                      isReenter ? "reenterAction" : "cancelAction",
                      target,
                    );
                    return (
                      <button
                        key={actionKey}
                        type="button"
                        className={styles.rowAction}
                        data-action={isReenter ? "reenter" : "cancel"}
                        data-active={activeKey === actionKey ? "true" : undefined}
                        disabled={!!query.error || (cancellation.locked && !cancellation.pending)}
                        aria-disabled={disabled}
                        onClick={(event) => {
                          event.stopPropagation();
                          preview(
                            isReenter
                              ? "撤单重下"
                              : target.side === "buy"
                                ? "撤买入单"
                                : "撤卖出单",
                            row.single,
                            event.currentTarget,
                            actionKey,
                            isReenter,
                          );
                        }}
                      >
                        <OrderLabel scalePercent={scalePercent} visible={visible}>
                          {isReenter ? "撤后追" : "撤单"}
                        </OrderLabel>
                      </button>
                    );
                  })}
                </div>
              );
            }
            const definition = columns.find((item) => item.id === column.id)!;
            return (
              <div className={styles.cancelCell}>
                <span
                  className={
                    column.id === "side"
                      ? target.side === "buy"
                        ? styles.orderBuy
                        : styles.orderSell
                      : column.id === "stockName"
                        ? styles.stockName
                        : column.id === "stockCode"
                          ? tableStyles.sectorCode
                          : undefined
                  }
                >
                  <OrderLabel scalePercent={scalePercent} visible={visible} decorated={false}>
                    {column.id === "side"
                      ? target.side === "buy"
                        ? "买入"
                        : "卖出"
                      : formatRecord(row.cells[column.id], definition.format)}
                  </OrderLabel>
                </span>
              </div>
            );
          }}
          isChildRow={() => false}
          selection={selection}
          {...columnLayout}
          scalePercent={scalePercent}
          viewportEnabled={visible}
          scrollResetKey={sessionId}
          completeRows
          fixedRowHeight
          emptyText={first ? "-" : undefined}
        />
      </ListFrame>
      {intent && (
        <CancelOrderDialog
          title={intent.title}
          batch={intent.batch}
          targets={intent.targets}
          anchor={intent.anchor}
          pending={busy || cancellation.pending}
          onClose={() => {
            if (!running.current) setIntent(null);
          }}
          onReenter={
            !intent.batch && intent.targets.length === 1
              ? async () => {
                  await execute(intent.targets, true, intent.actionKey);
                }
              : undefined
          }
          onConfirm={async () => {
            await execute(intent.targets, false, intent.actionKey, !!intent.batch);
          }}
        />
      )}
    </div>
  );
}
