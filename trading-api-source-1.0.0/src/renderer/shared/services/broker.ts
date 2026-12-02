import { brokerHoldingsSchema } from "@shared/contracts/broker-holdings";
import {
  brokerStatusSchema,
  brokerFundsSchema,
  brokerPositionsSchema,
  type BrokerApi,
} from "@shared/contracts/broker";
import {
  brokerRecordsSchema,
  brokerBankCardsSchema,
  brokerBankBalanceSchema,
  brokerBankFundsSchema,
  brokerBankTransferResultSchema,
  brokerPositionSummarySchema,
} from "@shared/contracts/broker-query";
import {
  brokerShareholdersSchema,
  brokerOrderAccountsSchema,
  brokerCapacitySchema,
  brokerOrdersSchema,
  brokerWriteResultSchema,
  brokerCancelOrderResultSchema,
  brokerCancelOrdersResultSchema,
} from "@shared/contracts/broker-trading";

export const brokerService: BrokerApi = {
  setRefreshDemand: (sessionId, holdings) =>
    window.tradingApi.broker.setRefreshDemand(sessionId, holdings),
  holdings: async (request) =>
    brokerHoldingsSchema.parse(await window.tradingApi.broker.holdings(request)),
  onHoldingsChanged: (listener) => window.tradingApi.broker.onHoldingsChanged(listener),
  onDataChanged: (listener) => window.tradingApi.broker.onDataChanged(listener),
  onTradeFilled: (listener) => window.tradingApi.broker.onTradeFilled(listener),
  positionSummary: async (request) =>
    brokerPositionSummarySchema.parse(await window.tradingApi.broker.positionSummary(request)),
  cancelOrders: async (request) =>
    brokerCancelOrdersResultSchema.parse(await window.tradingApi.broker.cancelOrders(request)),
  cancelOrder: async (request) =>
    brokerCancelOrderResultSchema.parse(await window.tradingApi.broker.cancelOrder(request)),
  records: async (request) =>
    brokerRecordsSchema.parse(await window.tradingApi.broker.records(request)),
  bankCards: async (request) =>
    brokerBankCardsSchema.parse(await window.tradingApi.broker.bankCards(request)),
  bankBalance: async (request) =>
    brokerBankBalanceSchema.parse(await window.tradingApi.broker.bankBalance(request)),
  bankTransfer: async (request) =>
    brokerBankTransferResultSchema.parse(await window.tradingApi.broker.bankTransfer(request)),
  bankFunds: async (request) =>
    brokerBankFundsSchema.parse(await window.tradingApi.broker.bankFunds(request)),
  orderAccounts: async (request) =>
    brokerOrderAccountsSchema.parse(await window.tradingApi.broker.orderAccounts(request)),
  shareholders: async (request) =>
    brokerShareholdersSchema.parse(await window.tradingApi.broker.shareholders(request)),
  capacity: async (request) =>
    brokerCapacitySchema.parse(await window.tradingApi.broker.capacity(request)),
  orders: async (request) =>
    brokerOrdersSchema.parse(await window.tradingApi.broker.orders(request)),
  submitOrder: async (request) =>
    brokerWriteResultSchema.parse(await window.tradingApi.broker.submitOrder(request)),
  cancelQuery: (request) => window.tradingApi.broker.cancelQuery(request),
  status: async () => brokerStatusSchema.parse(await window.tradingApi.broker.status()),
  login: async (credentials) =>
    brokerStatusSchema.parse(await window.tradingApi.broker.login(credentials)),
  logout: async () => brokerStatusSchema.parse(await window.tradingApi.broker.logout()),
  funds: async (request) => brokerFundsSchema.parse(await window.tradingApi.broker.funds(request)),
  positions: async (request) =>
    brokerPositionsSchema.parse(await window.tradingApi.broker.positions(request)),
};
