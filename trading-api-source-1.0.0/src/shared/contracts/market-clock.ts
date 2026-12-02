import { z } from "zod";

export const marketClockSourceSchema = z.enum(["calibrated", "system"]);
export type MarketClockSource = z.infer<typeof marketClockSourceSchema>;

export const marketClockSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  calibratedTime: z.number().positive().max(8.64e15).nullable(),
});
export type MarketClockSnapshot = z.infer<typeof marketClockSnapshotSchema>;

export const SYSTEM_MARKET_CLOCK: MarketClockSnapshot = { revision: 0, calibratedTime: null };
