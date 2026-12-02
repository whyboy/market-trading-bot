import { DEFAULT_HEADER_GAP } from "@shared/domain/listSettings";
import {
  LIST_ROW_NUMBER_BASE_WIDTH,
  listRowNumberColumn,
  type ListSettings,
} from "@shared/domain/listTable";

export type QueryColumnLayout = Pick<ListSettings, "headerGap" | "columnWidths"> & {
  onColumnWidthChange: (id: string, width: number) => void;
  onColumnWidthCommit: (id: string, width: number) => void;
  onColumnWidthReset: (id: string) => void;
};

/** 各页签沿用同一基础列宽与项目的双侧间距计算。 */
export function defaultRecordColumnWidth(id: string, gap = DEFAULT_HEADER_GAP) {
  if (id === listRowNumberColumn.id) return LIST_ROW_NUMBER_BASE_WIDTH + gap * 2;
  const base =
    id === "quickActions"
      ? 200
      : id === "stockName" || id === "businessName" || id === "bankName"
        ? 110
        : id === "profit"
          ? 160
          : id === "remark"
            ? 200
            : /date$/i.test(id) || id === "entrustNo" || id === "businessNo" || id === "serialNo"
              ? 100
              : id === "amount" || id === "settlement" || id === "marketValue" || id === "balance"
                ? 96
                : id === "cancelAction"
                  ? 86
                  : id === "reenterAction"
                    ? 86
                    : 68;
  return base + gap * 2;
}
