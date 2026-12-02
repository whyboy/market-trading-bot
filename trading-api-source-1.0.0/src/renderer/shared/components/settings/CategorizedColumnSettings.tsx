import { useState } from "react";
import type { ListColumn, ListSettings } from "../../../../shared/domain/listTable";
import type { SettingsSelectOption } from "./SettingsSelect";
import { SettingsCategoryTabs } from "./SettingsCategoryTabs";
import { SettingsCheckbox } from "./SettingsCheckbox";
import { SettingsSortableList } from "./SettingsSortableList";
import styles from "./CategorizedColumnSettings.module.css";

export type ColumnPreferences<Id extends string> = Pick<
  ListSettings<Id>,
  "columnOrder" | "visibleColumns"
>;

/** 平铺分类只切换草稿编辑目标，不改变业务列表当前分类。 */
export function CategorizedColumnSettings<Id extends string, Category extends string | number>({
  categories,
  initialCategory,
  columnsForCategory,
  getSettings,
  onChange,
  saving,
}: {
  categories: readonly SettingsSelectOption<Category>[];
  initialCategory: Category;
  columnsForCategory: (category: Category) => readonly ListColumn<Id>[];
  getSettings: (category: Category) => ColumnPreferences<Id>;
  onChange: (
    category: Category,
    change: (current: ColumnPreferences<Id>) => ColumnPreferences<Id>,
  ) => void;
  saving: boolean;
}) {
  const [category, setCategory] = useState(initialCategory);
  const columns = columnsForCategory(category);
  const preferences = getSettings(category);
  const visible = new Set(preferences.visibleColumns);
  return (
    <div className={styles.columns}>
      <SettingsCategoryTabs
        label="表格标题分类"
        options={categories}
        value={category}
        disabled={saving}
        onChange={setCategory}
      />
      <SettingsSortableList
        key={category}
        items={preferences.columnOrder}
        ariaLabel="表格标题排序"
        onReorder={(columnOrder) => onChange(category, (current) => ({ ...current, columnOrder }))}
        renderItem={(id) => (
          <SettingsCheckbox
            label={columns.find((column) => column.id === id)!.label}
            checked={visible.has(id)}
            disabled={saving}
            onChange={(checked) =>
              onChange(category, (current) => ({
                ...current,
                visibleColumns: checked
                  ? [...current.visibleColumns, id]
                  : current.visibleColumns.filter((item) => item !== id),
              }))
            }
          />
        )}
      />
    </div>
  );
}
