import { z } from "zod";
import { BrokerService } from "../backend/features/yjb/trading/service";
import { loadOrCreateDeviceId } from "../backend/runtime/device-id";
import {
  brokerRequestSchema,
  brokerStatusSchema,
  type BrokerApi,
  type BrokerRequest,
} from "../shared/contracts/broker";
import { brokerResultSchemas } from "../shared/contracts/broker-results";

import type { TradingAction, TradingApi } from "./types";

const defaultSignal = new AbortController().signal;

export function bindTradingApi(broker: BrokerService) {
  async function execute(
    raw: BrokerRequest,
    deviceId?: string,
    signal: AbortSignal = defaultSignal,
  ) {
    signal.throwIfAborted();
    const request = brokerRequestSchema.parse(raw);
    const device =
      request.action === "login" ? z.uuid().parse(deviceId ?? loadOrCreateDeviceId()) : undefined;
    return broker.invoke(request, device, signal);
  }

  function method<A extends TradingAction, T>(action: A, schema: z.ZodType<T>) {
    return async (input: Parameters<BrokerApi[A]>[0], signal?: AbortSignal): Promise<T> => {
      // execute validates the full discriminated request before dispatch.
      const value = await execute({ ...input, action } as BrokerRequest, undefined, signal);
      return schema.parse(value);
    };
  }

  const api: TradingApi = {
    onTradeFilled: (listener) => broker.subscribeTradeFills(listener),
    async login(credentials, options = {}) {
      return brokerStatusSchema.parse(
        await execute(
          {
            action: "login",
            credentials,
            idleLockEnabled: options.idleLockEnabled ?? false,
          },
          options.deviceId,
          options.signal,
        ),
      );
    },
    status: () => broker.status(),
    logout: () => broker.logout(),
    setIdleLock: (sessionId, enabled) =>
      broker.setIdleLock(z.uuid().parse(sessionId), z.boolean().parse(enabled)),
    funds: method("funds", brokerResultSchemas.funds),
    holdings: method("holdings", brokerResultSchemas.holdings),
    positions: method("positions", brokerResultSchemas.positions),
    positionSummary: method("positionSummary", brokerResultSchemas.positionSummary),
    shareholders: method("shareholders", brokerResultSchemas.shareholders),
    orderAccounts: method("orderAccounts", brokerResultSchemas.orderAccounts),
    capacity: method("capacity", brokerResultSchemas.capacity),
    orders: method("orders", brokerResultSchemas.orders),
    submitOrder: method("submitOrder", brokerResultSchemas.submitOrder),
    cancelOrder: method("cancelOrder", brokerResultSchemas.cancelOrder),
    cancelOrders: method("cancelOrders", brokerResultSchemas.cancelOrders),
    records: method("records", brokerResultSchemas.records),
    bankCards: method("bankCards", brokerResultSchemas.bankCards),
    bankFunds: method("bankFunds", brokerResultSchemas.bankFunds),
    bankBalance: method("bankBalance", brokerResultSchemas.bankBalance),
    bankTransfer: method("bankTransfer", brokerResultSchemas.bankTransfer),
  };
  return { api, execute };
}
