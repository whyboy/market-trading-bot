import type { BrokerHoldings } from "@shared/contracts/broker-holdings";
import { brokerService } from "../services/broker";
import { cancellableBrokerRead, sequenceBroker } from "./broker";

export const brokerReadOptions = {
  retry: false as const,
  gcTime: 0,
  staleTime: 0,
  networkMode: "always" as const,
  refetchOnWindowFocus: false as const,
  refetchOnReconnect: false as const,
};
export const brokerHoldingsOptions = (sessionId: string | null) => ({
  ...brokerReadOptions,
  gcTime: 0,
  staleTime: 3_000,
  queryKey: ["broker-holdings", sessionId],
  enabled: !!sessionId,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    cancellableBrokerRead(signal, (queryId) =>
      brokerService.holdings({ sessionId: sessionId!, queryId }),
    ),
});

export const brokerPositionsOptions = (sessionId: string | null) => ({
  ...brokerHoldingsOptions(sessionId),
  select: (snapshot: BrokerHoldings) => snapshot.positions,
});

export const brokerFundsOptions = (sessionId: string | null) => ({
  ...brokerReadOptions,
  queryKey: ["broker-query-funds", sessionId],
  enabled: !!sessionId,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    sequenceBroker(signal, () =>
      cancellableBrokerRead(signal, (queryId) =>
        brokerService.funds({ sessionId: sessionId!, queryId }),
      ),
    ),
});
