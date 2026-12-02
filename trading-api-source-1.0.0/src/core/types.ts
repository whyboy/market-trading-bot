import type { BrokerApi, BrokerLogin, BrokerStatus } from "../shared/contracts/broker";
import type { brokerResultSchemas } from "../shared/contracts/broker-results";

import type { TradeFillEvent } from "../backend/features/yjb/trading/fills";

export type TradingAction = keyof typeof brokerResultSchemas;
type SessionMethods = {
  [A in TradingAction]: (
    input: Parameters<BrokerApi[A]>[0],
    signal?: AbortSignal,
  ) => ReturnType<BrokerApi[A]>;
};

export interface TradingApi extends SessionMethods {
  onTradeFilled(listener: (event: TradeFillEvent) => void): () => void;
  login(
    credentials: BrokerLogin,
    options?: { idleLockEnabled?: boolean; deviceId?: string; signal?: AbortSignal },
  ): Promise<BrokerStatus>;
  status(): BrokerStatus;
  logout(): BrokerStatus;
  setIdleLock(sessionId: string, enabled: boolean): BrokerStatus;
}
