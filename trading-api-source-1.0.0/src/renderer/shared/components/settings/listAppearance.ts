import { createPreviewStore } from "./previewStore"; // 公共实例隔离预览。
import type { ListSettings } from "../../../../shared/domain/listTable"; // 两种列表共用尺寸字段。
type AppearancePreview = Pick<ListSettings, "scalePercent" | "headerGap" | "columnWidths"> & {
  onColumnWidthsChange?: (widths: ListSettings["columnWidths"]) => void; // 设置窗口接收表格拖拽，只更新草稿。
}; // 仅临时预览尺寸。
const store = createPreviewStore<AppearancePreview>(); // 实例ID隔离。
export const setPreviewAppearance = store.set; // 修改草稿。
export const clearPreviewAppearance = store.clear; // 取消或卸载回滚。
export const getPreviewAppearance = store.get; // 提交拖拽时读取当前预览，关闭后不恢复旧草稿。
export const usePreviewAppearance = store.usePreview; // 订阅尺寸。
