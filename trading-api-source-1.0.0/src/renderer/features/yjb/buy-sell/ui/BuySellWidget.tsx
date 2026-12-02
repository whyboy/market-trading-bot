import { brokerService } from "../../../../shared/services/broker";
import { playTradeFillSounds } from "../../../../shared/sounds/tradeSoundPlayer";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BrokerSubmitOrder } from "@shared/contracts/broker-trading";
import { readComponentLink } from "@shared/domain/componentLink";
import type { WidgetProps } from "../../../../shared/components/types";
import { useSettingsDialogActions } from "../../../../shared/components/settings/SettingsDialogContext";
import { useSelectedStock } from "../../../../shared/context/StockSelectionContext";
import { useBuySell, useOrderSecurity } from "../data/useBuySell";
import { parseBuySellSettings } from "../model/settings";
import { OrderEntry } from "./OrderEntry";
import { OrderConfirmation } from "./OrderConfirmation";
import { TwoPaneSplit } from "../../../../shared/components/splitter/TwoPaneSplit";
import { CancellationPanel } from "../../order-query/ui/CancellationPanel";
import { useListColumnWidths } from "../../../../shared/components/table/useListInteraction";
import { tradeErrorMessage } from "../model/feedback";
import { focusRowInput } from "./focusRowInput";
import { useBuySellPreview } from "./previewSettings";
import { LoginPrompt } from "../../../../shared/components/status/LoginPrompt";
import styles from "./BuySellWidget.module.css";

type Intent = {
  request: BrokerSubmitOrder;
  name: string;
  scope: string;
  anchor: HTMLButtonElement;
};
type Failure = { side: "buy" | "sell"; scope: string; message: string };

