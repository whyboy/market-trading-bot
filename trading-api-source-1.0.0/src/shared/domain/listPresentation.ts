import type { ListColumn } from "./listTable"; // 列定义保持纯模型。
import type { ListSort } from "./listRequest"; // 两类列表使用相同排序状态模型。
export function nextListSort(
  current: ListSort,
  typeId: string,
  descendingOnly: readonly string[] = [],
): ListSort {
  const reverse =
    current.typeId === typeId && current.order === 1 && !descendingOnly.includes(typeId); // 来源只支持降序的指标不产生无效升序。
  return { typeId, order: reverse ? 0 : 1 };
} // 同列反向、新列降序。

export function listActivity(pending: boolean, errors: (string | null | undefined)[]) {
  return {
    busy: pending,
    errors: [...new Set(errors.filter((error): error is string => Boolean(error)))],
  };
}

export function resolveListState(
  options: {
    rowsCount: number; // 请求交接期间可继续显示的真实行数。
    hasSnapshot: boolean; // 成功空快照与尚未收到基线分别处理。
    pending: boolean; // HTTP请求或TCP基线交接尚未完成。
    blockedText?: string; // 业务提供未选择、未联动等不可请求原因。
    errors: (string | null | undefined)[]; // 已格式化的可观察错误。
  },
  labels: { loading: string; empty: string }, // 业务只提供对象名称对应的文案。
) {
  const { busy, errors } = listActivity(!options.blockedText && options.pending, options.errors);
  let emptyText: string | undefined; // 已有真实行时始终保留表格。
  if (options.rowsCount === 0) {
    if (options.blockedText)
      emptyText = options.blockedText; // 未选择先显示具体业务原因。
    else if (errors.length > 0)
      emptyText = undefined; // 错误由统一状态栏展示，不同时声明无数据。
    else if (busy || !options.hasSnapshot)
      emptyText = labels.loading; // 交接未完成的空快照仍为加载态。
    else emptyText = labels.empty; // 成功且无记录才展示空列表。
  }
  return { busy, errors, emptyText }; // 两个组件共用状态优先级和旧行情保留规则。
}
export function resolveListColumnLabel(column: ListColumn, titles: readonly string[]) {
  return column.titleIndex === undefined ? column.label : titles[column.titleIndex] || column.label;
} // 空动态标题回退到已确认的默认标题。
export function resolveListHeaderLines(column: ListColumn, label: string): readonly string[] {
  const forecast = /^(\d{4}年)(平均PE|预测净利润|动态预测PE)$/.exec(label); // 年份与指标分行。
  if (forecast) return [forecast[1]!, forecast[2]!];
  const suffix = "机构增仓";
  if (label.endsWith(suffix) && label.length > suffix.length)
    return [label.slice(0, -suffix.length), suffix];
  if (label !== column.label) return [label]; // 未知动态标题完整展示。
  return column.headerLines ?? [label];
}
export function listValueTone(directional: boolean | undefined, value: number) {
  if (!directional) return "neutral";
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "flat"; // 零值不按缺值处理。
}
