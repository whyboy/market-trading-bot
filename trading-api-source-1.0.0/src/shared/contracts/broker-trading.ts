import { z } from "zod";

const text = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      !/\s/.test(value) &&
      [...value].every(
        (character) => character.charCodeAt(0) > 31 && character.charCodeAt(0) !== 127,
      ),
  );
export const brokerEntrustNoSchema = text.refine((value) => !/^0+$/.test(value));
const decimal = z
  .string()
  .max(32)
  .regex(/^\d+(?:\.\d+)?$/);
const positiveDecimal = decimal.refine((value) => /[1-9]/.test(value), "价格须大于零。");
const quantity = z.string().regex(/^[1-9]\d{0,11}$/, "数量须为正整数。");
const session = { sessionId: z.string().uuid() };
const query = { ...session, queryId: z.string().uuid() };
export const brokerInstrumentSchema = z.object({
  exchangeCode: z.enum(["1", "2", "9"]),
  stockCode: z.string().regex(/^\d{6}$/),
});
export const brokerShareholdersRequestSchema = z.object(query).strict();
export const brokerOrderAccountsRequestSchema = z
  .object({
    ...query,
    stockCode: brokerInstrumentSchema.shape.stockCode,
  })
  .strict();
export const brokerCapacityRequestSchema = z
  .object({
    ...query,
    ...brokerInstrumentSchema.shape,
    stockAccount: text,
    side: z.enum(["buy", "sell"]),
    price: positiveDecimal,
  })
  .strict();
export const brokerOrdersRequestSchema = z.object(query).strict();
export const brokerSubmitOrderSchema = z
  .object({
    ...session,
    ...brokerInstrumentSchema.shape,
    clientRequestId: z.string().uuid(),
    stockAccount: text,
    side: z.enum(["buy", "sell"]),
    orderType: z.literal("limit"),
    usePreparedSecurity: z.literal(true).optional(),
    price: positiveDecimal,
    quantity,
    confirmed: z.literal(true),
  })
  .strict();
export const brokerCancelQuerySchema = z.object({ queryId: z.string().uuid() }).strict();
const snapshot = { ...session, receivedAt: z.number().int().positive() };
export const brokerOrderRulesSchema = z.object({
  stockType: text,
  priceTick: positiveDecimal,
  quantityUnit: quantity,
  minimumBuyQuantity: quantity,
});
export type BrokerOrderRules = z.infer<typeof brokerOrderRulesSchema>;
export const brokerOrderAccountsSchema = z
  .object({
    ...snapshot,
    stockCode: brokerInstrumentSchema.shape.stockCode,
    selection: z
      .object({
        exchangeCode: brokerInstrumentSchema.shape.exchangeCode,
        stockName: z.string().min(1).max(256),
        buyStockAccount: text,
        sellStockAccount: text,
        // Older snapshots can lack rules; they must not be used for local quantity calculation.
        rules: brokerOrderRulesSchema.optional(),
      })
      .nullable(),
    message: z.string().min(1).max(512).nullable(),
  })
  .refine((value) => (value.selection === null) !== (value.message === null));
export const brokerShareholdersSchema = z.object({
  ...snapshot,
  accounts: z
    .array(
      z.object({
        exchangeCode: text,
        stockAccount: text,
        name: z.string().max(128),
      }),
    )
    .max(999),
});
export const brokerCapacitySchema = z.object({
  ...snapshot,
  ...brokerInstrumentSchema.shape,
  stockAccount: text,
  side: z.enum(["buy", "sell"]),
  price: positiveDecimal,
  maxQuantity: decimal,
  singleOrderLimit: positiveDecimal.nullable(),
  stockName: z.string().min(1).max(256),
  ...brokerOrderRulesSchema.shape,
});
export const brokerOrderSchema = z.object({
  entrustNo: text,
  exchangeCode: text,
  stockAccount: text,
  stockCode: text,
  stockName: z.string().max(256),
  side: z.enum(["buy", "sell"]).nullable(),
  price: decimal,
  quantity: decimal,
  filledQuantity: decimal,
  cancelledQuantity: decimal.nullable(),
  cancellationState: z.enum(["partial", "full"]).nullable(),
  revocable: z.boolean().optional(),
  executionStatus: z.enum(["filled", "cancelled", "rejected", "open"]).optional(),
  entrustDate: z.string().max(32).nullable(),
  entrustTime: z.string().max(32).nullable(),
});
export const brokerCancelTargetSchema = brokerOrderSchema
  .pick({
    entrustNo: true,
    exchangeCode: true,
    stockAccount: true,
    stockCode: true,
    stockName: true,
    side: true,
    price: true,
    quantity: true,
    filledQuantity: true,
    entrustDate: true,
  })
  .extend({
    entrustNo: brokerEntrustNoSchema,
    exchangeCode: brokerInstrumentSchema.shape.exchangeCode,
    stockCode: brokerInstrumentSchema.shape.stockCode,
    side: z.enum(["buy", "sell"]),
    entrustDate: z.string().regex(/^\d{8}$/),
  })
  .strict()
  .refine(
    (target) => target.exchangeCode !== "9" || target.stockCode.startsWith("92"),
    "市场 9 仅支持北交所 92 证券。",
  );
