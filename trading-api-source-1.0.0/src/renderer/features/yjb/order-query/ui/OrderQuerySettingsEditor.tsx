import { recordColumns, type RecordPage } from "../model/recordColumns";
import { useCallback, useEffect, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { NavigationPositionSetting } from "../../../../shared/components/settings/NavigationPositionSetting";
import { ListColumnWidthSetting } from "../../../../shared/components/settings/ListColumnWidthSetting";
import type { SettingsEditorProps } from "../../../../shared/components/types";
import {
  ComponentSettingsPanel,
  SettingsSelect,
  SettingsCheckbox,
  CategorizedColumnSettings,
} from "../../../../shared/components/settings";
import {
  createDefaultOrderQuerySettings,
  parseOrderQuerySettings,
  queryTabs,
  type OrderQuerySettings,
} from "../model/settings";
import {
  clearOrderQueryPreview,
  setOrderQueryPreview,
  getOrderQueryPreview,
} from "./previewSettings";
import styles from "./OrderQuery.module.css";

export function OrderQuerySettingsEditor({ instance, onSave, onClose }: SettingsEditorProps) {
  const [initial] = useState(() => parseOrderQuerySettings(instance.settings));
  const [draft, setDraft] = useState(initial);
  const [sectionId, setSectionId] = useState("general");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const onColumnWidthsChange = useCallback(
    (columnWidths: OrderQuerySettings["columnWidths"]): void => {
      const preview = getOrderQueryPreview(instance.id);
      if (savingRef.current || !preview) return;
      const next = parseOrderQuerySettings({ ...preview, columnWidths });
      setDraft((current) => ({ ...current, columnWidths: next.columnWidths }));
      setOrderQueryPreview(instance.id, { ...preview, columnWidths: next.columnWidths });
    },
    [instance.id],
  );
  useEffect(() => {
    setOrderQueryPreview(instance.id, { ...initial, onColumnWidthsChange });
    return () => clearOrderQueryPreview(instance.id);
  }, [initial, instance.id, onColumnWidthsChange]);
  const change = (next: OrderQuerySettings) => {
    if (savingRef.current) return;
    setDraft(next);
    setOrderQueryPreview(instance.id, { ...next, onColumnWidthsChange });
    setError(null);
  };
  const dismiss = () => {
    if (savingRef.current) return;
    clearOrderQueryPreview(instance.id);
    onClose();
  };
  const reset = () => {
    const defaults = createDefaultOrderQuerySettings();
    if (sectionId === "scale") {
      const { scalePercent, headerGap, columnWidths } = defaults;
      change({ ...draft, scalePercent, headerGap, columnWidths });
    } else if (sectionId === "general") {
      const { navigationPosition, initialTab, skipCancelConfirmation } = defaults;
      change({ ...draft, navigationPosition, initialTab, skipCancelConfirmation });
    } else if (sectionId === "cancellationHeaders") {
      change({ ...draft, tableColumns: defaults.tableColumns });
    }
  };
  return (
    <ComponentSettingsPanel
      size="wide"
      title="订单查询设置"
      saving={saving}
      saveError={error}
      activeSectionId={sectionId}
      onSectionChange={setSectionId}
      onCancel={dismiss}
      scale={{
        value: draft.scalePercent,
        onChange: (scalePercent) => change({ ...draft, scalePercent }),
        content: (
          <ListColumnWidthSetting
            value={draft.headerGap}
            onChange={(headerGap) => change({ ...draft, headerGap, columnWidths: {} })}
          />
        ),
      }}
      onReset={sectionId === "link-center" ? undefined : reset}
      onConfirm={async () => {
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setError(null);
        try {
          await onSave({ ...instance, settings: draft });
        } catch {
          setError("保存失败，请重试。");
          return;
        } finally {
          savingRef.current = false;
          setSaving(false);
        }
        dismiss();
      }}
      sections={[
        {
          id: "general",
          name: "常规选择",
          icon: <SlidersHorizontal size={16} />,
          content: (
            <div className={styles.settingGroup}>
              <NavigationPositionSetting
                value={draft.navigationPosition}
                disabled={saving}
                onChange={(navigationPosition) => change({ ...draft, navigationPosition })}
              />
              <label className={styles.settingRow}>
                默认页签
                <SettingsSelect
                  label="默认查询页签"
                  value={draft.initialTab}
                  options={queryTabs}
                  disabled={saving}
                  onChange={(initialTab) => change({ ...draft, initialTab })}
                />
              </label>
              <SettingsCheckbox
                label="撤单免二次确认"
                checked={draft.skipCancelConfirmation}
                disabled={saving}
                onChange={(skipCancelConfirmation) => change({ ...draft, skipCancelConfirmation })}
              />
            </div>
          ),
        },
        {
          id: "cancellationHeaders",
          name: "撤单表头",
          icon: <SlidersHorizontal size={16} />,
          content: (
            <CategorizedColumnSettings<string, RecordPage>
              categories={[
                ...queryTabs.map((tab) => ({
                  value: tab.value === "bank" ? ("bankTransfers" as const) : tab.value,
                  label: tab.label,
                })),
                { value: "taxOverdue", label: "逾期未扣缴" },
                { value: "taxPaid", label: "已扣款" },
              ]}
              initialCategory="cancelOrders"
              columnsForCategory={(page) => recordColumns[page]}
              getSettings={(page) => draft.tableColumns[page]}
              saving={saving}
              onChange={(page, update) =>
                change({
                  ...draft,
                  tableColumns: { ...draft.tableColumns, [page]: update(draft.tableColumns[page]) },
                })
              }
            />
          ),
        },
      ]}
    />
  );
}
