import { createPreviewStore } from "../../../../shared/components/settings";
import type { OrderQuerySettings } from "../model/settings";

const store = createPreviewStore<
  OrderQuerySettings & {
    onColumnWidthsChange?: (widths: OrderQuerySettings["columnWidths"]) => void;
  }
>();
export const setOrderQueryPreview = store.set;
export const clearOrderQueryPreview = store.clear;
export const useOrderQueryPreview = store.usePreview;
export const getOrderQueryPreview = store.get;
