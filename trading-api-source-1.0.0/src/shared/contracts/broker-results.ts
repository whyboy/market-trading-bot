import { brokerHoldingsSchema } from "./broker-holdings";
import { brokerFundsSchema, brokerPositionsSchema } from "./broker";
import {
  brokerShareholdersSchema,
  brokerOrderAccountsSchema,
  brokerCapacitySchema,
  brokerOrdersSchema,
  brokerWriteResultSchema,
  brokerCancelOrderResultSchema,
  brokerCancelOrdersResultSchema,
} from "./broker-trading";
import {
  brokerRecordsSchema,
  brokerBankCardsSchema,
  brokerBankBalanceSchema,
  brokerBankFundsSchema,
  brokerBankTransferResultSchema,
  brokerPositionSummarySchema,
} from "./broker-query";

export const brokerResultSchemas = {
  holdings: brokerHoldingsSchema,
  funds: brokerFundsSchema,
  positions: brokerPositionsSchema,
  shareholders: brokerShareholdersSchema,
  orderAccounts: brokerOrderAccountsSchema,
  capacity: brokerCapacitySchema,
  orders: brokerOrdersSchema,
  submitOrder: brokerWriteResultSchema,
  cancelOrder: brokerCancelOrderResultSchema,
  cancelOrders: brokerCancelOrdersResultSchema,
  positionSummary: brokerPositionSummarySchema,
  records: brokerRecordsSchema,
  bankCards: brokerBankCardsSchema,
  bankBalance: brokerBankBalanceSchema,
  bankFunds: brokerBankFundsSchema,
  bankTransfer: brokerBankTransferResultSchema,
};
