import { z } from "zod";
import type { BrokerHoldingsEvent } from "./broker-holdings";

export const brokerRefreshDemandSchema = z
  .object({ sessionId: z.uuid().nullable(), holdings: z.boolean().default(false) })
  .strict();
export const brokerDataChangedSchema = z.object({
  sessionId: z.uuid(),
  reason: z.enum(["trade", "transfer"]),
  stockCode: z
    .string()
    .regex(/^\d{6}$/)
    .nullable(),
});
export type BrokerDataChanged = z.infer<typeof brokerDataChangedSchema>;
export const brokerTradeFilledSchema = z.object({
  sessionId: z.uuid(),
  sides: z
    .array(z.enum(["buy", "sell"]))
    .min(1)
    .max(2),
});
export type BrokerTradeFilled = z.infer<typeof brokerTradeFilledSchema>;
export interface BrokerRefreshApi {
  setRefreshDemand(sessionId: string | null, holdings?: boolean): Promise<void>;
  onHoldingsChanged(listener: (event: BrokerHoldingsEvent) => void): () => void;
  onDataChanged(listener: (event: BrokerDataChanged) => void): () => void;
  onTradeFilled(listener: (event: BrokerTradeFilled) => void): () => void;
}
