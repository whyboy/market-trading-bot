import { BrokerService } from "../backend/features/yjb/trading/service";
import { bindTradingApi } from "./trading-api";

import type { TradingApi } from "./types";

export type { TradeFill, TradeFillEvent } from "../backend/features/yjb/trading/fills";
export { brokerOrderRuleError } from "../shared/domain/brokerOrder";
export type { TradingApi } from "./types";
export type { BrokerLogin, BrokerStatus } from "../shared/contracts/broker";
export type {
  BrokerSubmitOrder,
  BrokerCancelTarget,
  BrokerWriteResult,
} from "../shared/contracts/broker-trading";
export type { BrokerQueryScope } from "../shared/contracts/broker-query";

/** Each instance owns one independent broker session and its reconnect timers. */
export function createTradingApi(): TradingApi {
  return bindTradingApi(new BrokerService()).api;
}
