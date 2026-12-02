import { createPreviewStore } from "../../../../shared/components/settings";
import type { BuySellSettings } from "../model/settings";

const store = createPreviewStore<
  BuySellSettings & {
    onColumnWidthsChange?: (widths: BuySellSettings["columnWidths"]) => void;
    onSplitRatiosChange?: (ratios: BuySellSettings["splitRatios"]) => void;
  }
>();
export const setBuySellPreview = store.set;
export const clearBuySellPreview = store.clear;
export const useBuySellPreview = store.usePreview;
export const getBuySellPreview = store.get;
