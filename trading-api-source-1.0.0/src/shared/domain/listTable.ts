import type { ComponentLinkSettings } from "./componentLink";
export type ListColumnAlign = "left" | "center" | "right";
export interface ListColumn<Id extends string = string> {
  // 两种列表共用展示契约，业务编号由 Feature 定义。
  id: Id; // 稳定列标识。
  titleIndex?: number; // 动态标题的业务映射位置。
  label: string; // 默认标题。
  typeId?: string; // 业务排序字段。
  sortTypeIds?: readonly string[]; // 合并列同时承载的排序指标。
  numeric?: boolean; // 数值列。
  align?: ListColumnAlign; // 显式对齐方式；缺省时数值列右对齐，文本列左对齐。
  defaultVisible?: boolean;
  directional?: boolean; // 涨跌方向色。
  headerLines?: readonly string[]; // 默认分行表头。
}

export const listRowNumberColumn = {
  id: "rowNumber",
  label: "序号",
  numeric: true,
} as const satisfies ListColumn;
export const LIST_ROW_NUMBER_BASE_WIDTH = 38;

export function indexListColumns<Column extends ListColumn>(
  columns: readonly Column[],
): ReadonlyMap<string, Column> {
  const indexed = new Map<string, Column>();
  for (const column of columns) {
    if (!indexed.has(column.id)) indexed.set(column.id, column);
  } // 保留原始定义与首次匹配语义，业务扩展字段不丢失。
  return indexed;
}

export interface ListSettings<Id extends string = string> extends ComponentLinkSettings {
  // 设置外壳只消费已出现的公共配置。
  columnOrder: Id[]; // 表头顺序。
  visibleColumns: Id[]; // 表头显隐。
  scalePercent: number; // 整体缩放。
  headerGap: number; // 统一列宽间距。
  columnWidths?: Partial<Record<Id, number>>; // 单列拖动宽度。
  rangeIndices: string[]; // 对比指数。
  rangeIndexOrder?: string[]; // 指数顺序。
}
