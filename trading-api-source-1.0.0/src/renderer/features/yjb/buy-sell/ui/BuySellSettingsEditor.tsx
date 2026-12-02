import { TRADE_SOUND_OPTIONS } from "@shared/domain/tradeSounds";
import { MIN_HEADER_GAP, MAX_HEADER_GAP } from "@shared/domain/listSettings";
import { recordColumns } from "../../order-query/model/recordColumns";
import panelStyles from "../../../../shared/components/settings/ComponentSettingsPanel.module.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { SettingsEditorProps } from "../../../../shared/components/types";
import {
  ComponentSettingsPanel,
  SettingsSelect,
  SettingsCheckbox,
  SettingsSlider,
  SettingsSortableList,
} from "../../../../shared/components/settings";
import { playTradeSound } from "../../../../shared/sounds/tradeSoundPlayer";
import {
  createDefaultBuySellSettings,
  layouts,
  cancellationPositions,
  parseBuySellSettings,
  type BuySellSettings,
} from "../model/settings";
import { clearBuySellPreview, setBuySellPreview, getBuySellPreview } from "./previewSettings";
import styles from "./BuySellWidget.module.css";

export function BuySellSettingsEditor({ instance, onClose, onSave }: SettingsEditorProps) {
  const [initialSettings] = useState(() => parseBuySellSettings(instance.settings));
  const [draft, setDraft] = useState(initialSettings);
  const currentInstance = useRef(instance);
  useLayoutEffect(() => {
    currentInstance.current = instance;
  }, [instance]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const onGeometryChange = useCallback(
    (patch: Partial<Pick<BuySellSettings, "columnWidths" | "splitRatios">>): void => {
      const current = getBuySellPreview(instance.id);
      if (savingRef.current || !current) return;
      const next = parseBuySellSettings({ ...current, ...patch });
      setDraft(next);
      setBuySellPreview(instance.id, { ...current, ...next });
    },
    [instance.id],
  );
  const onColumnWidthsChange = useCallback(
    (columnWidths: BuySellSettings["columnWidths"]) => onGeometryChange({ columnWidths }),
    [onGeometryChange],
  );
  const onSplitRatiosChange = useCallback(
    (splitRatios: BuySellSettings["splitRatios"]) => onGeometryChange({ splitRatios }),
    [onGeometryChange],
  );
  useEffect(() => {
    setBuySellPreview(instance.id, {
      ...initialSettings,
      onColumnWidthsChange,
      onSplitRatiosChange,
    });
    return () => clearBuySellPreview(instance.id);
  }, [instance.id, initialSettings, onColumnWidthsChange, onSplitRatiosChange]);
  const change = (next: BuySellSettings) => {
    if (savingRef.current) return;
    setDraft(next);
    setBuySellPreview(instance.id, { ...next, onColumnWidthsChange, onSplitRatiosChange });
    setError(null);
  };
  const dismiss = () => {
    if (savingRef.current) return;
    clearBuySellPreview(instance.id);
    onClose();
  };
  return (
    <ComponentSettingsPanel
      title="委托交易设置"
      saving={saving}
      saveError={error}
      scale={{
        value: draft.scalePercent,
        onChange: (scalePercent) => change({ ...draft, scalePercent: Math.max(50, scalePercent) }),
      }}
      defaultSectionId="general"
      onCancel={dismiss}
      onReset={() => {
        change({ ...draft, ...createDefaultBuySellSettings() });
      }}
      onConfirm={async () => {
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setError(null);
        try {
          await onSave({ ...currentInstance.current, settings: draft });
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
          name: "买卖选择",
          icon: <SlidersHorizontal size={16} />,
          content: (
            <div className={styles.settings}>
              <div className={styles.settingRow}>
                <span>显示方式</span>
                <SettingsSelect
                  label="买卖显示方式"
                  value={draft.layout}
                  options={layouts}
                  onChange={(layout) => change({ ...draft, layout })}
                />
              </div>
              <div className={styles.settingRow}>
                <span>价格步进</span>
                <SettingsSelect
                  label="价格步进"
                  value={draft.priceStep}
                  options={["0.001", "0.01", "0.1"].map((value) => ({
                    value,
                    label: `${value} 元`,
                  }))}
                  onChange={(value) =>
                    change({ ...draft, priceStep: value as typeof draft.priceStep })
                  }
                />
              </div>
              <div className={styles.settingRow}>
                <span>数量步进</span>
                <SettingsSelect
                  label="数量步进"
                  value={draft.quantityStep}
                  options={["1", "10", "100", "200"].map((value) => ({ value, label: value }))}
                  onChange={(value) =>
                    change({ ...draft, quantityStep: value as typeof draft.quantityStep })
                  }
                />
              </div>
              <div className={styles.settingRow}>
                <span>买入成交声效</span>
                <SettingsSelect
                  label="买入成交声效"
                  value={draft.tradeSounds.buy}
                  options={TRADE_SOUND_OPTIONS}
                  onChange={(buy) => {
                    change({ ...draft, tradeSounds: { ...draft.tradeSounds, buy } });
                    playTradeSound(buy);
                  }}
                />
              </div>
              <div className={styles.settingRow}>
                <span>卖出成交声效</span>
                <SettingsSelect
                  label="卖出成交声效"
                  value={draft.tradeSounds.sell}
                  options={TRADE_SOUND_OPTIONS}
                  onChange={(sell) => {
                    change({ ...draft, tradeSounds: { ...draft.tradeSounds, sell } });
                    playTradeSound(sell);
                  }}
                />
              </div>
              <p>步进仅控制加减及仓位比例填入数量，证券的有效申报单位由券商校验。</p>
              <SettingsCheckbox
                label="免下单二次确认"
                checked={draft.skipOrderConfirmation}
                disabled={saving}
                onChange={(skipOrderConfirmation) => change({ ...draft, skipOrderConfirmation })}
              />
              <p>开启后，点击买入或卖出直接提交委托。</p>
            </div>
          ),
        },
        {
          id: "cancellation",
          name: "撤单选择",
          icon: <SlidersHorizontal size={16} />,
          content: (
            <div className={styles.settings}>
              <div className={styles.settingRow}>
                <span>显示方式</span>
                <SettingsSelect
                  label="撤单显示方式"
                  value={draft.cancellationPosition}
                  options={cancellationPositions}
                  onChange={(cancellationPosition) => change({ ...draft, cancellationPosition })}
                />
              </div>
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
            <div className={styles.settings}>
              <div className={panelStyles["scale-row"]}>
                <span className={panelStyles["scale-label"]}>统一列宽：{draft.headerGap}px</span>
                <SettingsSlider
                  ariaLabel="统一列宽"
                  min={MIN_HEADER_GAP}
                  max={MAX_HEADER_GAP}
                  step={1}
                  value={draft.headerGap}
                  onChange={(headerGap) => change({ ...draft, headerGap, columnWidths: {} })}
                />
              </div>
              <SettingsSortableList
                items={draft.cancellationColumns.columnOrder}
                ariaLabel="撤单表头排序"
                onReorder={(columnOrder) =>
                  change({
                    ...draft,
                    cancellationColumns: { ...draft.cancellationColumns, columnOrder },
                  })
                }
                renderItem={(id) => (
                  <SettingsCheckbox
                    label={recordColumns.cancelOrders.find((column) => column.id === id)!.label}
                    checked={draft.cancellationColumns.visibleColumns.includes(id)}
                    disabled={saving}
                    onChange={(checked) =>
                      change({
                        ...draft,
                        cancellationColumns: {
                          ...draft.cancellationColumns,
                          visibleColumns: checked
                            ? [...draft.cancellationColumns.visibleColumns, id]
                            : draft.cancellationColumns.visibleColumns.filter(
                                (item) => item !== id,
                              ),
                        },
                      })
                    }
                  />
                )}
              />
            </div>
          ),
        },
      ]}
    />
  );
}
