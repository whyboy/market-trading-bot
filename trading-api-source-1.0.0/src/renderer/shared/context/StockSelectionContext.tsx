import { createContext, useContext } from "react";

export interface SelectedStock {
  code: string;
  name: string;
  tradeSide?: "buy" | "sell";
  seq: number;
}

export interface StockSelectionContextValue {
  selection: SelectedStock | null;
  selectStock: (stock: { code: string; name: string; tradeSide?: "buy" | "sell" }) => void;
}

export const StockSelectionContext = createContext<StockSelectionContextValue>({
  selection: null,
  selectStock: () => {},
});

export function useSelectedStock() {
  return useContext(StockSelectionContext);
}
