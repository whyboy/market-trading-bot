import { brokerHoldingsOptions } from "../../../../shared/query/brokerResources";
import {
  hashKey,
  infiniteQueryOptions,
  InfiniteQueryObserver,
  notifyManager,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { BrokerQueryScope } from "@shared/contracts/broker-query";
import { brokerService } from "../../../../shared/services/broker";
import { brokerAccountStatusOptions } from "../../../../shared/query/brokerAccount";
import { cancellableBrokerRead, sequenceBroker } from "../../../../shared/query/broker";
import { useStableRequest } from "../../../../shared/query/useStreamSubscription";
const reads = {
  retry: false as const,
  gcTime: 0,
  staleTime: 0,
  refetchOnWindowFocus: false as const,
  refetchOnReconnect: false as const,
};
export function useQueryAccount(enabled = true) {
  return useQuery({ ...brokerAccountStatusOptions, enabled });
}
function useRecordPages(sessionId: string, scope: BrokerQueryScope) {
  const client = useQueryClient();
  const key = ["broker-records", sessionId, scope] as const;
  const queryKey = useStableRequest(key, hashKey(key));
  const source = useMemo(() => {
    const [, sessionId, scope] = queryKey;
    if (scope.kind === "positions" || (scope.kind === "bankTransfers" && !scope.cardId))
      return null;
    // 每个查询条件独立持有观察者，换条件时一并释放它持有的分页结果。
    const options = infiniteQueryOptions({
      ...reads,
      queryKey,
      _optimisticResults: "optimistic",
      initialPageParam: null as string | null,
      queryFn: ({ signal, pageParam }) =>
        sequenceBroker(signal, () =>
          cancellableBrokerRead(signal, (queryId) =>
            brokerService.records({ sessionId, queryId, scope, cursor: pageParam }),
          ),
        ),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    });
    return { observer: new InfiniteQueryObserver(client, options), options };
  }, [client, queryKey]);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!source) return () => {};
      const { observer, options } = source;
      // 提交前若空闲缓存已回收，订阅时找回当前查询。
      observer.setOptions(options);
      const unsubscribe = observer.subscribe(notifyManager.batchCalls(notify));
      observer.updateResult();
      return unsubscribe;
    },
    [source],
  );
  const getSnapshot = useCallback(() => source?.observer.getCurrentResult(), [source]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
export function useBrokerRecords(sessionId: string, scope: BrokerQueryScope) {
  const holdingsOptions = queryOptions({
    ...brokerHoldingsOptions(sessionId),
    // 切回时单独使用持仓要重新读取，已有其他观察者时沿用共享快照。
    refetchOnMount: (query) => (query.getObserversCount() <= 1 ? "always" : true),
    select: (snapshot) => ({
      pages: snapshot.recordPages.map((page) => ({
        ...page,
        scope,
        rows: scope.stockCode
          ? page.rows.filter((row) => row.cells.stockCode === scope.stockCode)
          : page.rows,
      })),
      pageParams: [null],
    }),
  });
  const holdingsQueries = scope.kind === "positions" ? [holdingsOptions] : [];
  const holdings = useQueries({ queries: holdingsQueries }).at(0);
  const records = useRecordPages(sessionId, scope);
  return (
    records ?? {
      data: holdings?.data,
      error: holdings?.error ?? null,
      isFetching: holdings?.isFetching ?? false,
      isPaused: holdings?.isPaused ?? false,
      hasNextPage: false,
      fetchNextPage: undefined,
    }
  );
}
export function useBankCards(sessionId: string) {
  return useQuery({
    ...reads,
    queryKey: ["broker-bank-cards", sessionId],
    queryFn: ({ signal }) =>
      sequenceBroker(signal, () =>
        cancellableBrokerRead(signal, (queryId) => brokerService.bankCards({ sessionId, queryId })),
      ),
  });
}
export function useBankFunds(sessionId: string, cardId: string) {
  return useQuery({
    ...reads,
    queryKey: ["broker-bank-funds", sessionId, cardId],
    queryFn: ({ signal }) =>
      sequenceBroker(signal, () =>
        cancellableBrokerRead(signal, (queryId) =>
          brokerService.bankFunds({ sessionId, cardId, queryId }),
        ),
      ),
  });
}
