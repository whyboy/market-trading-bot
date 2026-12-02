import type { BrokerApi } from "./broker";
import type { BrokerAccountApi } from "./broker-account";

export const IPC = {
  brokerInvoke: "trading:broker-invoke",
  brokerAccountInvoke: "trading:broker-account-invoke",
  brokerRefreshDemand: "trading:broker-refresh-demand",
  brokerHoldingsChanged: "trading:broker-holdings-changed",
  brokerDataChanged: "trading:broker-data-changed",
  brokerTradeFilled: "trading:broker-trade-filled",
} as const;

export interface DesktopApi {
  brokerAccount: BrokerAccountApi;
  broker: BrokerApi;
}

declare global {
  interface Window {
    tradingApi: DesktopApi;
  }
}
