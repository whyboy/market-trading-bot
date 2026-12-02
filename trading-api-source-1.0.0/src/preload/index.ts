/// <reference lib="dom" />
import { contextBridge, ipcRenderer } from "electron";
import { z } from "zod";
import {
  brokerRequestSchema,
  brokerInvokeResultSchema,
  brokerStatusSchema,
  brokerFundsSchema,
  brokerPositionsSchema,
  type BrokerRequest,
} from "@shared/contracts/broker";
import {
  brokerAccountRequestSchema,
  brokerAccountStatusSchema,
} from "@shared/contracts/broker-account";
import { brokerHoldingsSchema, brokerHoldingsEventSchema } from "@shared/contracts/broker-holdings";
import {
  brokerRecordsSchema,
  brokerBankCardsSchema,
  brokerBankBalanceSchema,
  brokerBankFundsSchema,
  brokerBankTransferResultSchema,
  brokerPositionSummarySchema,
} from "@shared/contracts/broker-query";
import {
  brokerDataChangedSchema,
  brokerRefreshDemandSchema,
  brokerTradeFilledSchema,
} from "@shared/contracts/broker-refresh";
import {
  brokerShareholdersSchema,
  brokerOrderAccountsSchema,
  brokerCapacitySchema,
  brokerOrdersSchema,
  brokerWriteResultSchema,
  brokerCancelOrderResultSchema,
  brokerCancelOrdersResultSchema,
} from "@shared/contracts/broker-trading";
import { IPC, type DesktopApi } from "@shared/contracts/desktop";

// Apply Meme's default dark theme immediately to prevent white flash.
const applyTheme = () => {
  if (!document.documentElement) return false;
  document.documentElement.dataset.theme = "dark";
  return true;
};
if (!applyTheme()) {
  const observer = new MutationObserver(() => {
    if (applyTheme()) observer.disconnect();
  });
  observer.observe(document, { childList: true });
}

async function invokeBroker(request: BrokerRequest): Promise<unknown> {
  const result = brokerInvokeResultSchema.parse(
    await ipcRenderer.invoke(IPC.brokerInvoke, request),
  );
  if (result.status === "cancelled") throw new DOMException("券商查询已取消。", "AbortError");
  if (result.status === "error") throw new Error(result.message);
  return result.value;
}

const api: DesktopApi = {
  brokerAccount: {
    status: async () =>
      brokerAccountStatusSchema.parse(
        await ipcRenderer.invoke(IPC.brokerAccountInvoke, { action: "status" }),
      ),
    login: async (credentials) =>
      brokerAccountStatusSchema.parse(
        await ipcRenderer.invoke(
          IPC.brokerAccountInvoke,
          brokerAccountRequestSchema.parse({ action: "login", credentials }),
        ),
      ),
    logout: async () =>
      brokerAccountStatusSchema.parse(
        await ipcRenderer.invoke(IPC.brokerAccountInvoke, { action: "logout" }),
      ),
    preferences: async (preferences) =>
      brokerAccountStatusSchema.parse(
        await ipcRenderer.invoke(
          IPC.brokerAccountInvoke,
          brokerAccountRequestSchema.parse({ action: "preferences", preferences }),
        ),
      ),
    revealPassword: async (account) =>
      z
        .string()
        .parse(
          await ipcRenderer.invoke(
            IPC.brokerAccountInvoke,
            brokerAccountRequestSchema.parse({ action: "revealPassword", account }),
          ),
        ),
  },
  broker: {
    setRefreshDemand: async (sessionId, holdings = false) => {
      await ipcRenderer.invoke(
        IPC.brokerRefreshDemand,
        brokerRefreshDemandSchema.parse({ sessionId, holdings }),
      );
    },
    holdings: async (request) =>
      brokerHoldingsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "holdings" })),
      ),
    onHoldingsChanged: (receive) => {
      const listener = (_event: unknown, raw: unknown) => {
        const parsed = brokerHoldingsEventSchema.safeParse(raw);
        if (
          parsed.success &&
          (parsed.data.kind !== "snapshot" ||
            parsed.data.snapshot.sessionId === parsed.data.sessionId)
        )
          receive(parsed.data);
      };
      ipcRenderer.on(IPC.brokerHoldingsChanged, listener);
      return () => ipcRenderer.removeListener(IPC.brokerHoldingsChanged, listener);
    },
    onDataChanged: (receive) => {
      const listener = (_event: unknown, raw: unknown) => {
        const parsed = brokerDataChangedSchema.safeParse(raw);
        if (parsed.success) receive(parsed.data);
      };
      ipcRenderer.on(IPC.brokerDataChanged, listener);
      return () => ipcRenderer.removeListener(IPC.brokerDataChanged, listener);
    },
    onTradeFilled: (receive) => {
      const listener = (_event: unknown, raw: unknown) => {
        const parsed = brokerTradeFilledSchema.safeParse(raw);
        if (parsed.success) receive(parsed.data);
      };
      ipcRenderer.on(IPC.brokerTradeFilled, listener);
      return () => ipcRenderer.removeListener(IPC.brokerTradeFilled, listener);
    },
    positionSummary: async (request) =>
      brokerPositionSummarySchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "positionSummary" })),
      ),
    cancelOrders: async (request) =>
      brokerCancelOrdersResultSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "cancelOrders" })),
      ),
    cancelOrder: async (request) =>
      brokerCancelOrderResultSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "cancelOrder" })),
      ),
    records: async (request) =>
      brokerRecordsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "records" })),
      ),
    bankCards: async (request) =>
      brokerBankCardsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "bankCards" })),
      ),
    bankBalance: async (request) =>
      brokerBankBalanceSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "bankBalance" })),
      ),
    bankFunds: async (request) =>
      brokerBankFundsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "bankFunds" })),
      ),
    bankTransfer: async (request) =>
      brokerBankTransferResultSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "bankTransfer" })),
      ),
    orderAccounts: async (request) =>
      brokerOrderAccountsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "orderAccounts" })),
      ),
    shareholders: async (request) =>
      brokerShareholdersSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "shareholders" })),
      ),
    capacity: async (request) =>
      brokerCapacitySchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "capacity" })),
      ),
    orders: async (request) =>
      brokerOrdersSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "orders" })),
      ),
    submitOrder: async (request) =>
      brokerWriteResultSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "submitOrder" })),
      ),
    cancelQuery: async (request) => {
      await invokeBroker(brokerRequestSchema.parse({ ...request, action: "cancelQuery" }));
    },
    status: async () => brokerStatusSchema.parse(await invokeBroker({ action: "status" })),
    login: async (credentials) =>
      brokerStatusSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ action: "login", credentials })),
      ),
    logout: async () => brokerStatusSchema.parse(await invokeBroker({ action: "logout" })),
    funds: async (request) =>
      brokerFundsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "funds" })),
      ),
    positions: async (request) =>
      brokerPositionsSchema.parse(
        await invokeBroker(brokerRequestSchema.parse({ ...request, action: "positions" })),
      ),
  },
};

contextBridge.exposeInMainWorld("tradingApi", api);
