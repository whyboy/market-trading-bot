import { z } from "zod";
import { brokerDecimalSchema, brokerPositionsSchema } from "./broker";
import { brokerPositionSummarySchema, brokerRecordsSchema } from "./broker-query";

/** One complete source read supplies every holdings consumer. */
export const brokerHoldingsSchema = z
  .object({
    sessionId: z.uuid(),
    receivedAt: z.number().int().positive(),
    positions: brokerPositionsSchema,
    summary: brokerPositionSummarySchema.extend({
      marketValue: brokerDecimalSchema.nullable(),
    }),
    recordPages: z.array(brokerRecordsSchema).min(1).max(10),
  })
  .superRefine((snapshot, context) => {
    const parts = [snapshot.positions, snapshot.summary, ...snapshot.recordPages];
    if (
      parts.some(
        (part) => part.sessionId !== snapshot.sessionId || part.receivedAt !== snapshot.receivedAt,
      ) ||
      snapshot.recordPages.some(
        (page) => page.scope.kind !== "positions" || page.nextCursor !== null,
      )
    )
      context.addIssue({ code: "custom", message: "持仓快照的会话、时间或记录范围不一致。" });
  });
export const brokerHoldingsEventSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("snapshot"), sessionId: z.uuid(), snapshot: brokerHoldingsSchema }),
    z.object({ kind: z.literal("error"), sessionId: z.uuid(), message: z.string().max(300) }),
  ])
  .superRefine((event, context) => {
    if (event.kind === "snapshot" && event.snapshot.sessionId !== event.sessionId)
      context.addIssue({ code: "custom", message: "持仓通知的会话不一致。" });
  });
export type BrokerHoldings = z.infer<typeof brokerHoldingsSchema>;
export type BrokerHoldingsEvent = z.infer<typeof brokerHoldingsEventSchema>;