export function BuySellWidget({ instance, visible, editable, onChange }: WidgetProps) {
  const persisted = useMemo(() => parseBuySellSettings(instance.settings), [instance.settings]);
  const previewSettings = useBuySellPreview(instance.id);
  const settings = previewSettings ?? persisted;
  const widths = useListColumnWidths(settings, persisted.columnWidths, (columnWidths) =>
    onChange({ ...instance, settings: { ...persisted, columnWidths } }),
  );
  const dialogs = useSettingsDialogActions();
  const { activeLinkGroup } = readComponentLink(instance.settings);
  const { selection: source } = useSelectedStock();
  const initial: { code: string; name: string; typing?: boolean } = {
    code: source?.code ?? "",
    name: source?.name ?? "",
  };
  const [choice, setChoice] = useState({ source, symbols: { buy: initial, sell: initial } });
  if (choice.source !== source) setChoice({ source, symbols: { buy: initial, sell: initial } });
  const symbols = choice.source === source ? choice.symbols : { buy: initial, sell: initial };
  const desk = useBuySell(symbols.buy.code);
  const refresh = desk.refresh;
  const previousSource = useRef(source);
  useEffect(() => {
    // New codes have their own query keys. Only a repeated selection needs an explicit refresh.
    if (source && previousSource.current !== source && previousSource.current?.code === source.code)
      refresh(source.code);
    previousSource.current = source;
  }, [source, refresh]);
  useEffect(
    () =>
      brokerService.onTradeFilled((event) => {
        if (event.sessionId === desk.sessionId)
          playTradeFillSounds(event.sides, settings.tradeSounds);
      }),
    [desk.sessionId, settings.tradeSounds],
  );
  const sellSecurity = useOrderSecurity(symbols.sell.code, desk.sessionId);
  const desks = { buy: desk, sell: { ...desk, ...sellSecurity } };
  const selections = { buy: currentSelection("buy"), sell: currentSelection("sell") };
  function currentSelection(direction: "buy" | "sell") {
    const data = desks[direction].orderAccounts.data;
    return data?.sessionId === desk.sessionId && data?.stockCode === symbols[direction].code
      ? data.selection
      : null;
  }
  const context = (direction: "buy" | "sell") => {
    const selection = selections[direction];
    const stockAccount =
      direction === "buy" ? selection?.buyStockAccount : selection?.sellStockAccount;
    // orderAccounts already verifies the selected holder against 407 for this session/market.
    const accountMatches = !!selection && !!stockAccount;
    const valid =
      accountMatches &&
      !desks[direction].orderAccounts.error &&
      !desks[direction].orderAccounts.isFetching &&
      !desk.account.error;
    return {
      valid,
      error:
        desks[direction].orderAccounts.error?.message ||
        desks[direction].orderAccounts.data?.message ||
        desk.account.error?.message ||
        (selection && !accountMatches ? "该证券的交易账户已变化，请重新选择证券。" : null),
      scope: `${desk.sessionId}:${symbols[direction].code}:${selection?.exchangeCode}:${stockAccount}`,
      shareholder:
        accountMatches && selection && stockAccount
          ? { exchangeCode: selection.exchangeCode, stockAccount }
          : undefined,
    };
  };
  const [direction, setDirection] = useState({ source, side: source?.tradeSide ?? "buy" });
  if (direction.source !== source)
    setDirection({ source, side: source?.tradeSide ?? direction.side });
  const side = direction.source === source ? direction.side : (source?.tradeSide ?? direction.side);
  const setSide = (side: "buy" | "sell") => setDirection({ source, side });
  const buyCode = useRef<HTMLInputElement>(null),
    sellCode = useRef<HTMLInputElement>(null);
  const codeInputs = { buy: buyCode, sell: sellCode };
  const [intent, setIntent] = useState<Intent | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const sending = useRef(false);
  const intentContext = intent ? context(intent.request.side) : null;
  if (intent && (intent.scope !== intentContext?.scope || !intentContext?.valid)) setIntent(null);
  if (failure && failure.scope !== context(failure.side).scope) setFailure(null);
  const preview =
    intent && intent.scope === intentContext?.scope && intentContext?.valid ? intent : null;
  const choose = (
    direction: "buy" | "sell",
    symbol: { code: string; name: string; typing?: boolean },
  ) => {
    setChoice({ source, symbols: { ...symbols, [direction]: symbol } });
    if (symbol.code === symbols[direction].code && /^\d{6}$/.test(symbol.code))
      desk.refresh(symbol.code);
  };
  const unknown = desk.result?.outcome === "unknown";
  const disabled = desk.pending || unknown || !!preview;
  const submit = async (next: Intent) => {
    const current = context(next.request.side);
    if (
      sending.current ||
      desk.pending ||
      unknown ||
      !current.valid ||
      next.scope !== current.scope
    )
      return;
    sending.current = true;
    try {
      const response = await desk.submit(next.request);
      if (response) setIntent((active) => (active === next ? null : active));
    } finally {
      sending.current = false;
    }
  };
  return (
    <section
      className={`${styles.root} ${!desk.sessionId ? styles.signedOut : ""}`}
      aria-label="委托交易"
      style={{ "--trade-scale": settings.scalePercent / 100 } as CSSProperties}
    >
      {desk.sessionId ? (
        <>
          <div
            className={styles.workspace}
            data-cancellation-position={settings.cancellationPosition}
            data-trade-layout={settings.layout}
          >
            <TwoPaneSplit
              editable={editable}
              placement={settings.cancellationPosition}
              ratios={settings.splitRatios}
              scalePercent={settings.scalePercent}
              minimums={[
                { width: 300, height: 150 },
                { width: "var(--trade-pane-min-width)", height: 150 },
              ]}
              onChange={(axis, ratio) => {
                const splitRatios = {
                  ...settings.splitRatios,
                  [axis]: Math.max(0.05, Math.min(0.95, ratio)),
                };
                if (previewSettings) previewSettings.onSplitRatiosChange?.(splitRatios);
                else onChange({ ...instance, settings: { ...persisted, splitRatios } });
              }}
              primary={
                settings.cancellationPosition !== "hidden" && (
                  <div className={styles.cancelPane}>
                    <CancellationPanel
                      key={desk.sessionId}
                      sessionId={desk.sessionId}
                      scalePercent={settings.scalePercent}
                      visible={visible}
                      activeLinkGroup={activeLinkGroup}
                      sourceId={instance.id}
                      compact
                      columnPreferences={settings.cancellationColumns}
                      columnLayout={{ headerGap: settings.headerGap, ...widths }}
                      headerGap={settings.headerGap}
                      skipConfirmation={persisted.skipCancelConfirmation}
                      onReenter={(target) => {
                        setChoice({
                          source,
                          symbols: {
                            ...symbols,
                            [target.side]: { code: target.stockCode, name: target.stockName },
                          },
                        });
                        setSide(target.side);
                      }}
                    />
                  </div>
                )
              }
              secondary={
                <div className={styles.tradePane}>
                  {settings.layout === "tabs" && (
                    <div className={styles.tabs} role="tablist" aria-label="买卖方向">
                      {(["buy", "sell"] as const).map((value) => (
                        <button
                          type="button"
                          role="tab"
                          key={value}
                          aria-selected={side === value}
                          data-side={value}
                          onClick={() => setSide(value)}
                        >
                          {value === "buy" ? "买入" : "卖出"}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className={styles.entries} data-layout={settings.layout}>
                    {(["buy", "sell"] as const).map((value) => {
                      return (
                        <div
                          key={value}
                          data-side={value}
                          hidden={settings.layout === "tabs" && side !== value}
                        >
                          <OrderEntry
                            key={desk.sessionId}
                            side={value}
                            desk={desks[value]}
                            code={symbols[value].code}
                            name={symbols[value].name || selections[value]?.stockName || ""}
                            renderSecurity={(display) => (
                              <div className={`${styles.formRow} ${styles.security}`}>
                                <div className={styles.codeField} onPointerDown={focusRowInput}>
                                  <input
                                    ref={codeInputs[value]}
                                    id={`${instance.id}-${value}-code`}
                                    aria-label={`${value === "buy" ? "买入" : "卖出"}证券代码`}
                                    placeholder="证券代码"
                                    inputMode="numeric"
                                    maxLength={6}
                                    value={
                                      symbols[value].typing ? symbols[value].code : display.code
                                    }
                                    disabled={disabled}
                                    onChange={(event) =>
                                      choose(value, {
                                        code: event.target.value.replace(/\D/g, ""),
                                        name: "",
                                        typing: true,
                                      })
                                    }
                                  />
                                  <span
                                    className={styles.stockName}
                                    aria-label={`${value === "buy" ? "买入" : "卖出"}股票名称`}
                                  >
                                    {display.name}
                                  </span>
                                </div>
                              </div>
                            )}
                            shareholder={context(value).shareholder}
                            canSubmit={context(value).valid}
                            submissionError={context(value).error}
                            settings={settings}
                            disabled={disabled}
                            onFailure={(message) =>
                              setFailure({ side: value, scope: context(value).scope, message })
                            }
                            onPreview={(request, stockName, anchor) => {
                              if (sending.current || disabled) return;
                              setFailure(null);
                              desk.acknowledge();
                              const next: Intent = {
                                request: persisted.skipOrderConfirmation
                                  ? { ...request, usePreparedSecurity: true }
                                  : request,
                                scope: context(value).scope,
                                name: stockName,
                                anchor,
                              };
                              if (persisted.skipOrderConfirmation) void submit(next);
                              else setIntent(next);
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                  {failure && (
                    <div className={styles.feedback} role="alert">
                      {tradeErrorMessage(failure.message)}
                    </div>
                  )}
                  {desk.result && desk.result.outcome !== "accepted" && (
                    <div className={styles.feedback} role="alert">
                      <span>{tradeErrorMessage(desk.result.message)}</span>
                      <button type="button" onClick={desk.acknowledge}>
                        {unknown ? "已核对委托，解除提示" : "关闭提示"}
                      </button>
                    </div>
                  )}
                </div>
              }
            />
          </div>
          {preview && (
            <OrderConfirmation
              request={preview.request}
              name={preview.name}
              anchor={preview.anchor}
              pending={desk.pending}
              onClose={() => setIntent(null)}
              onConfirm={() => void submit(preview)}
            />
          )}
        </>
      ) : (
        <LoginPrompt onLogin={() => dialogs.open({ kind: "account", section: "guojin" })} />
      )}
    </section>
  );
}
