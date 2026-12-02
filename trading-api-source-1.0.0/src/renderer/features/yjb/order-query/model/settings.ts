import { normalizeRecordPages } from "./recordColumns";
import { z } from "zod";
import { normalizeComponentLink } from "@shared/domain/componentLink";
import {
  DEFAULT_HEADER_GAP,
  MIN_HEADER_GAP,
  MAX_HEADER_GAP,
  MIN_COLUMN_WIDTH,
  LIST_SCALE_PERCENT,
} from "@shared/domain/listSettings";
export const queryTabs = [
  { value: "positions", label: "持仓" },
  { value: "cancelOrders", label: "撤单" },
  { value: "todayOrders", label: "当日委托" },
  { value: "todayTrades", label: "当日成交" },
  { value: "historyOrders", label: "历史委托" },
  { value: "historyTrades", label: "历史成交" },
  { value: "closedPositions", label: "已清仓" },
  { value: "cashFlows", label: "普通资金流水" },
  { value: "taxPending", label: "股息红利税扣缴" },
  { value: "bank", label: "银证转账" },
] as const;
export type QueryTab = (typeof queryTabs)[number]["value"];
const schema = z.object({
  navigationPosition: z.enum(["top", "left"]).catch("top"),
  scalePercent: z.number().int().min(LIST_SCALE_PERCENT.min).max(LIST_SCALE_PERCENT.max),
  initialTab: z.enum(queryTabs.map((tab) => tab.value)),
  skipCancelConfirmation: z.boolean().default(false),
  tableColumns: z.record(z.string(), z.unknown()).default({}),
  headerGap: z.number().min(MIN_HEADER_GAP).max(MAX_HEADER_GAP).default(DEFAULT_HEADER_GAP),
  columnWidths: z.record(z.string(), z.number().min(MIN_COLUMN_WIDTH).optional()).default({}),
});
export type OrderQuerySettings = ReturnType<typeof parseOrderQuerySettings>;
export const createDefaultOrderQuerySettings = () => ({
  navigationPosition: "top" as "top" | "left",
  scalePercent: LIST_SCALE_PERCENT.default,
  initialTab: "positions" as const,
  skipCancelConfirmation: false,
  tableColumns: normalizeRecordPages({}),
  headerGap: MIN_HEADER_GAP,
  columnWidths: {} as Partial<Record<string, number>>,
});
export const parseOrderQuerySettings = (value: unknown) => {
  const parsed = schema.parse(value);
  return {
    ...parsed,
    ...normalizeComponentLink(value),
    tableColumns: normalizeRecordPages(parsed.tableColumns),
  };
};
