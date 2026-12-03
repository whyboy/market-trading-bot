import { z } from "zod";
import { brokerCancelTargetSchema } from "./broker-trading";

export const brokerQueryKinds = [
  "positions",
  "todayOrders",
  "todayTrades",
  "historyOrders",
  "historyTrades",
  "closedPositions",
  "cashFlows",
  "taxPending",
  "taxOverdue",
  "taxPaid",
  "bankTransfers",
] as const;
const date = z.iso.date();
const text = z
  .string()
  .max(256)
  .refine((value) => !/\p{Cc}/u.test(value));
const amount = z
  .string()
  .max(32)
  .regex(/^-?\d+(?:\.\d+)?$/);
const session = { sessionId: z.string().uuid() };
const query = { ...session, queryId: z.string().uuid() };
const snapshot = { ...session, receivedAt: z.number().int().positive() };

export const brokerQueryScopeSchema = z
  .object({
    kind: z.enum(brokerQueryKinds),
    startDate: date.nullable(),
    endDate: date.nullable(),
    stockCode: z.string().regex(/^(?:\d{6})?$/),
    currency: z.enum(["0", "1", "2"]),
    cardId: z.string().max(128).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const dated = [
      "historyOrders",
      "historyTrades",
      "closedPositions",
      "cashFlows",
      "taxOverdue",
      "taxPaid",
      "bankTransfers",
    ].includes(value.kind);
    if (dated && (!value.startDate || !value.endDate)) {
      context.addIssue({ code: "custom", message: "请选择查询起止日期。" });
      return;
    }
    if (!value.startDate || !value.endDate) return;
    const days = (Date.parse(value.endDate) - Date.parse(value.startDate)) / 86_400_000;
    if (days < 0) context.addIssue({ code: "custom", message: "起始日期不能晚于结束日期。" });
    if (
      (["historyOrders", "historyTrades"].includes(value.kind) && days > 100) ||
      (value.kind === "cashFlows" && days > 99)
    )
      context.addIssue({ code: "custom", message: "查询区间不能超过100天。" });
    if (value.kind === "bankTransfers" && value.startDate.slice(0, 7) !== value.endDate.slice(0, 7))
      context.addIssue({ code: "custom", message: "转账流水按月查询，请选择同一月份。" });
  });
export const brokerRecordsRequestSchema = z
  .object({
    ...query,
    scope: brokerQueryScopeSchema,
    cursor: z.string().max(4096).nullable(),
  })
  .strict();
export const brokerRecordColumnSchema = z.object({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/),
  label: text,
  format: z.enum(["text", "date", "time", "number", "money", "price", "profit", "percent"]),
});
export const brokerRecordsSchema = z
  .object({
    ...snapshot,
    scope: brokerQueryScopeSchema,
    columns: z.array(brokerRecordColumnSchema).min(1).max(32),
    rows: z
      .array(
        z.object({
          id: z.string().min(1).max(256),
          cells: z.record(z.string().max(48), text.nullable()),
          tradeSide: z.enum(["buy", "sell"]).nullable().optional(),
          cancelTarget: brokerCancelTargetSchema.nullable().optional(),
        }),
      )
      .max(1000),
    nextCursor: z.string().max(4096).nullable(),
    note: z.string().max(256).nullable(),
  })
  .superRefine((result, context) => {
    const keys = new Set(result.columns.map((column) => column.id));
    if (
      keys.size !== result.columns.length ||
      result.rows.some(
        (row) =>
          Object.keys(row.cells).length !== keys.size ||
          Object.keys(row.cells).some((key) => !keys.has(key)),
      )
    )
      context.addIssue({ code: "custom", message: "查询列与数据字段不匹配。" });
  });

export const brokerBankCardsRequestSchema = z.object(query).strict();
export const brokerPositionSummaryRequestSchema = z.object(query).strict();
export const brokerPositionSummarySchema = z.object({
  ...snapshot,
  currency: z.literal("CNY"),
  holdingProfit: amount.nullable(),
  todayProfit: amount.nullable(),
  note: text.nullable(),
});
export const brokerBankCardsSchema = z.object({
  ...snapshot,
  cards: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        bankName: text,
        accountMasked: text,
        currency: z.enum(["0", "1", "2"]),
        primary: z.boolean(),
        queryPassword: z.enum(["none", "bank", "fund", "unsupported"]),
        depositPassword: z.enum(["none", "bank", "fund", "unsupported"]),
        withdrawPassword: z.enum(["none", "bank", "fund", "unsupported"]),
        transferHours: text,
        queryPasswordLabel: text,
        depositPasswordLabel: text,
        withdrawPasswordLabel: text,
        queryUnavailableReason: text.nullable(),
        transferUnavailableReason: text.nullable(),
      }),
    )
    .max(100),
});
export const brokerBankBalanceRequestSchema = z
  .object({
    ...query,
    cardId: z.string().min(1).max(128),
    password: z
      .string()
      .max(128)
      .refine((value) => !/\p{Cc}/u.test(value)),
  })
  .strict();