export const brokerCancelOrderSchema = z
  .object({
    ...session,
    clientRequestId: z.string().uuid(),
    target: brokerCancelTargetSchema,
    usePreparedTargets: z.literal(true).optional(),
    confirmed: z.literal(true),
  })
  .strict();
export const brokerCancelOrderResultSchema = z.object({
  ...snapshot,
  clientRequestId: z.string().uuid(),
  target: brokerCancelTargetSchema,
  outcome: z.enum(["accepted", "rejected", "unknown"]),
  message: z.string().max(512),
});
export const brokerCancelOrdersSchema = z
  .object({
    ...session,
    clientRequestId: z.string().uuid(),
    usePreparedTargets: z.literal(true).optional(),
    targets: z
      .array(brokerCancelTargetSchema)
      .min(1)
      .max(999)
      .refine(
        (targets) =>
          new Set(
            targets.map((target) =>
              JSON.stringify([
                target.exchangeCode,
                target.stockAccount,
                target.entrustDate,
                target.entrustNo,
              ]),
            ),
          ).size === targets.length,
        "批量撤单不能包含重复委托。",
      ),
    confirmed: z.literal(true),
  })
  .strict();
export const brokerCancelOrdersResultSchema = z
  .object({
    ...snapshot,
    clientRequestId: z.string().uuid(),
    results: z.array(brokerCancelOrderResultSchema).min(1).max(999),
  })
  .refine(
    (value) =>
      value.results.every(
        (result) =>
          result.sessionId === value.sessionId && result.clientRequestId === value.clientRequestId,
      ),
    "批量撤单回执身份不一致。",
  );
export type BrokerCancelOrders = z.infer<typeof brokerCancelOrdersSchema>;
export type BrokerCancelOrdersResult = z.infer<typeof brokerCancelOrdersResultSchema>;
export const brokerOrdersSchema = z.object({
  ...snapshot,
  complete: z.literal(true),
  pages: z.number().int().min(1).max(10),
  orders: z.array(brokerOrderSchema).max(10000),
});
export const brokerWriteResultSchema = z
  .object({
    ...snapshot,
    clientRequestId: z.string().uuid(),
    outcome: z.enum(["accepted", "rejected", "unknown"]),
    entrustNo: brokerEntrustNoSchema.nullable(),
    message: z.string().max(512),
  })
  .refine(
    (value) =>
      value.outcome === "accepted"
        ? value.entrustNo !== null && !/^0+$/.test(value.entrustNo)
        : value.entrustNo === null,
    "委托结果与编号不一致。",
  );
export const brokerTradingActions = [
  brokerShareholdersRequestSchema.extend({ action: z.literal("shareholders") }),
  brokerOrderAccountsRequestSchema.extend({ action: z.literal("orderAccounts") }),
  brokerCapacityRequestSchema.extend({ action: z.literal("capacity") }),
  brokerOrdersRequestSchema.extend({ action: z.literal("orders") }),
  brokerSubmitOrderSchema.extend({ action: z.literal("submitOrder") }),
  brokerCancelOrderSchema.extend({ action: z.literal("cancelOrder") }),
  brokerCancelOrdersSchema.extend({ action: z.literal("cancelOrders") }),
  brokerCancelQuerySchema.extend({ action: z.literal("cancelQuery") }),
] as const;
export type BrokerShareholdersRequest = z.infer<typeof brokerShareholdersRequestSchema>;
export type BrokerOrderAccountsRequest = z.infer<typeof brokerOrderAccountsRequestSchema>;
export type BrokerOrderAccounts = z.infer<typeof brokerOrderAccountsSchema>;
export type BrokerCapacityRequest = z.infer<typeof brokerCapacityRequestSchema>;
export type BrokerOrdersRequest = z.infer<typeof brokerOrdersRequestSchema>;
export type BrokerSubmitOrder = z.infer<typeof brokerSubmitOrderSchema>;
export type BrokerShareholders = z.infer<typeof brokerShareholdersSchema>;
export type BrokerCapacity = z.infer<typeof brokerCapacitySchema>;
export type BrokerOrders = z.infer<typeof brokerOrdersSchema>;
export type BrokerOrder = z.infer<typeof brokerOrderSchema>;
export type BrokerWriteResult = z.infer<typeof brokerWriteResultSchema>;
export type BrokerCancelTarget = z.infer<typeof brokerCancelTargetSchema>;
export type BrokerCancelOrder = z.infer<typeof brokerCancelOrderSchema>;
export type BrokerCancelOrderResult = z.infer<typeof brokerCancelOrderResultSchema>;
export interface BrokerTradingApi {
  orderAccounts(request: BrokerOrderAccountsRequest): Promise<BrokerOrderAccounts>;
  shareholders(request: BrokerShareholdersRequest): Promise<BrokerShareholders>;
  capacity(request: BrokerCapacityRequest): Promise<BrokerCapacity>;
  orders(request: BrokerOrdersRequest): Promise<BrokerOrders>;
  submitOrder(request: BrokerSubmitOrder): Promise<BrokerWriteResult>;
  cancelOrder(request: BrokerCancelOrder): Promise<BrokerCancelOrderResult>;
  cancelOrders(request: BrokerCancelOrders): Promise<BrokerCancelOrdersResult>;
  cancelQuery(request: { queryId: string }): Promise<void>;
}
