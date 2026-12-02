import type { BrokerHoldings } from "@shared/contracts/broker-holdings";
import {
  hashKey,
  QueryObserver,
  type QueryKey,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type { BrokerDataChanged } from "@shared/contracts/broker-refresh";
import type { BrokerCapacityRequest } from "@shared/contracts/broker-trading";
import type { BrokerAccountStatus } from "@shared/contracts/broker-account";
import { brokerService } from "../services/broker";
import {
  brokerAccountStatusOptions,
  brokerCancellationKey,
  type BrokerCancellationState,
} from "./brokerAccount";

type Reason = BrokerDataChanged["reason"] | "manual" | "selection";
const accountResources = ["broker-query-funds", "broker-holdings"];
const manualResources = [
  ...accountResources,
  "broker-records",
  "broker-order-accounts",
  "broker-capacity",
  "broker-bank-funds",
];
function matches(query: Query, reason: Reason, stockCode: string | null) {
  const [resource, , scope] = query.queryKey;
  if (reason === "manual") return manualResources.includes(String(resource));
  if (reason === "selection")
    return (
      ["broker-query-funds", "broker-holdings"].includes(String(resource)) ||
      (resource === "broker-order-accounts" && (!stockCode || scope === stockCode)) ||
      (resource === "broker-capacity" &&
        (!stockCode || (scope as BrokerCapacityRequest | null)?.stockCode === stockCode))
    );
  if (accountResources.includes(String(resource))) return true;
  if (resource === "broker-capacity")
    return !stockCode || (scope as BrokerCapacityRequest | null)?.stockCode === stockCode;
  if (resource === "broker-bank-funds") return reason === "transfer";
  if (resource !== "broker-records") return false;
  if (scope === "chart-today-trades") return reason !== "transfer";
  const kind = typeof scope === "object" && scope ? (scope as { kind?: string }).kind : null;
  return reason === "transfer"
    ? kind === "bankTransfers"
    : ["positions", "todayOrders", "todayTrades"].includes(kind ?? "");
}

type Refresh = { revision: number; promise: Promise<void> };
const pending = new WeakMap<Query, Refresh>();
async function refreshQuery(client: QueryClient, query: Query, reason: Reason) {
  const existing = pending.get(query);
  if (existing) {
    if (reason === "trade" || reason === "transfer") existing.revision++;
    return existing.promise;
  }
  const task: Refresh = { revision: 0, promise: Promise.resolve() };
  pending.set(query, task);
  task.promise = (async () => {
    // Manual refresh may join a read; a write arriving during it still needs a newer read.
    if (query.state.fetchStatus !== "idle") {
      await query.promise?.catch(() => {});
      if (reason === "manual" && task.revision === 0) return;
    }
    let revision: number;
    do {
      if (client.getQueryCache().get(query.queryHash) !== query || !query.isActive()) return;
      revision = task.revision;
      await client.refetchQueries(
        { queryKey: query.queryKey, exact: true, type: "active" },
        { cancelRefetch: false },
      );
    } while (revision !== task.revision);
  })().finally(() => {
    if (pending.get(query) === task) pending.delete(query);
  });
  return task.promise;
}

/** Each explicit action or completed write triggers one round, without timed follow-ups. */
export async function refreshBrokerData(
  client: QueryClient,
  sessionId: string,
  reason: Reason = "manual",
  stockCode: string | null = null,
  keys?: readonly QueryKey[],
) {
  const hashes = keys ? new Set(keys.map((key) => hashKey(key))) : null;
  const queries = client.getQueryCache().findAll({
    predicate: (query) =>
      query.queryKey[1] === sessionId &&
      (hashes ? hashes.has(query.queryHash) : matches(query, reason, stockCode)),
  });
  await Promise.all(
    queries.map(async (query) => {
      await client.invalidateQueries({
        queryKey: query.queryKey,
        exact: true,
        refetchType: "none",
      });
      if (query.isActive()) await refreshQuery(client, query, reason);
    }),
  );
}

/** Each page registers its live account demand; hidden mounted consumers remain active. */
export function connectBrokerRefresh(client: QueryClient) {
  const cache = client.getQueryCache();
  const hasCancellationState = (query: Query) => {
    const state = query.state.data as BrokerCancellationState | undefined;
    return !!(state?.pending || state?.results.length);
  };
  let stopAccountMonitor: (() => void) | undefined;
  let session: string | null = null;
  let holdings = false;
  let closed = false;
  let queued = false;
  const sync = () => {
    queued = false;
    if (closed) return;
    const accountQuery = cache.find<BrokerAccountStatus>({
      queryKey: brokerAccountStatusOptions.queryKey,
      exact: true,
    });
    const account = accountQuery?.state.data;
    let awaitingAccountStatus = false;
    for (const query of cache.findAll({ queryKey: brokerCancellationKey })) {
      if (account && query.queryKey[1] !== account.sessionId) cache.remove(query);
      else if (hasCancellationState(query)) awaitingAccountStatus = true;
    }
    // 关掉撤单页后仍需看到会话结束。借用现有状态查询，最后一个界面读取者离开时才接手。
    const accountReaders = accountQuery?.getObserversCount() ?? 0;
    if (stopAccountMonitor && (!awaitingAccountStatus || accountReaders > 1)) {
      stopAccountMonitor();
      stopAccountMonitor = undefined;
    } else if (!stopAccountMonitor && awaitingAccountStatus && accountReaders === 0) {
      stopAccountMonitor = new QueryObserver(client, {
        ...brokerAccountStatusOptions,
        refetchOnMount: false,
      }).subscribe(() => {});
    }
    const current = account?.phase === "ready" ? account.sessionId : null;
    const next =
      current &&
      cache.findAll({
        predicate: (query) =>
          query.queryKey[1] === current &&
          query.isActive() &&
          (matches(query, "trade", null) || matches(query, "transfer", null)),
      }).length
        ? current
        : null;
    const nextHoldings =
      !!next &&
      cache.findAll({
        predicate: (query) =>
          query.queryKey[0] === "broker-holdings" && query.queryKey[1] === next && query.isActive(),
      }).length > 0;
    if (session === next && holdings === nextHoldings) return;
    session = next;
    holdings = nextHoldings;
    void brokerService.setRefreshDemand(next, holdings).catch(() => {
      if (session === next) session = null;
    });
  };
  const unsubscribe = cache.subscribe(({ type, query }) => {
    if (type === "observerRemoved" && query.queryKey[0] === brokerCancellationKey[0])
      queueMicrotask(() => {
        if (!closed && !query.getObserversCount() && !hasCancellationState(query))
          cache.remove(query);
      });
    if (!queued) {
      queued = true;
      queueMicrotask(sync);
    }
  });
  const release = brokerService.onDataChanged((event) => {
    if (!closed && event.sessionId === session)
      void refreshBrokerData(client, event.sessionId, event.reason, event.stockCode);
  });
  const releaseHoldings = brokerService.onHoldingsChanged((event) => {
    if (closed || event.sessionId !== session || !holdings) return;
    const key = ["broker-holdings", event.sessionId];
    const query = cache.find({ queryKey: key, exact: true });
    if (!query?.isActive()) return;
    if (event.kind === "error") {
      query.setState({
        status: "error",
        error: new Error(event.message),
        errorUpdatedAt: Date.now(),
      });
    } else {
      const previous = client.getQueryData<BrokerHoldings>(key);
      if (!previous || event.snapshot.receivedAt >= previous.receivedAt)
        client.setQueryData(key, event.snapshot);
    }
  });
  sync();
  return () => {
    closed = true;
    unsubscribe();
    stopAccountMonitor?.();
    release();
    releaseHoldings();
    void brokerService.setRefreshDemand(null).catch(() => {});
  };
}
