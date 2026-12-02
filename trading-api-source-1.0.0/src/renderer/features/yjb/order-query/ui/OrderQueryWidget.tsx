import { useMemo, useState, type CSSProperties } from "react";
import type { BrokerQueryKind } from "@shared/contracts/broker-query";
import { readComponentLink } from "@shared/domain/componentLink";
import type { WidgetProps } from "../../../../shared/components/types";
import { ScrollableTabs } from "../../../../shared/components/table/ScrollableTabs";
import { NavigationLayout } from "../../../../shared/components/table/NavigationLayout";
import { TableSettingsButton } from "../../../../shared/components/table/TableSettingsButton";
import { TableToolbar } from "../../../../shared/components/table/TableToolbar";
import { LIST_HEADER_HEIGHT } from "../../../../shared/components/table/layout";
import tableStyles from "../../../../shared/components/table/ListTable.module.css";
import { useSettingsDialogActions } from "../../../../shared/components/settings/SettingsDialogContext";
import { LoginPrompt } from "../../../../shared/components/status/LoginPrompt";
import { useQueryAccount } from "../data/queries";
import { parseOrderQuerySettings, queryTabs, type QueryTab } from "../model/settings";
import type { QueryDateCache } from "../model/records";
import { useListColumnWidths } from "../../../../shared/components/table/useListInteraction";
import { RecordList } from "./RecordList";
import { BankPanel } from "./BankPanel";
import { CancellationPanel } from "./CancellationPanel";
import { BrokerRefreshButton } from "../../../../shared/components/broker/BrokerRefreshButton";
import { useBrokerRefresh } from "../../../../shared/query/useBrokerRefresh";
import type { QueryKey } from "@tanstack/react-query";
import { useOrderQueryPreview } from "./previewSettings";
import styles from "./OrderQuery.module.css";

export function OrderQueryWidget({ instance, visible, onChange }: WidgetProps) {
  const persisted = useMemo(() => parseOrderQuerySettings(instance.settings), [instance.settings]);
  const { activeLinkGroup } = readComponentLink(instance.settings);
  const preview = useOrderQueryPreview(instance.id);
  const settings = preview ?? persisted;
  const widths = useListColumnWidths(settings, persisted.columnWidths, (columnWidths) =>
    onChange({ ...instance, settings: { ...persisted, columnWidths } }),
  );
  const columnLayout = { headerGap: settings.headerGap, ...widths };
  const [dateCache] = useState<QueryDateCache>(() => new Map());
  const [selection, setSelection] = useState<{ initial: QueryTab; tab: QueryTab }>({
    initial: persisted.initialTab,
    tab: persisted.initialTab,
  });
  if (selection.initial !== persisted.initialTab)
    setSelection({ initial: persisted.initialTab, tab: persisted.initialTab });
  const tab =
    preview && preview.initialTab !== persisted.initialTab
      ? preview.initialTab
      : selection.initial === persisted.initialTab
        ? selection.tab
        : persisted.initialTab;
  const setTab = (tab: QueryTab) => setSelection({ initial: persisted.initialTab, tab });
  const [tax, setTax] = useState<BrokerQueryKind>("taxPending");
  const account = useQueryAccount();
  const dialogs = useSettingsDialogActions();
  const sessionId =
    !account.error && account.data?.phase === "ready" ? account.data.sessionId : null;
  const [queryKeys, setQueryKeys] = useState<readonly QueryKey[]>([]);
  const refresh = useBrokerRefresh(sessionId, queryKeys);
  const leftNavigation = settings.navigationPosition === "left";
  const taxNavigation = (
    <ScrollableTabs
      label="税款状态"
      value={tax}
      onChange={setTax}
      orientation={leftNavigation ? "vertical" : "horizontal"}
      options={[
        { value: "taxPending", label: "待扣缴" },
        { value: "taxOverdue", label: "逾期未扣缴" },
        { value: "taxPaid", label: "已扣款" },
      ]}
    />
  );
  return (
    <section
      className={`${styles.root} ${tableStyles.widget}`}
      aria-label="订单查询"
      style={
        {
          "--query-scale": settings.scalePercent / 100,
          "--sector-list-scale": settings.scalePercent / 100,
          "--table-header-size": `${LIST_HEADER_HEIGHT}px`,
        } as CSSProperties
      }
    >
      {sessionId ? (
        <NavigationLayout
          position={settings.navigationPosition}
          navigation={
            <>
              <TableToolbar>
                <ScrollableTabs
                  label="订单查询分类"
                  options={queryTabs}
                  value={tab}
                  onChange={setTab}
                  orientation={leftNavigation ? "vertical" : "horizontal"}
                  renderAfter={(value) =>
                    leftNavigation && value === "taxPending" && tab === value ? taxNavigation : null
                  }
                />
                <div className={tableStyles.toolbarActions} data-navigation-actions>
                  <BrokerRefreshButton
                    label="刷新当前查询"
                    busy={refresh.busy}
                    onRefresh={refresh.refresh}
                  />
                  <TableSettingsButton instanceId={instance.id} />
                </div>
              </TableToolbar>
              {tab === "taxPending" && !leftNavigation && (
                <TableToolbar>{taxNavigation}</TableToolbar>
              )}
            </>
          }
        >
          {tab === "bank" ? (
            <BankPanel
              columnPreferences={settings.tableColumns.bankTransfers}
              key={sessionId}
              columnLayout={columnLayout}
              dateCache={dateCache}
              sessionId={sessionId}
              onQueryKeysChange={setQueryKeys}
              scalePercent={settings.scalePercent}
              visible={visible}
            />
          ) : tab === "cancelOrders" ? (
            <CancellationPanel
              columnPreferences={settings.tableColumns.cancelOrders}
              key={sessionId}
              columnLayout={columnLayout}
              sessionId={sessionId}
              onQueryKeysChange={setQueryKeys}
              scalePercent={settings.scalePercent}
              visible={visible}
              activeLinkGroup={activeLinkGroup}
              sourceId={instance.id}
              skipConfirmation={persisted.skipCancelConfirmation}
            />
          ) : (
            <RecordList
              columnPreferences={settings.tableColumns[tab === "taxPending" ? tax : tab]}
              columnLayout={columnLayout}
              dateCache={dateCache}
              activeLinkGroup={activeLinkGroup}
              sourceId={instance.id}
              key={`${sessionId}:${tab}:${tab === "taxPending" ? tax : ""}`}
              sessionId={sessionId}
              onQueryKeysChange={setQueryKeys}
              kind={tab === "taxPending" ? tax : tab}
              scalePercent={settings.scalePercent}
              visible={visible}
            />
          )}
        </NavigationLayout>
      ) : (
        <LoginPrompt onLogin={() => dialogs.open({ kind: "account", section: "guojin" })} />
      )}
    </section>
  );
}
