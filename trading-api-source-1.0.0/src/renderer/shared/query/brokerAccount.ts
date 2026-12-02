import { brokerAccountService } from "../services/broker-account";
import type { BrokerCancelOrderResult } from "@shared/contracts/broker-trading";

export const brokerCancellationKey = ["broker-order-cancellation"] as const;
export type BrokerCancellationState = {
  pending: boolean;
  total: number;
  results: BrokerCancelOrderResult[];
  stopped: boolean;
};

// This reads local IPC status, so browser offline/focus state must not freeze a stale login.
export const brokerAccountStatusOptions = {
  queryKey: ["broker-account"] as const,
  queryFn: brokerAccountService.status,
  retry: false,
  refetchInterval: 2000,
  refetchIntervalInBackground: true,
  networkMode: "always" as const,
};
