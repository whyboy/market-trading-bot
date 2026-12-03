import { z } from "zod";
import type { BrokerHoldings } from "./broker-holdings";
import { brokerTradingActions, type BrokerTradingApi } from "./broker-trading";
import { brokerQueryActions, type BrokerQueryApi } from "./broker-query";
import type { BrokerRefreshApi } from "./broker-refresh";

const text = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !value.includes("\0"));
export const brokerLoginSchema = z
  .object({
    account: z
      .string()
      .trim()
      .regex(/^\d{4,32}$/),
    password: text,
  })
  .strict();
export const brokerSessionRequestSchema = z
  .object({ sessionId: z.string().uuid(), queryId: z.string().uuid().optional() })
  .strict();
export const brokerStatusSchema = z.object({
  broker: z.literal("guojin"),
  phase: z.enum(["signedOut", "authenticating", "ready", "disconnected"]),
  sessionId: z.string().uuid().nullable(),
  accountMasked: z.string().nullable(),
  clientName: z.string().max(256).nullable().optional(),
  companyName: z.string().max(256).nullable().optional(),
  message: z.string().nullable(),
  resumeBlocked: z.boolean().optional(),
  capabilities: z.object({
    login: z.literal(true),
    funds: z.literal(true),
    positions: z.literal(true),
    orders: z.boolean(),
  }),
});
// Preserve decimal precision; missing source values stay null, never synthetic zero.
export const brokerDecimalSchema = z
  .string()
  .max(64)
  .regex(/^-?\d+(?:\.\d+)?$/);
export const brokerFundsSchema = z.object({
  sessionId: z.string().uuid(),
  receivedAt: z.number().int().positive(),
  currency: z.literal("CNY"),
  totalAssets: brokerDecimalSchema,
  cashBalance: brokerDecimalSchema,
  availableCash: brokerDecimalSchema,
  withdrawableCash: brokerDecimalSchema.nullable(),
  marketValue: brokerDecimalSchema.nullable(),
  frozenCash: brokerDecimalSchema.nullable(),
});
export const brokerPositionsSchema = z.object({
  sessionId: z.string().uuid(),
  receivedAt: z.number().int().positive(),
  complete: z.literal(true),
  pages: z.number().int().min(1).max(10),
  positions: z
    .array(
      z.object({
        exchangeCode: text,
        // Missing legacy/source holder identity is unknown, never matched across accounts.
        stockAccount: text.nullish(),
        currencyCode: z.string().max(16).nullable(),
        stockType: z.string().max(32).nullable(),
        stockCode: text,
        stockName: z.string().max(256),
        quantity: brokerDecimalSchema,
        dayStartQuantity: brokerDecimalSchema.optional(),
        availableQuantity: brokerDecimalSchema,
        costPrice: brokerDecimalSchema.nullable(),
        lastPrice: brokerDecimalSchema.nullable(),
        marketValue: brokerDecimalSchema.nullable(),
        profit: brokerDecimalSchema.nullable(),
      }),
    )
    .max(10000),
});
export const brokerRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z
    .object({
      action: z.literal("login"),
      credentials: brokerLoginSchema,
      idleLockEnabled: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal("logout") }).strict(),
  z.object({ action: z.literal("funds"), ...brokerSessionRequestSchema.shape }).strict(),
  z.object({ action: z.literal("positions"), ...brokerSessionRequestSchema.shape }).strict(),
  z.object({ action: z.literal("holdings"), ...brokerSessionRequestSchema.shape }).strict(),
  ...brokerTradingActions,
  ...brokerQueryActions,
]);
export type BrokerRequest = z.infer<typeof brokerRequestSchema>;
export const brokerInvokeResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("success"), value: z.unknown() }).strict(),
  z.object({ status: z.literal("cancelled") }).strict(),
  z.object({ status: z.literal("error"), message: z.string() }).strict(),
]);
export type BrokerInvokeResult = z.infer<typeof brokerInvokeResultSchema>;
export type BrokerLogin = z.infer<typeof brokerLoginSchema>;
export type BrokerStatus = z.infer<typeof brokerStatusSchema>;
export type BrokerFunds = z.infer<typeof brokerFundsSchema>;
export type BrokerPositions = z.infer<typeof brokerPositionsSchema>;
export type BrokerSessionRequest = z.infer<typeof brokerSessionRequestSchema>;
export interface BrokerApi extends BrokerTradingApi, BrokerQueryApi, BrokerRefreshApi {
  holdings(request: BrokerSessionRequest): Promise<BrokerHoldings>;
  status(): Promise<BrokerStatus>;
  login(credentials: BrokerLogin): Promise<BrokerStatus>;
  logout(): Promise<BrokerStatus>;
  funds(request: BrokerSessionRequest): Promise<BrokerFunds>;
  positions(request: BrokerSessionRequest): Promise<BrokerPositions>;
}
