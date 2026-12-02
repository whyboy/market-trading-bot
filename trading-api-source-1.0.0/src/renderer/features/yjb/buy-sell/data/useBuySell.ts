import {
  brokerFundsOptions,
  brokerPositionsOptions,
  brokerReadOptions,
} from "../../../../shared/query/brokerResources";
import { refreshBrokerData } from "../../../../shared/query/brokerRefresh";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BrokerCapacityRequest,
  BrokerCapacity,
  BrokerSubmitOrder,
  BrokerWriteResult,
} from "@shared/contracts/broker-trading";
import { brokerService } from "../../../../shared/services/broker";
import { brokerAccountStatusOptions } from "../../../../shared/query/brokerAccount";
import { cancellableBrokerRead, sequenceBroker } from "../../../../shared/query/broker";
import { normalizeOrderPrice, validPrice } from "../model/order";
import { marketDate } from "@shared/domain/tradingTime";
import { useMarketClockTick } from "../../../../shared/query/useMarketClockTick";

const reads = brokerReadOptions;

export function useBuySell(stockCode: string) {
  const cache = useQueryClient();
  const account = useQuery(brokerAccountStatusOptions);
  const sessionId = account.data?.phase === "ready" ? account.data.sessionId : null;
  const security = useOrderSecurity(stockCode, sessionId);
  const funds = useQuery(brokerFundsOptions(sessionId));
  const positions = useQuery(brokerPositionsOptions(sessionId));
  const [result, setResult] = useState<BrokerWriteResult | null>(null);
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const life = useRef(new AbortController());
  useEffect(() => {
    life.current = new AbortController();
    return () => life.current.abort();
  }, []);
  const currentSession = useRef(sessionId);
  useEffect(() => {
    currentSession.current = sessionId;
  }, [sessionId]);
  const submit = async (input: BrokerSubmitOrder) => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    const lifetime = life.current.signal;
    let dispatched = false;
    try {
      const response = await sequenceBroker(lifetime, async () => {
        if (currentSession.current !== input.sessionId) throw new Error("券商账户已变化。");
        dispatched = true;
        return brokerService.submitOrder(input);
      });
      if (!lifetime.aborted) setResult(response);
      return response;
    } catch {
      const unknown: BrokerWriteResult = {
        sessionId: input.sessionId,
        clientRequestId: input.clientRequestId,
        receivedAt: Date.now(),
        outcome: dispatched ? "unknown" : "rejected",
        entrustNo: null,
        message: dispatched
          ? "委托结果未确认，请在当日委托或国金证券中核对，勿重复提交。"
          : "委托尚未发送，账户已变化或组件已关闭。",
      };
      if (!lifetime.aborted) setResult(unknown);
      return unknown;
    } finally {
      running.current = false;
      if (!lifetime.aborted) setPending(false);
    }
  };
  const refresh = useCallback(
    (code?: string) => {
      if (!sessionId || running.current) return;
      void refreshBrokerData(cache, sessionId, "selection", code);
    },
    [cache, sessionId],
  );
  return {
    account,
    sessionId,
    ...security,
    funds,
    positions,
    pending,
    submit,
    result,
    acknowledge: () => setResult(null),
    refresh,
  };
}

export function useOrderSecurity(stockCode: string, sessionId: string | null) {
  const canResolve = !!sessionId && /^\d{6}$/.test(stockCode);
  useMarketClockTick(canResolve ? 3_600_000 : null);
  const orderAccounts = useQuery({
    ...reads,
    queryKey: ["broker-order-accounts", sessionId, stockCode, marketDate()],
    enabled: canResolve,
    queryFn: ({ signal }) => {
      if (!canResolve) throw new Error("查询范围已变化。");
      return cancellableBrokerRead(signal, (queryId) =>
        brokerService.orderAccounts({ sessionId: sessionId!, stockCode, queryId }),
      );
    },
  });
  return {
    orderAccounts,
  };
}

export function useOrderCapacity(request: Omit<BrokerCapacityRequest, "queryId"> | null) {
  const price = request ? normalizeOrderPrice(request.price) : null;
  const input = request && price ? { ...request, price } : null;
  const [settled, setSettled] = useState(input);
  const key = JSON.stringify(input);
  const scope = (
    value: Omit<BrokerCapacityRequest, "queryId"> | BrokerCapacity | null | undefined,
  ) =>
    value
      ? JSON.stringify([
          value.sessionId,
          value.exchangeCode,
          value.stockAccount,
          value.stockCode,
          value.side,
        ])
      : "";
  const sameScope = !!input && scope(settled) === scope(input);
  const current = JSON.stringify(settled) === key;
  const active =
    input && validPrice(input.price)
      ? sameScope && settled && validPrice(settled.price)
        ? settled
        : input
      : null;
  const query = useQuery<BrokerCapacity>({
    ...reads,
    queryKey: ["broker-capacity", active?.sessionId, active],
    enabled: !!active,
    placeholderData: (previous: BrokerCapacity | undefined) =>
      scope(previous) === scope(input) ? previous : undefined,
    queryFn: ({ signal }) => {
      if (!active) throw new Error("查询范围已变化。");
      return cancellableBrokerRead(signal, (queryId) =>
        brokerService.capacity({ ...active, queryId }),
      );
    },
  });
  useEffect(() => {
    if (current) return;
    if (!sameScope || !input || !validPrice(input.price) || !query.isFetching) setSettled(input);
  }, [key, current, sameScope, query.isFetching]);
  const [last, setLast] = useState<BrokerCapacity>();
  if (query.data && query.data !== last) setLast(query.data);
  const data = active
    ? (query.data ?? (scope(last) === scope(input) ? last : undefined))
    : undefined;
  return {
    ...query,
    data,
    approximate: !!data && !!input && data.price !== input.price,
    error: active ? query.error : null,
    refetch: () => (active ? query.refetch() : Promise.resolve(undefined)),
  };
}
