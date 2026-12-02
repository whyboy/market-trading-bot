import { DEFAULT_TRADE_SOUNDS, tradeSoundSettingsSchema } from "@shared/domain/tradeSounds";
import {
  DEFAULT_HEADER_GAP,
  MIN_HEADER_GAP,
  MAX_HEADER_GAP,
  MIN_COLUMN_WIDTH,
} from "@shared/domain/listSettings";
import { normalizeCompactCancelColumns } from "../../order-query/model/recordColumns";
import { z } from "zod";
import { normalizeComponentLink } from "@shared/domain/componentLink";
export const layouts = [
  { value: "tabs", label: "买卖切换" },
  { value: "vertical", label: "上买下卖" },
  { value: "horizontal", label: "左买右卖" },
] as const;
export const cancellationPositions = [
  { value: "hidden", label: "不显示" },
  { value: "below", label: "买卖下方" },
  { value: "above", label: "买卖上方" },
  { value: "left", label: "买卖左边" },
  { value: "right", label: "买卖右边" },
] as const;
const schema = z.object({
  tradeSounds: tradeSoundSettingsSchema.default(DEFAULT_TRADE_SOUNDS),
  layout: z.enum(["tabs", "vertical", "horizontal"]),
  scalePercent: z.number().int().min(50).max(200),
  quantityStep: z.enum(["1", "10", "100", "200"]),
  priceStep: z.enum(["0.001", "0.01", "0.1"]),
  skipOrderConfirmation: z.boolean().default(false),
  cancellationPosition: z.enum(["hidden", "below", "above", "left", "right"]).default("below"),
  skipCancelConfirmation: z.boolean().default(false),
  splitRatios: z
    .object({
      horizontal: z.number().min(0.05).max(0.95).default(0.4),
      vertical: z.number().min(0.05).max(0.95).default(0.45),
    })
    .default({ horizontal: 0.4, vertical: 0.45 }),
  headerGap: z.number().min(MIN_HEADER_GAP).max(MAX_HEADER_GAP).default(DEFAULT_HEADER_GAP),
  cancellationColumns: z.unknown().optional(),
  columnWidths: z.record(z.string(), z.number().min(MIN_COLUMN_WIDTH).optional()).default({}),
});
export function createDefaultBuySellSettings() {
  return {
    layout: "horizontal" as const,
    tradeSounds: { ...DEFAULT_TRADE_SOUNDS },
    scalePercent: 100,
    quantityStep: "100" as const,
    priceStep: "0.01" as const,
    skipOrderConfirmation: false,
    cancellationPosition: "below" as const,
    skipCancelConfirmation: false,
    splitRatios: { horizontal: 0.4, vertical: 0.42 },
    headerGap: DEFAULT_HEADER_GAP,
    cancellationColumns: normalizeCompactCancelColumns(),
    columnWidths: {} as Partial<Record<string, number>>,
  };
}
export function parseBuySellSettings(value: unknown) {
  const parsed = schema.parse(value);
  return {
    ...parsed,
    ...normalizeComponentLink(value),
    cancellationColumns: normalizeCompactCancelColumns(parsed.cancellationColumns),
  };
}
export type BuySellSettings = ReturnType<typeof parseBuySellSettings>;
