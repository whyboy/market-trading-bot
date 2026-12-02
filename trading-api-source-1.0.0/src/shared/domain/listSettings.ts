import { normalizeComponentLink, isComponentLinkGroup } from "./componentLink";
import { listRowNumberColumn, type ListColumn, type ListSettings } from "./listTable";
import {
  DEFAULT_RANGE_INDICES,
  SUPPORTED_RANGE_INDICES,
  isSupportedRangeIndex,
} from "./rangeIndices"; // 共享指数目录。
export const DEFAULT_HEADER_GAP = 3; // 统一列宽默认间距。
export const MIN_HEADER_GAP = 1; // 间距下限。
export const MAX_HEADER_GAP = 30; // 间距上限。
export const MIN_COLUMN_WIDTH = 30; // 拖动和归一化共用下限。
export const LIST_SCALE_PERCENT = { min: 1, max: 200, default: 100 } as const;

export function migrateListRowNumber(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const source = value as Partial<ListSettings>;
  const id = listRowNumberColumn.id;
  if (Array.isArray(source.columnOrder) && source.columnOrder.includes(id)) return value;
  const prepend = (ids: unknown) =>
    Array.isArray(ids) && ids.length ? [id, ...ids.filter((item) => item !== id)] : ids;
  return {
    ...source,
    columnOrder: prepend(source.columnOrder),
    visibleColumns: prepend(source.visibleColumns),
  };
}

export function normalizeListScalePercent(value: unknown) {
  return finiteClamp(
    value,
    LIST_SCALE_PERCENT.default,
    LIST_SCALE_PERCENT.min,
    LIST_SCALE_PERCENT.max,
  );
}

export function createDefaultListSettings<Id extends string>(
  columns: readonly ListColumn<Id>[],
): ListSettings<Id> {
  const columnOrder = columns.map((column) => column.id); // 默认按文档位置展示已确认列。
  return {
    columnOrder,
    visibleColumns: columns
      .filter((column) => column.defaultVisible !== false)
      .map((column) => column.id),
    scalePercent: LIST_SCALE_PERCENT.default,
    headerGap: DEFAULT_HEADER_GAP,
    columnWidths: {},
    rangeIndices: [...DEFAULT_RANGE_INDICES],
    rangeIndexOrder: SUPPORTED_RANGE_INDICES.map((index) => index.code),
  }; // 每实例独立默认配置。
}

export function isListSettings<Id extends string>(
  value: unknown,
  columns: readonly ListColumn<Id>[],
): value is ListSettings<Id> {
  const isColumnId = (value: unknown): value is Id =>
    typeof value === "string" && columns.some((column) => column.id === value);
  // 校验函数：严格校验传入对象是否为合法的设置结构
  if (!value || typeof value !== "object") return false; // 必须为非空对象
  const candidate = value as Partial<ListSettings<Id>>; // 类型断言为部分配置对象进行属性校验
  if (
    [candidate.activeLinkGroup, candidate.passiveLinkGroup].some(
      (group) => group !== undefined && !isComponentLinkGroup(group),
    )
  )
    return false;
  if (!Array.isArray(candidate.columnOrder) || !Array.isArray(candidate.visibleColumns))
    // 必须包含列顺序和可见列数组
    return false;
  if (!candidate.columnOrder.every(isColumnId) || !candidate.visibleColumns.every(isColumnId)) {
    // 所有列必须是有效列 ID
    return false;
  }
  if (new Set(candidate.columnOrder).size !== candidate.columnOrder.length) return false; // 列顺序数组中不能有重复项
  if (new Set(candidate.visibleColumns).size !== candidate.visibleColumns.length) return false; // 可见列数组中不能有重复项
  if (!candidate.visibleColumns.every((id) => candidate.columnOrder?.includes(id))) return false; // 可见列必须包含在列顺序中
  const validScale = // 校验缩放比例有效性
    typeof candidate.scalePercent === "number" && // 必须为数值
    Number.isFinite(candidate.scalePercent) && // 必须为有限数值
    candidate.scalePercent >= LIST_SCALE_PERCENT.min &&
    candidate.scalePercent <= LIST_SCALE_PERCENT.max &&
    Number.isInteger(candidate.scalePercent); // 必须为整数
  const validGap = // 校验间距有效性
    typeof candidate.headerGap === "number" && // 必须为数值
    Number.isFinite(candidate.headerGap) && // 必须为有限数值
    candidate.headerGap >= MIN_HEADER_GAP && // 不小于最小间距 1
    candidate.headerGap <= MAX_HEADER_GAP; // 不大于最大间距 30
  if (!validScale || !validGap) return false; // 缩放或间距不合法则返回 false

  if (candidate.columnWidths !== undefined) {
    // 如果设置了自定义列宽映射
    if (typeof candidate.columnWidths !== "object" || candidate.columnWidths === null) return false; // 必须为对象
    for (const [key, width] of Object.entries(candidate.columnWidths)) {
      // 遍历各个自定义列宽
      if (!isColumnId(key)) return false; // 键必须是合法列 ID
      if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return false; // 宽度必须为有限正数
    }
  }

  if (candidate.rangeIndices !== undefined) {
    // 如果设置了区间指数列表
    if (
      !Array.isArray(candidate.rangeIndices) || // 必须是数组
      !candidate.rangeIndices.every(isSupportedRangeIndex) // 每一个元素都必须是支持的指数代码
    ) {
      return false;
    }
  }

  if (candidate.rangeIndexOrder !== undefined) {
    // 如果设置了指数排序顺序
    if (
      !Array.isArray(candidate.rangeIndexOrder) || // 必须是数组
      !candidate.rangeIndexOrder.every(isSupportedRangeIndex) // 每一个元素都必须是支持的指数代码
    ) {
      return false;
    }
  }

  return true; // 所有属性均合法
}

