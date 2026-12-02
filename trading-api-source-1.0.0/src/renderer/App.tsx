import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { BrokerAccountPanel } from "./control/login";
import {
  AccountDetailsWidget,
  AccountDetailsSettingsEditor,
  parseAccountDetailsSettings,
  createDefaultAccountDetailsSettings,
} from "./features/yjb/account-details";
import {
  BuySellWidget,
  BuySellSettingsEditor,
  parseBuySellSettings,
  createDefaultBuySellSettings,
} from "./features/yjb/buy-sell";
import {
  OrderQueryWidget,
  OrderQuerySettingsEditor,
  parseOrderQuerySettings,
  createDefaultOrderQuerySettings,
} from "./features/yjb/order-query";
import { brokerAccountStatusOptions } from "./shared/query/brokerAccount";
import {
  SettingsDialogActionsContext,
  SettingsDialogContext,
} from "./shared/components/settings/SettingsDialogContext";
import type { SettingsDialog } from "./shared/components/settings/settingsDialogState";
import { StockSelectionContext, type SelectedStock } from "./shared/context/StockSelectionContext";
import { useTradingWidget } from "./useTradingWidget";
import { TableSettingsButton } from "./shared/components/table/TableSettingsButton";
import styles from "./App.module.css";

export function App() {
  const account = useQuery(brokerAccountStatusOptions);
  const status = account.data;
  const ready = status?.phase === "ready";

  const [dialog, setDialog] = useState<SettingsDialog | null>(null);
  if (!ready && dialog !== null) setDialog(null);
  const [selection, setSelection] = useState<SelectedStock | null>(null);
  const seqRef = useRef(0);

  const [accountDetailsInstance, setAccountDetailsInstance] = useTradingWidget(
    "account-details",
    createDefaultAccountDetailsSettings,
    parseAccountDetailsSettings,
  );

  const [buySellInstance, setBuySellInstance] = useTradingWidget(
    "buy-sell",
    createDefaultBuySellSettings,
    parseBuySellSettings,
  );

  const [orderQueryInstance, setOrderQueryInstance] = useTradingWidget(
    "order-query",
    createDefaultOrderQuerySettings,
    parseOrderQuerySettings,
  );

  const selectStock = useCallback(
    (stock: { code: string; name: string; tradeSide?: "buy" | "sell" }) => {
      setSelection({ ...stock, seq: ++seqRef.current });
    },
    [],
  );

  const settingsDialogActions = useMemo(
    () => ({ open: setDialog, close: () => setDialog(null) }),
    [],
  );

  const settingsDialogValue = useMemo(
    () => ({
      active: dialog,
      ...settingsDialogActions,
    }),
    [dialog, settingsDialogActions],
  );

  return (
    <SettingsDialogActionsContext.Provider value={settingsDialogActions}>
      <SettingsDialogContext.Provider value={settingsDialogValue}>
        <StockSelectionContext.Provider value={{ selection, selectStock }}>
          <div className={styles.shell}>
            {ready ? (
              <main className={styles.workspace}>
                <section className={styles.upperRow}>
                  <div className={styles.accountPane}>
                    <div className={styles.paneSettings}>
                      <TableSettingsButton instanceId={accountDetailsInstance.id} />
                    </div>
                    <AccountDetailsWidget
                      instance={accountDetailsInstance}
                      visible
                      editable={false}
                      onChange={setAccountDetailsInstance}
                    />
                  </div>
                  <div className={styles.tradePane}>
                    <div className={styles.paneSettings}>
                      <TableSettingsButton instanceId={buySellInstance.id} />
                    </div>
                    <BuySellWidget
                      instance={buySellInstance}
                      visible
                      editable={false}
                      onChange={setBuySellInstance}
                    />
                  </div>
                </section>
                <section className={styles.lowerRow}>
                  <OrderQueryWidget
                    instance={orderQueryInstance}
                    visible
                    editable={false}
                    onChange={setOrderQueryInstance}
                  />
                </section>
              </main>
            ) : (
              <main className={styles.loginStage}>
                <div className={styles.loginBox}>
                  <BrokerAccountPanel />
                </div>
              </main>
            )}

            {ready && dialog?.kind === "component" && dialog.id === accountDetailsInstance.id && (
              <AccountDetailsSettingsEditor
                instance={accountDetailsInstance}
                onSave={setAccountDetailsInstance}
                onClose={settingsDialogActions.close}
              />
            )}
            {ready && dialog?.kind === "component" && dialog.id === buySellInstance.id && (
              <BuySellSettingsEditor
                instance={buySellInstance}
                onSave={setBuySellInstance}
                onClose={settingsDialogActions.close}
              />
            )}
            {ready && dialog?.kind === "component" && dialog.id === orderQueryInstance.id && (
              <OrderQuerySettingsEditor
                instance={orderQueryInstance}
                onSave={setOrderQueryInstance}
                onClose={settingsDialogActions.close}
              />
            )}
            {dialog?.kind === "account" && (
              <div
                className={styles.modalBackdrop}
                role="presentation"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) setDialog(null);
                }}
              >
                <div className={styles.modalContent} role="dialog" aria-label="国金证券账户管理">
                  <button
                    type="button"
                    className={`icon-button ${styles.modalClose}`}
                    aria-label="关闭"
                    onClick={() => setDialog(null)}
                  >
                    <X size={16} />
                  </button>
                  <BrokerAccountPanel />
                </div>
              </div>
            )}
          </div>
        </StockSelectionContext.Provider>
      </SettingsDialogContext.Provider>
    </SettingsDialogActionsContext.Provider>
  );
}
