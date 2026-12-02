import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BrokerCancelOrderResult,
  BrokerCancelTarget,
  BrokerOrder,
} from "@shared/contracts/broker-trading";
import { brokerService } from "../../../../shared/services/broker";
import { sequenceBroker, cancellableBrokerRead } from "../../../../shared/query/broker";
import type { BrokerAccountStatus } from "@shared/contracts/broker-account";
import {
  brokerAccountStatusOptions,
  brokerCancellationKey,
  type BrokerCancellationState,
} from "../../../../shared/query/brokerAccount";

export function isConfirmedCancellation(order: BrokerOrder, target: BrokerCancelTarget) {
  return (
    order.entrustNo === target.entrustNo &&
    order.exchangeCode === target.exchangeCode &&
    order.stockAccount === target.stockAccount &&
    order.stockCode === target.stockCode &&
    order.entrustDate === target.entrustDate &&
    order.side === target.side &&
    (order.cancellationState === "partial" || order.cancellationState === "full") &&
    !!order.cancelledQuantity &&
    !order.cancelledQuantity.startsWith("-") &&
    /[1-9]/.test(order.cancelledQuantity)
  );
}

const cancellationKey = (sessionId: string) => [...brokerCancellationKey, sessionId] as const;
const empty: BrokerCancellationState = { pending: false, total: 0, results: [], stopped: false };
export function useCancellationState(sessionId: string) {
  return useQuery<BrokerCancellationState>({
    queryKey: cancellationKey(sessionId),
    enabled: false,
    initialData: empty,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
}
export function useCancelOrders(sessionId: string, usePreparedTargets = false) {
  const cache = useQueryClient(),
    state = useCancellationState(sessionId);
  const key = cancellationKey(sessionId);
  const life = useRef(new AbortController());
  useEffect(() => {
    life.current = new AbortController();
    return () => life.current.abort();
  }, [sessionId]);
  const update = (apply: (current: BrokerCancellationState) => BrokerCancellationState) => {
    const account = cache.getQueryData<BrokerAccountStatus>(brokerAccountStatusOptions.queryKey);
    if (account && account.sessionId !== sessionId) return;
    // 异步回执只能更新仍存在的会话状态，不能重建已清理的条目。
    return cache.setQueryData<BrokerCancellationState>(key, (current) => current && apply(current));
  };
  const locked = state.pending || state.results.some((result) => result.outcome === "unknown");
  return {
    ...state,
    locked,
    confirmCancelled: async (target: BrokerCancelTarget) => {
      const signal = AbortSignal.any([life.current.signal, AbortSignal.timeout(15_000)]);
      const snapshot = await sequenceBroker(signal, () =>
        cancellableBrokerRead(signal, (queryId) => brokerService.orders({ sessionId, queryId })),
      );
      return snapshot.orders.some((order) => isConfirmedCancellation(order, target));
    },
    acknowledge: () => update((current) => (current.pending ? current : empty)),
    submit: async (targets: BrokerCancelTarget[], batch = false) => {
      const previous = cache.getQueryData<BrokerCancellationState>(key);
      if (
        !targets.length ||
        targets.length > 999 ||
        previous?.pending ||
        previous?.results.some((item) => item.outcome === "unknown")
      )
        return;
      const signal = life.current.signal,
        results: BrokerCancelOrderResult[] = [];
      if (!update(() => ({ pending: true, total: targets.length, results: [], stopped: false })))
        return;
      if (batch) {
        const clientRequestId = crypto.randomUUID();
        let dispatched = false;
        try {
          signal.throwIfAborted();
          // 独立批量入口由后端排队与分批发送，不占用前端串行读队列等待逐笔回执。
          dispatched = true;
          const result = await brokerService.cancelOrders({
            sessionId,
            clientRequestId,
            targets,
            ...(usePreparedTargets && { usePreparedTargets: true }),
            confirmed: true,
          });
          results.push(...result.results);
        } catch {
          if (dispatched)
            results.push(
              ...targets.map((target) => ({
                sessionId,
                clientRequestId,
                target,
                receivedAt: Date.now(),
                outcome: "unknown" as const,
                message: "批量撤单结果未确认，请核对当日委托，勿重复提交。",
              })),
            );
        } finally {
          update(() => ({
            pending: false,
            total: targets.length,
            results,
            stopped: !dispatched,
          }));
        }
        return results;
      }
      let stopped = false;
      try {
        for (const target of targets) {
          if (signal.aborted) {
            stopped = true;
            break;
          }
          const input = {
            sessionId,
            clientRequestId: crypto.randomUUID(),
            target,
            ...(usePreparedTargets && { usePreparedTargets: true as const }),
            confirmed: true as const,
          };
          let dispatched = false;
          try {
            const result = await sequenceBroker(signal, () => {
              dispatched = true;
              return brokerService.cancelOrder(input);
            });
            results.push(result);
          } catch {
            if (!dispatched) {
              stopped = true;
              break;
            }
            results.push({
              ...input,
              receivedAt: Date.now(),
              outcome: "unknown",
              message: "撤单结果未确认，请核对当日委托，勿重复提交。",
            });
          }
          const saved = update(() => ({
            pending: true,
            total: targets.length,
            results: [...results],
            stopped: false,
          }));
          if (!saved || results.at(-1)?.outcome === "unknown") {
            stopped = true;
            break;
          }
        }
      } finally {
        update(() => ({
          pending: false,
          total: targets.length,
          results: [...results],
          stopped: stopped || results.length < targets.length,
        }));
      }
      return results;
    },
  };
}
