import { brokerAccountStatusSchema, type BrokerAccountApi } from "@shared/contracts/broker-account";

export const brokerAccountService: BrokerAccountApi = {
  status: async () =>
    brokerAccountStatusSchema.parse(await window.tradingApi.brokerAccount.status()),
  login: async (credentials) =>
    brokerAccountStatusSchema.parse(await window.tradingApi.brokerAccount.login(credentials)),
  logout: async () =>
    brokerAccountStatusSchema.parse(await window.tradingApi.brokerAccount.logout()),
  preferences: async (preferences) =>
    brokerAccountStatusSchema.parse(await window.tradingApi.brokerAccount.preferences(preferences)),
  revealPassword: (account) => window.tradingApi.brokerAccount.revealPassword(account),
};