export function normalizeListSettings<Id extends string>(
  value: unknown,
  columns: readonly ListColumn<Id>[],
): ListSettings<Id> {
  const isColumnId = (value: unknown): value is Id =>
    typeof value === "string" && columns.some((column) => column.id === value);
  const defaults = createDefaultListSettings(columns); // 与注册工厂使用同一默认值。
  const source = value && typeof value === "object" ? (value as Partial<ListSettings<Id>>) : {};
  const order = Array.isArray(source.columnOrder) ? source.columnOrder.filter(isColumnId) : []; // 保留有效用户顺序。
  const columnOrder = [...new Set([...order, ...defaults.columnOrder])]; // 新增列补入候选。
  const visible = new Set(
    Array.isArray(source.visibleColumns)
      ? source.visibleColumns.filter(isColumnId)
      : defaults.visibleColumns,
  ); // 允许用户隐藏全部列。
  const columnWidths: Partial<Record<Id, number>> = {}; // 单列宽度与统一列宽分别保存。
  if (source.columnWidths && typeof source.columnWidths === "object") {
    for (const [id, width] of Object.entries(source.columnWidths)) {
      if (isColumnId(id) && typeof width === "number" && Number.isFinite(width))
        columnWidths[id] = Math.max(MIN_COLUMN_WIDTH, Math.round(width)); // 沿用列表最小列宽。
    }
  }
  const active = Array.isArray(source.rangeIndices)
    ? source.rangeIndices.filter(isSupportedRangeIndex)
    : defaults.rangeIndices; // 严格过滤支持的指数。
  const indexOrder = Array.isArray(source.rangeIndexOrder)
    ? source.rangeIndexOrder.filter(isSupportedRangeIndex)
    : []; // 保留排序偏好。
  const rangeIndexOrder = [
    ...new Set([...indexOrder, ...active, ...SUPPORTED_RANGE_INDICES.map((index) => index.code)]),
  ]; // 候选不丢失。
  const selected = new Set(active); // 选中的指数按用户排序输出。
  const rangeIndices = rangeIndexOrder.filter((code) => selected.has(code));
  return {
    ...normalizeComponentLink(value),
    columnOrder,
    visibleColumns: columnOrder.filter((id) => visible.has(id)),
    columnWidths,
    scalePercent: normalizeListScalePercent(source.scalePercent),
    headerGap: finiteClamp(source.headerGap, DEFAULT_HEADER_GAP, MIN_HEADER_GAP, MAX_HEADER_GAP), // 统一列宽与板块列表一致。
    rangeIndices: rangeIndices.length ? rangeIndices : [...DEFAULT_RANGE_INDICES],
    rangeIndexOrder, // 至少保留一个指数。
  };
}

function finiteClamp(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback; // 仅归一化配置，不用于行情缺值。
}