export const brokerBankBalanceSchema = z.object({
  ...snapshot,
  cardId: z.string().min(1).max(128),
  balance: amount,
  currency: z.enum(["0", "1", "2"]),
});
export const brokerBankFundsRequestSchema = z
  .object({ ...query, cardId: z.string().min(1).max(128) })
  .strict();
export const brokerBankFundsSchema = z.object({
  ...snapshot,
  cardId: z.string().min(1).max(128),
  availableCash: amount.nullable(),
  withdrawableCash: amount,
  currency: z.enum(["0", "1", "2"]),
});
export const brokerBankTransferSchema = z
  .object({
    ...session,
    clientRequestId: z.string().uuid(),
    cardId: z.string().min(1).max(128),
    direction: z.enum(["bankToBroker", "brokerToBank"]),
    amount: z
      .string()
      .regex(/^\d{1,12}(?:\.\d{1,2})?$/)
      .refine((value) => /[1-9]/.test(value)),
    password: z
      .string()
      .max(128)
      .refine((value) => !/\p{Cc}/u.test(value)),
    confirmed: z.literal(true),
  })
  .strict();
export const brokerBankTransferResultSchema = z
  .object({
    ...snapshot,
    clientRequestId: z.string().uuid(),
    outcome: z.enum(["accepted", "rejected", "unknown"]),
    serialNo: text.nullable(),
    message: z.string().max(512),
  })
  .refine(
    (value) => value.outcome !== "accepted" || (!!value.serialNo && !/^0+$/.test(value.serialNo)),
    "转账回执缺少有效流水号。",
  );

export const brokerQueryActions = [
  brokerPositionSummaryRequestSchema.extend({ action: z.literal("positionSummary") }),
  brokerRecordsRequestSchema.extend({ action: z.literal("records") }),
  brokerBankCardsRequestSchema.extend({ action: z.literal("bankCards") }),
  brokerBankBalanceRequestSchema.extend({ action: z.literal("bankBalance") }),
  brokerBankFundsRequestSchema.extend({ action: z.literal("bankFunds") }),
  brokerBankTransferSchema.extend({ action: z.literal("bankTransfer") }),
] as const;
export type BrokerQueryKind = (typeof brokerQueryKinds)[number];
export type BrokerPositionSummaryRequest = z.infer<typeof brokerPositionSummaryRequestSchema>;
export type BrokerPositionSummary = z.infer<typeof brokerPositionSummarySchema>;
export type BrokerQueryScope = z.infer<typeof brokerQueryScopeSchema>;
export type BrokerRecordsRequest = z.infer<typeof brokerRecordsRequestSchema>;
export type BrokerRecords = z.infer<typeof brokerRecordsSchema>;
export type BrokerRecordColumn = z.infer<typeof brokerRecordColumnSchema>;
export type BrokerBankCardsRequest = z.infer<typeof brokerBankCardsRequestSchema>;
export type BrokerBankCards = z.infer<typeof brokerBankCardsSchema>;
export type BrokerBankBalanceRequest = z.infer<typeof brokerBankBalanceRequestSchema>;
export type BrokerBankBalance = z.infer<typeof brokerBankBalanceSchema>;
export type BrokerBankFundsRequest = z.infer<typeof brokerBankFundsRequestSchema>;
export type BrokerBankFunds = z.infer<typeof brokerBankFundsSchema>;
export type BrokerBankTransfer = z.infer<typeof brokerBankTransferSchema>;
export type BrokerBankTransferResult = z.infer<typeof brokerBankTransferResultSchema>;
export interface BrokerQueryApi {
  positionSummary(request: BrokerPositionSummaryRequest): Promise<BrokerPositionSummary>;
  records(request: BrokerRecordsRequest): Promise<BrokerRecords>;
  bankCards(request: BrokerBankCardsRequest): Promise<BrokerBankCards>;
  bankBalance(request: BrokerBankBalanceRequest): Promise<BrokerBankBalance>;
  bankFunds(request: BrokerBankFundsRequest): Promise<BrokerBankFunds>;
  bankTransfer(request: BrokerBankTransfer): Promise<BrokerBankTransferResult>;
}
